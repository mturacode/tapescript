import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadEdit, render, transcribe } from '../src/pipeline.js';
import { resolveModel, resolveTools, runOk, which } from '../src/proc.js';
import { durationOf, measureLoudness } from './helpers.js';

/**
 * Full loop with real speech: macOS `say` -> transcribe -> delete a sentence -> render with
 * fillers, loudness and captions -> transcribe the output. Skips itself unless whisper-cli,
 * a model, ffmpeg and `say` are all present (so it never runs in CI).
 */
const tools = resolveTools();
const model = resolveModel(undefined);
const ready = !!(tools.ffmpeg && tools.ffprobe && tools.whisper && model && which('say'));

describe.skipIf(!ready)('whisper e2e (local only)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tapescript-e2e-'));
  const log = () => {};
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('removes fillers and a deleted sentence, and the result transcribes without them', async () => {
    const speech = join(dir, 'speech.aiff');
    await runOk('say', ['-o', speech, 'So um, this is a test of the editor. The weather was nice yesterday. You know, it should, uh, cut the filler words. [[slnc 600]] And this is the last sentence.']);
    const media = join(dir, 'talk.mp4');
    await runOk(tools.ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=25', '-i', speech, '-shortest',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', media]);

    const t = await transcribe(tools, media, { model: model! }, log);
    const tape = readFileSync(t.tape, 'utf8');
    expect(tape).toMatch(/weather was nice yesterday\./i);

    // Delete one sentence the way a user would: remove its line.
    writeFileSync(t.tape, tape.split('\n').filter((l) => !/weather/i.test(l)).join('\n'));
    const loaded = await loadEdit(media, { fillers: '@en', padMs: 60, keepReplaced: false, snap: true });
    expect(loaded.edit.warnings).toEqual([]);
    expect(loaded.edit.plan.cuts.some((c) => c.reason === 'deleted' && /weather/i.test(c.text))).toBe(true);

    const r = await render(tools, loaded, { loudness: -16, captions: 'srt' }, log);
    expect(await durationOf(tools, r.output)).toBeLessThan(t.durationMs - 1000);
    expect(Math.abs((await measureLoudness(tools.ffmpeg!, r.output)).lufs - -16)).toBeLessThan(1);
    expect(readFileSync(r.captions!, 'utf8')).not.toMatch(/weather|\bum\b|\buh\b/i);

    const again = join(dir, 'again.mp4');
    writeFileSync(again, readFileSync(r.output));
    const t2 = await transcribe(tools, again, { model: model! }, log);
    const text = readFileSync(t2.tape, 'utf8');
    expect(text).not.toMatch(/weather|yesterday/i);
    expect(text).not.toMatch(/\b(um|uh)\b/i);
    expect(text).toMatch(/last sentence/i);
  }, 120_000);
});
