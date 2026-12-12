import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveModel, resolveTools, run, runOk, which } from '../src/proc.js';

function fakeBin(dir: string, name: string): string {
  const p = join(dir, name);
  writeFileSync(p, '#!/bin/sh\necho "$@"\n');
  chmodSync(p, 0o755);
  return p;
}

describe('tool resolution', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tapescript-proc-'));
  const bin = join(dir, 'bin');
  const other = join(dir, 'other');
  mkdirSync(bin);
  mkdirSync(other);
  const ffmpeg = fakeBin(bin, 'ffmpeg');
  const ffprobe = fakeBin(bin, 'ffprobe');
  const whisper = fakeBin(bin, 'whisper-cli');
  const customFfmpeg = fakeBin(other, 'ffmpeg');
  const customProbe = fakeBin(other, 'ffprobe');
  writeFileSync(join(bin, 'not-exec'), '');

  it('finds executables on PATH only', () => {
    expect(which('ffmpeg', { PATH: bin })).toBe(ffmpeg);
    expect(which('not-exec', { PATH: bin })).toBeNull();
    expect(which('ffmpeg', { PATH: '' })).toBeNull();
  });

  it('resolves from PATH', () => {
    expect(resolveTools({ PATH: bin })).toEqual({ ffmpeg, ffprobe, whisper });
  });

  it('lets env vars win and finds ffprobe next to a custom ffmpeg', () => {
    expect(resolveTools({ PATH: bin, TAPESCRIPT_FFMPEG: customFfmpeg, TAPESCRIPT_WHISPER: '/opt/w' })).toEqual({
      ffmpeg: customFfmpeg,
      ffprobe: customProbe,
      whisper: '/opt/w',
    });
  });

  it('reports missing tools as null', () => {
    expect(resolveTools({ PATH: other })).toEqual({ ffmpeg: customFfmpeg, ffprobe: customProbe, whisper: null });
  });
});

describe('resolveModel', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tapescript-models-'));
  writeFileSync(join(dir, 'ggml-tiny.bin'), '');
  writeFileSync(join(dir, 'ggml-base.en.bin'), '');
  writeFileSync(join(dir, 'notes.txt'), '');

  it('prefers the flag, then the env var', () => {
    expect(resolveModel('/m/flag.bin', { TAPESCRIPT_WHISPER_MODEL: '/m/env.bin' }, dir)).toBe('/m/flag.bin');
    expect(resolveModel(undefined, { TAPESCRIPT_WHISPER_MODEL: '/m/env.bin' }, dir)).toBe('/m/env.bin');
  });

  it('falls back to the best model in the cache dir', () => {
    expect(resolveModel(undefined, {}, dir)).toBe(join(dir, 'ggml-base.en.bin'));
  });

  it('returns null when nothing is found', () => {
    expect(resolveModel(undefined, {}, join(dir, 'missing'))).toBeNull();
  });
});

describe('run', () => {
  it('captures output and exit codes', async () => {
    const r = await run('sh', ['-c', 'echo out; echo err >&2; exit 3']);
    expect(r).toEqual({ code: 3, stdout: 'out\n', stderr: 'err\n' });
  });

  it('throws with the stderr tail on failure', async () => {
    await expect(runOk('sh', ['-c', 'echo boom >&2; exit 1'])).rejects.toThrow(/exited with code 1\nboom/);
  });

  it('rejects when the binary does not exist', async () => {
    await expect(run('/nonexistent/tapescript-bin', [])).rejects.toThrow(/ENOENT/);
  });
});
