import { describe, expect, it } from 'vitest';
import { alignTape, formatWarning } from '../src/align.js';
import { formatTape, parseTape, sentenceLines } from '../src/tape.js';

const w = (s: string) => s.split(' ').map((text, i) => ({ text, start: i * 100, end: i * 100 + 80 }));

describe('tape format', () => {
  const words = w('So um, we ship today. You know, it works! And this is the end');

  it('puts one sentence per line', () => {
    expect(sentenceLines(words)).toEqual([[0, 1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12, 13]]);
  });

  it('writes a commented header and the sentences', () => {
    const t = formatTape(words, { sourceName: 'talk.mp4' });
    const lines = t.split('\n');
    expect(lines[0]!.startsWith('#')).toBe(true);
    expect(lines).toContain('# source: talk.mp4');
    expect(lines).toContain('So um, we ship today.');
    expect(lines).toContain('You know, it works!');
    expect(t.endsWith('And this is the end\n')).toBe(true);
  });

  it('can leave out removed words and drops empty lines', () => {
    const keep = words.map((_, i) => i < 5);
    const t = formatTape(words, { keep });
    expect(t).toContain('So um, we ship today.');
    expect(t).not.toContain('You know');
  });

  it('breaks very long unpunctuated runs', () => {
    const long = Array.from({ length: 95 }, (_, i) => ({ text: `w${i}` }));
    expect(sentenceLines(long).map((l) => l.length)).toEqual([40, 40, 15]);
  });

  it('parses tokens with line numbers and skips comments', () => {
    expect(parseTape('# hi\n  a b\n\n  # c d\ne')).toEqual([
      { text: 'a', line: 2 },
      { text: 'b', line: 2 },
      { text: 'e', line: 5 },
    ]);
  });
});

describe('alignTape', () => {
  const words = w('So um, we ship the tape today. You know, it is, uh, plain text.');
  const orig = formatTape(words);

  it('keeps everything when the tape is unchanged', () => {
    const a = alignTape(words, orig);
    expect(a.keep.every(Boolean)).toBe(true);
    expect(a.warnings).toEqual([]);
  });

  it('marks deleted words', () => {
    const a = alignTape(words, 'So we ship the tape today.\nit is plain text.');
    expect(words.filter((_, i) => !a.keep[i]).map((x) => x.text)).toEqual(['um,', 'You', 'know,', 'uh,']);
    expect(a.warnings).toEqual([]);
  });

  it('ignores case and punctuation differences', () => {
    const a = alignTape(words, 'SO, UM we ship -- the tape today\nyou know it is uh plain text');
    expect(a.keep.every(Boolean)).toBe(true);
    expect(a.warnings).toEqual([]);
  });

  it('cuts a line that is commented out', () => {
    const a = alignTape(words, 'So um, we ship the tape today.\n# You know, it is, uh, plain text.');
    expect(a.keep.slice(0, 7).every(Boolean)).toBe(true);
    expect(a.keep.slice(7).some(Boolean)).toBe(false);
  });

  it('reports inserted text instead of ignoring it silently', () => {
    const a = alignTape(words, 'So um, we ship the brand new tape today.\nYou know, it is, uh, plain text.');
    expect(a.keep.every(Boolean)).toBe(true);
    expect(a.warnings).toHaveLength(1);
    expect(a.warnings[0]).toMatchObject({ kind: 'inserted', line: 1, text: 'brand new' });
    expect(formatWarning(a.warnings[0]!)).toMatch(/line 1: "brand new" is not in the original transcript/);
  });

  it('reports replacements and cuts the replaced audio by default', () => {
    const a = alignTape(words, 'So um, we ship the tape tomorrow.\nYou know, it is, uh, plain text.');
    expect(a.keep[6]).toBe(false);
    expect(a.warnings[0]).toMatchObject({ kind: 'replaced', text: 'tomorrow.', replaced: 'today.' });
    expect(a.warnings[0]!.action).toMatch(/--keep-replaced/);
  });

  it('treats replacements as corrections with keepReplaced', () => {
    const fixed = alignTape(words, 'So um, we ship the tape to day.\nYou know, it is, uh, plain text.', { keepReplaced: true });
    expect(fixed.keep.every(Boolean)).toBe(true);
    expect(fixed.captionText[6]).toBe('to day.');
    expect(fixed.warnings[0]!.kind).toBe('replaced');
  });

  it('reports text appended after the last word', () => {
    const a = alignTape(words, orig + '\nThe end.');
    expect(a.warnings.map((x) => x.text)).toEqual(['The end.']);
    expect(a.warnings[0]!.kind).toBe('inserted');
  });

  it('treats an empty tape as cutting everything', () => {
    const a = alignTape(words, '# nothing left\n');
    expect(a.keep.some(Boolean)).toBe(false);
    expect(a.warnings).toEqual([]);
  });
});
