import { describe, expect, it } from 'vitest';
import { buildPlan, invert, mapTime, mergeCuts, type RemoveReason } from '../src/edl.js';
import type { Word } from '../src/types.js';

// "a b c d e" one word per second, each word 500ms long.
const words: Word[] = ['a', 'b', 'c', 'd', 'e'].map((text, i) => ({ text, start: 1000 + i * 1000, end: 1500 + i * 1000 }));
const none = (): (RemoveReason | null)[] => words.map(() => null);

describe('buildPlan', () => {
  it('keeps everything when nothing is removed', () => {
    const p = buildPlan(words, none(), { durationMs: 6000, padMs: 50 });
    expect(p.keep).toEqual([{ start: 0, end: 6000 }]);
    expect(p.cuts).toEqual([]);
    expect(p.outputMs).toBe(6000);
  });

  it('cuts a deleted word and leaves padding next to its neighbours', () => {
    const r = none();
    r[2] = 'deleted';
    const p = buildPlan(words, r, { durationMs: 6000, padMs: 50 });
    // b ends 2500, c is 3000-3500, d starts 4000
    expect(p.cuts).toEqual([{ start: 2550, end: 3950, reason: 'deleted', text: 'c' }]);
    expect(p.keep).toEqual([{ start: 0, end: 2550 }, { start: 3950, end: 6000 }]);
    expect(p.outputMs).toBe(6000 - 1400);
  });

  it('always covers the deleted word even when padding would overlap it', () => {
    const tight: Word[] = [
      { text: 'x', start: 0, end: 100 },
      { text: 'y', start: 110, end: 150 },
      { text: 'z', start: 160, end: 300 },
    ];
    const p = buildPlan(tight, [null, 'deleted', null], { durationMs: 400, padMs: 50 });
    expect(p.cuts[0]).toMatchObject({ start: 110, end: 150 });
  });

  it('cuts from the very start or to the very end when edge words are deleted', () => {
    const r = none();
    r[0] = 'deleted';
    r[4] = 'deleted';
    const p = buildPlan(words, r, { durationMs: 6000, padMs: 50 });
    expect(p.cuts.map((c) => [c.start, c.end])).toEqual([[0, 1950], [4550, 6000]]);
  });

  it('merges adjacent deleted words into one cut and labels filler-only cuts', () => {
    const r = none();
    r[1] = 'filler';
    r[2] = 'deleted';
    r[4] = 'filler';
    const p = buildPlan(words, r, { durationMs: 5600, padMs: 0 });
    expect(p.cuts).toEqual([
      { start: 1500, end: 4000, reason: 'deleted', text: 'b c' },
      { start: 4500, end: 5600, reason: 'filler', text: 'e' },
    ]);
  });

  it('shortens long pauses with maxGapMs, including leading and trailing silence', () => {
    const p = buildPlan(words, none(), { durationMs: 7000, padMs: 50, maxGapMs: 300 });
    // gaps between words are 500ms -> keep 300 (cut the middle 200)
    expect(p.cuts).toEqual([
      { start: 0, end: 850, reason: 'gap', text: '' },
      { start: 1650, end: 1850, reason: 'gap', text: '' },
      { start: 2650, end: 2850, reason: 'gap', text: '' },
      { start: 3650, end: 3850, reason: 'gap', text: '' },
      { start: 4650, end: 4850, reason: 'gap', text: '' },
      { start: 5650, end: 7000, reason: 'gap', text: '' },
    ]);
  });

  it('leaves short pauses alone', () => {
    const p = buildPlan(words, none(), { durationMs: 5500, padMs: 50, maxGapMs: 600 });
    expect(p.cuts.filter((c) => c.start > 0 && c.end < 5500)).toEqual([]);
  });

  it('snaps cut edges into detected silences', () => {
    // Real case from a `say` clip: whisper says "should" ends 4100 and "uh" is 4180-4340,
    // silencedetect says speech stops at 3672, "uh" spans 4119-4307, next word at 4601.
    const ws: Word[] = [
      { text: 'should,', start: 3730, end: 4100 },
      { text: 'uh,', start: 4180, end: 4340 },
      { text: 'cut', start: 4600, end: 4820 },
    ];
    const silences = [
      { start: 3672, end: 4119 },
      { start: 4307, end: 4601 },
      { start: 4717, end: 4798 },
    ];
    const p = buildPlan(ws, [null, 'filler', null], { durationMs: 6000, padMs: 60, silences });
    expect(p.cuts).toEqual([{ start: 3732, end: 4541, reason: 'filler', text: 'uh,' }]);
  });

  it('never snaps into a silence that starts before the kept word', () => {
    const ws: Word[] = [
      { text: 'kept', start: 3950, end: 4100 },
      { text: 'gone', start: 4200, end: 4400 },
      { text: 'next', start: 4500, end: 4800 },
    ];
    const p = buildPlan(ws, [null, 'deleted', null], { durationMs: 5000, padMs: 50, silences: [{ start: 1000, end: 3940 }, { start: 3600, end: 3940 }] });
    expect(p.cuts[0]!.start).toBe(4150);
  });

  it('produces an empty keep list when everything is deleted', () => {
    const p = buildPlan(words, words.map(() => 'deleted' as const), { durationMs: 6000, padMs: 50 });
    expect(p.keep).toEqual([]);
    expect(p.outputMs).toBe(0);
  });
});

describe('mergeCuts / invert / mapTime', () => {
  it('merges overlapping cuts and keeps the strongest reason', () => {
    expect(
      mergeCuts([
        { start: 500, end: 900, reason: 'gap', text: '' },
        { start: 100, end: 300, reason: 'filler', text: 'um' },
        { start: 300, end: 600, reason: 'deleted', text: 'x' },
      ]),
    ).toEqual([{ start: 100, end: 900, reason: 'deleted', text: 'um x' }]);
  });

  it('inverts cuts into keep ranges', () => {
    expect(invert([{ start: 0, end: 100 }, { start: 400, end: 500 }], 1000)).toEqual([
      { start: 100, end: 400 },
      { start: 500, end: 1000 },
    ]);
  });

  it('maps source time onto the output timeline', () => {
    const keep = [{ start: 0, end: 1000 }, { start: 2000, end: 3000 }];
    expect(mapTime(keep, 500)).toBe(500);
    expect(mapTime(keep, 1500)).toBe(1000);
    expect(mapTime(keep, 2500)).toBe(1500);
    expect(mapTime(keep, 9999)).toBe(2000);
  });
});
