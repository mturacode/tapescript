import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildWhisperArgs, defaultLanguage, parseWhisperFullJson, repairTimings } from '../src/whisper.js';

const fixture = readFileSync(new URL('./fixtures/whisper-full.json', import.meta.url));

describe('parseWhisperFullJson', () => {
  const words = parseWhisperFullJson(fixture);

  it('builds words from space-prefixed tokens and skips special tokens', () => {
    expect(words.map((w) => w.text)).toEqual([
      'So', 'um,', 'we', 'ship', 'the', 'tape', 'today.',
      'You', 'know,', 'it', 'is,', 'uh,', 'plain', 'text.',
      'And', 'this', 'is', 'the', 'end.',
    ]);
  });

  it('splits a filler glued onto the previous word ("So"+"um")', () => {
    expect(words[0]).toEqual({ text: 'So', start: 120, end: 190 });
    expect(words[1]).toEqual({ text: 'um,', start: 190, end: 380 });
  });

  it('keeps glued fillers joined when splitting is disabled', () => {
    const w = parseWhisperFullJson(fixture, { splitGluedFillers: false });
    expect(w[0]!.text).toBe('Soum,');
  });

  it('does not let trailing punctuation tokens stretch word timing', () => {
    const is = words[10]!;
    expect(is).toEqual({ text: 'is,', start: 3730, end: 4100 });
    expect(words[6]).toEqual({ text: 'today.', start: 1700, end: 2100 });
  });

  it('spreads zero-length runs up to the next timestamp', () => {
    expect(words.slice(14, 18)).toEqual([
      { text: 'And', start: 8620, end: 8653 },
      { text: 'this', start: 8653, end: 8685 },
      { text: 'is', start: 8685, end: 8718 },
      { text: 'the', start: 8718, end: 8750 },
    ]);
    expect(words[2]).toEqual({ text: 'we', start: 950, end: 1030 });
  });

  it('produces monotonic, positive-length words', () => {
    for (let i = 0; i < words.length; i++) {
      expect(words[i]!.end).toBeGreaterThan(words[i]!.start);
      if (i > 0) expect(words[i]!.start).toBeGreaterThanOrEqual(words[i - 1]!.start);
    }
  });

  it('reassembles a UTF-8 character split across two BPE tokens', () => {
    // "şey" = c5 9f 65 79; whisper-cli writes token bytes raw, so " \xc5" and "\x9fey"
    // land in the file as two invalid-on-their-own UTF-8 strings.
    const u = (s: string) => Buffer.from(s, 'utf8');
    const file = Buffer.concat([
      u('{"transcription":[{"offsets":{"from":0,"to":1000},"tokens":['),
      u('{"text":" ııı","offsets":{"from":0,"to":300}},'),
      u('{"text":" '), Buffer.from([0xc5]), u('","offsets":{"from":300,"to":400}},'),
      u('{"text":"'), Buffer.from([0x9f]), u('ey","offsets":{"from":400,"to":700}}'),
      u(']}]}'),
    ]);
    const w = parseWhisperFullJson(file);
    expect(w.map((x) => x.text)).toEqual(['ııı', 'şey']);
    expect(w[1]).toEqual({ text: 'şey', start: 300, end: 700 });
  });

  it('rejects JSON without a transcription array', () => {
    expect(() => parseWhisperFullJson('{"result":{}}')).toThrow(/-ojf/);
  });
});

describe('repairTimings', () => {
  it('clamps backwards timestamps', () => {
    const w = repairTimings([
      { text: 'a', start: 100, end: 200 },
      { text: 'b', start: 90, end: 150 },
    ]);
    expect(w[1]).toEqual({ text: 'b', start: 100, end: 150 });
  });
  it('gives a trailing zero-length word some duration', () => {
    const w = repairTimings([{ text: 'a', start: 100, end: 100, segEnd: 500 }]);
    expect(w[0]).toEqual({ text: 'a', start: 100, end: 500 });
  });
});

describe('buildWhisperArgs', () => {
  it('uses full JSON output and no prints', () => {
    expect(
      buildWhisperArgs({ model: 'm.bin', wav: 'a.wav', outBase: '/tmp/x', language: 'en', threads: 4 }),
    ).toEqual(['-m', 'm.bin', '-f', 'a.wav', '-ojf', '-of', '/tmp/x', '-np', '-l', 'en', '-t', '4']);
  });
  it('passes an initial prompt through', () => {
    const a = buildWhisperArgs({ model: 'm', wav: 'w', outBase: 'o', language: 'auto', threads: 2, prompt: 'Um, uh.' });
    expect(a.slice(-2)).toEqual(['--prompt', 'Um, uh.']);
  });
});

describe('defaultLanguage', () => {
  it('forces en for English-only models', () => {
    expect(defaultLanguage('/x/ggml-base.en.bin')).toBe('en');
    expect(defaultLanguage('/x/ggml-tiny.en-q5_1.bin')).toBe('en');
    expect(defaultLanguage('/x/ggml-base.bin')).toBe('auto');
    expect(defaultLanguage('/x/ggml-large-v3-turbo.bin')).toBe('auto');
  });
});
