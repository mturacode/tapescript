import { existsSync } from 'node:fs';
import { MODEL_DIR, resolveModel, run, type Tools } from './proc.js';

export interface DoctorResult {
  ok: boolean;
  text: string;
}

async function version(cmd: string, args: string[], pick: RegExp): Promise<string | null> {
  try {
    const r = await run(cmd, args);
    const m = pick.exec(r.stdout + r.stderr);
    return m?.[1] ?? 'found';
  } catch {
    return null;
  }
}

/** Report which external tools are available. Never downloads or installs anything. */
export async function doctor(tools: Tools, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<DoctorResult> {
  const lines: string[] = [];
  let ok = true;
  const mac = platform === 'darwin';
  const hint = (brew: string, apt: string) => (mac ? `brew install ${brew}` : `sudo apt install ${apt}  (or see the project's install docs)`);

  const row = (label: string, path: string | null, ver: string | null, fix: string) => {
    if (path && ver) lines.push(`ok       ${label.padEnd(12)} ${path} (${ver})`);
    else {
      ok = false;
      lines.push(`missing  ${label.padEnd(12)} ${path ? `${path} does not run` : 'not found'}. Fix: ${fix}`);
    }
  };

  const ffv = tools.ffmpeg ? await version(tools.ffmpeg, ['-version'], /ffmpeg version (\S+)/) : null;
  row('ffmpeg', tools.ffmpeg, ffv, `${hint('ffmpeg', 'ffmpeg')}, or set TAPESCRIPT_FFMPEG`);
  const fpv = tools.ffprobe ? await version(tools.ffprobe, ['-version'], /ffprobe version (\S+)/) : null;
  row('ffprobe', tools.ffprobe, fpv, `ships with ffmpeg; or set TAPESCRIPT_FFPROBE`);
  const wv = tools.whisper ? await version(tools.whisper, ['--help'], /(usage)/i) : null;
  row('whisper-cli', tools.whisper, wv ? 'whisper.cpp' : null, `${mac ? 'brew install whisper-cpp' : 'build whisper.cpp (github.com/ggml-org/whisper.cpp)'}, or set TAPESCRIPT_WHISPER`);

  const model = resolveModel(undefined, env);
  if (model && existsSync(model)) lines.push(`ok       ${'model'.padEnd(12)} ${model}`);
  else {
    ok = false;
    lines.push(
      `missing  ${'model'.padEnd(12)} ${model ? `${model} does not exist` : 'no ggml model found'}. Fix: download one (ggml-base.en.bin is a good start) from`,
      `         ${''.padEnd(12)} https://huggingface.co/ggerganov/whisper.cpp into ${MODEL_DIR}, or set TAPESCRIPT_WHISPER_MODEL`,
    );
  }

  if (tools.ffmpeg && ffv) {
    const enc = await run(tools.ffmpeg, ['-hide_banner', '-encoders']).catch(() => null);
    const list = enc?.stdout ?? '';
    const vt = /\sh264_videotoolbox\s/.test(list);
    const x264 = /\slibx264\s/.test(list);
    lines.push(`info     ${'video'.padEnd(12)} ${vt && mac ? 'h264_videotoolbox' : x264 ? 'libx264' : 'no H.264 encoder (audio-only renders still work)'}`);
  }
  lines.push(ok ? 'all set' : 'some tools are missing; transcribe and render need all of the above');
  return { ok, text: lines.join('\n') + '\n' };
}
