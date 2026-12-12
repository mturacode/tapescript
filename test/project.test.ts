import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeEdit, loadSidecar, sha256File, tapePaths, verifySource } from '../src/project.js';
import { formatTape } from '../src/tape.js';
import type { Sidecar, Word } from '../src/types.js';

const words: Word[] = [
  { text: 'So', start: 100, end: 300 },
  { text: 'um,', start: 400, end: 600 },
  { text: 'this', start: 1000, end: 1200 },
  { text: 'is', start: 1300, end: 1400 },
  { text: 'a', start: 1500, end: 1550 },
  { text: 'test.', start: 1600, end: 2000 },
];

function sidecar(over: Partial<Sidecar> = {}): Sidecar {
  return {
    format: 'tapescript-sidecar',
    version: 1,
    source: { file: 'talk.mp4', sha256: 'abc', size: 3, durationMs: 2500, hasVideo: true, hasAudio: true },
    whisper: { model: 'ggml-base.en.bin', language: 'en' },
    words,
    originalText: formatTape(words),
    silences: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over,
  };
}

describe('tapePaths', () => {
  it('puts the tape next to the media', () => {
    expect(tapePaths('/v/talk.mp4')).toEqual({ tape: '/v/talk.tape', sidecar: '/v/talk.tape.json' });
    expect(tapePaths('/v/talk.mp4', '/t/x.tape')).toEqual({ tape: '/t/x.tape', sidecar: '/t/x.tape.json' });
  });
});

describe('sidecar and source checks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tapescript-project-'));
  const media = join(dir, 'talk.mp4');
  writeFileSync(media, 'abc');
  const hash = createHash('sha256').update('abc').digest('hex');

  it('hashes files', async () => {
    expect(await sha256File(media)).toBe(hash);
  });

  it('accepts the matching source and rejects another', async () => {
    await expect(verifySource(media, sidecar({ source: { ...sidecar().source, sha256: hash } }))).resolves.toBeUndefined();
    await expect(verifySource(media, sidecar())).rejects.toThrow(/does not match the transcribed source.*--force/);
  });

  it('loads valid sidecars and explains missing or foreign ones', async () => {
    const p = join(dir, 'talk.tape.json');
    writeFileSync(p, JSON.stringify(sidecar()));
    expect((await loadSidecar(p)).words).toHaveLength(6);
    await expect(loadSidecar(join(dir, 'nope.json'))).rejects.toThrow(/run "tapescript transcribe/);
    writeFileSync(p, '{"format":"other"}');
    await expect(loadSidecar(p)).rejects.toThrow(/not a tapescript v1 sidecar/);
  });
});

describe('computeEdit', () => {
  const base = { fillers: null, padMs: 0, keepReplaced: false, snap: true };

  it('keeps everything for an untouched tape', () => {
    const e = computeEdit(sidecar(), formatTape(words), base);
    expect(e.plan.keep).toEqual([{ start: 0, end: 2500 }]);
    expect(e.stats).toEqual({ words: 6, kept: 6, deleted: 0, fillers: 0 });
  });

  it('combines deletions from the text with detected fillers', () => {
    const e = computeEdit(sidecar(), 'So um, this is test.\n', { ...base, fillers: '@en' });
    expect(e.removed).toEqual([null, 'filler', null, null, 'deleted', null]);
    expect(e.stats).toEqual({ words: 6, kept: 4, deleted: 1, fillers: 1 });
    expect(e.plan.cuts.map((c) => c.reason)).toEqual(['filler', 'deleted']);
  });

  it('reports inserted text as a warning', () => {
    const e = computeEdit(sidecar(), 'So um, this is a brand new test.\n', base);
    expect(e.warnings.map((w) => w.kind)).toEqual(['inserted']);
  });

  it('snaps to stored silences unless disabled', () => {
    const s = sidecar({ silences: { noiseDb: -40, minMs: 60, ranges: [{ start: 280, end: 950 }] } });
    const tape = 'So this is a test.\n';
    expect(computeEdit(s, tape, base).plan.cuts[0]).toMatchObject({ start: 280, end: 950 });
    expect(computeEdit(s, tape, { ...base, snap: false }).plan.cuts[0]).toMatchObject({ start: 300, end: 1000 });
  });
});
