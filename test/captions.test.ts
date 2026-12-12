import { describe, expect, it } from 'vitest';
import { groupCues, retimeWords, toSrt, toVtt } from '../src/captions.js';
import type { Word } from '../src/types.js';

const words: Word[] = [
  { text: 'So', start: 100, end: 300 },
  { text: 'um,', start: 400, end: 600 },
  { text: 'this', start: 1000, end: 1200 },
  { text: 'works.', start: 1300, end: 1700 },
  { text: 'Next', start: 5000, end: 5300 },
  { text: 'line', start: 5400, end: 5800 },
];

describe('retimeWords', () => {
  it('drops removed words and shifts the rest onto the output timeline', () => {
    const kept = [true, false, true, true, true, true];
    const keep = [{ start: 0, end: 350 }, { start: 950, end: 2000 }, { start: 4900, end: 6000 }];
    expect(retimeWords(words, kept, keep)).toEqual([
      { text: 'So', start: 100, end: 300 },
      { text: 'this', start: 400, end: 600 },
      { text: 'works.', start: 700, end: 1100 },
      { text: 'Next', start: 1500, end: 1800 },
      { text: 'line', start: 1900, end: 2300 },
    ]);
  });

  it('applies caption text overrides and hides empty ones', () => {
    const keep = [{ start: 0, end: 6000 }];
    const out = retimeWords(words.slice(0, 2), [true, true], keep, ['So,', '']);
    expect(out).toEqual([{ text: 'So,', start: 100, end: 300 }]);
  });
});

describe('groupCues', () => {
  const timed = [
    { text: 'So', start: 100, end: 300 },
    { text: 'this', start: 400, end: 600 },
    { text: 'works.', start: 700, end: 1100 },
    { text: 'Next', start: 2500, end: 2800 },
    { text: 'line', start: 2900, end: 3300 },
  ];

  it('breaks on sentence ends and long gaps', () => {
    expect(groupCues(timed)).toEqual([
      { text: 'So this works.', start: 100, end: 1100 },
      { text: 'Next line', start: 2500, end: 3300 },
    ]);
  });

  it('breaks when a cue would get too long', () => {
    const cues = groupCues(timed, { maxChars: 8 });
    expect(cues.map((c) => c.text)).toEqual(['So this', 'works.', 'Next', 'line']);
  });

  it('never lets cues overlap', () => {
    const cues = groupCues(
      [
        { text: 'a', start: 0, end: 500 },
        { text: 'b', start: 400, end: 900 },
      ],
      { maxChars: 1 },
    );
    expect(cues[0]!.end).toBeLessThanOrEqual(cues[1]!.start);
  });
});

describe('caption formats', () => {
  const cues = [
    { text: 'Hello there.', start: 0, end: 1500 },
    { text: 'Bye', start: 3_723_004, end: 3_724_000 },
  ];
  it('writes SRT', () => {
    expect(toSrt(cues)).toBe('1\n00:00:00,000 --> 00:00:01,500\nHello there.\n\n2\n01:02:03,004 --> 01:02:04,000\nBye\n');
  });
  it('writes WebVTT', () => {
    expect(toVtt(cues)).toBe('WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nHello there.\n\n01:02:03.004 --> 01:02:04.000\nBye\n');
  });
});
