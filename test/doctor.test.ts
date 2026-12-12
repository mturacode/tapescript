import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { doctor } from '../src/doctor.js';

function script(dir: string, name: string, body: string): string {
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
}

describe('doctor', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tapescript-doctor-'));
  const ffmpeg = script(dir, 'ffmpeg', 'case "$1" in -version) echo "ffmpeg version 7.1-test";; *) echo " V....D libx264  libx264 H.264";; esac');
  const ffprobe = script(dir, 'ffprobe', 'echo "ffprobe version 7.1-test"');
  const whisper = script(dir, 'whisper-cli', 'echo "usage: whisper-cli [options] file0 file1 ..." >&2');
  const model = join(dir, 'ggml-base.en.bin');
  writeFileSync(model, '');

  it('reports everything found', async () => {
    const r = await doctor({ ffmpeg, ffprobe, whisper }, { TAPESCRIPT_WHISPER_MODEL: model }, 'linux');
    expect(r.ok).toBe(true);
    expect(r.text).toContain(`ok       ffmpeg       ${ffmpeg} (7.1-test)`);
    expect(r.text).toContain('ok       whisper-cli');
    expect(r.text).toContain(`ok       model        ${model}`);
    expect(r.text).toContain('info     video        libx264');
    expect(r.text).toMatch(/all set\n$/);
  });

  it('prints install hints for missing tools and fails', async () => {
    const r = await doctor({ ffmpeg: null, ffprobe: null, whisper: null }, { TAPESCRIPT_WHISPER_MODEL: join(dir, 'nope.bin') }, 'darwin');
    expect(r.ok).toBe(false);
    expect(r.text).toContain('missing  ffmpeg       not found. Fix: brew install ffmpeg');
    expect(r.text).toContain('brew install whisper-cpp');
    expect(r.text).toContain('nope.bin does not exist');
  });
});
