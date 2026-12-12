import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

export interface Tools {
  ffmpeg: string | null;
  ffprobe: string | null;
  whisper: string | null;
}

function isExecutable(p: string): boolean {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function which(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, name);
    if (isExecutable(p)) return p;
  }
  return null;
}

/**
 * Binaries come from env overrides first, then PATH.
 * TAPESCRIPT_FFMPEG may point at ffmpeg; ffprobe is looked for next to it before PATH.
 * TAPESCRIPT_WHISPER points at whisper-cli (older builds called it `main` or `whisper-cpp`).
 */
export function resolveTools(env: NodeJS.ProcessEnv = process.env): Tools {
  const ffmpeg = env.TAPESCRIPT_FFMPEG || which('ffmpeg', env);
  let ffprobe = env.TAPESCRIPT_FFPROBE || null;
  if (!ffprobe && env.TAPESCRIPT_FFMPEG) {
    const sibling = join(dirname(env.TAPESCRIPT_FFMPEG), 'ffprobe');
    if (isExecutable(sibling)) ffprobe = sibling;
  }
  ffprobe ??= which('ffprobe', env);
  const whisper = env.TAPESCRIPT_WHISPER || which('whisper-cli', env) || which('whisper-cpp', env);
  return { ffmpeg: ffmpeg || null, ffprobe, whisper: whisper || null };
}

export const MODEL_DIR = join(homedir(), '.cache', 'tapescript', 'models');

/** --model, then TAPESCRIPT_WHISPER_MODEL, then the best ggml-*.bin in ~/.cache/tapescript/models. */
export function resolveModel(flag: string | undefined, env: NodeJS.ProcessEnv = process.env, dir = MODEL_DIR): string | null {
  if (flag) return flag;
  if (env.TAPESCRIPT_WHISPER_MODEL) return env.TAPESCRIPT_WHISPER_MODEL;
  if (!existsSync(dir)) return null;
  const bins = readdirSync(dir).filter((f) => /^ggml-.*\.bin$/.test(f));
  const pref = ['ggml-base.en.bin', 'ggml-base.bin', 'ggml-small.en.bin', 'ggml-small.bin', 'ggml-tiny.en.bin', 'ggml-tiny.bin'];
  const pick = pref.find((p) => bins.includes(p)) ?? bins.sort()[0];
  return pick ? join(dir, pick) : null;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  /** Stream stderr to our stderr (for long ffmpeg/whisper runs) while still capturing it. */
  passStderr?: boolean;
}

export function run(cmd: string, args: readonly string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => {
      err.push(d);
      if (opts.passStderr) process.stderr.write(d);
    });
    child.on('error', reject);
    child.on('close', (code) =>
      resolve({ code: code ?? 1, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }),
    );
  });
}

export async function runOk(cmd: string, args: readonly string[], opts: RunOptions = {}): Promise<RunResult> {
  const r = await run(cmd, args, opts);
  if (r.code !== 0) {
    const tail = r.stderr.trim().split('\n').slice(-15).join('\n');
    throw new Error(`${cmd} exited with code ${r.code}\n${tail}`);
  }
  return r;
}
