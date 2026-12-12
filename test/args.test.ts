import { describe, expect, it } from 'vitest';
import { joinNegativeValues, parseCommand } from '../src/args.js';

describe('joinNegativeValues', () => {
  it('glues negative numbers to value options only', () => {
    expect(joinNegativeValues(['--loudness', '-16', '-o', '-1.mp4', 'x.mp4', '--fillers', '-3'])).toEqual(['--loudness=-16', '-o-1.mp4', 'x.mp4', '--fillers', '-3']);
  });
});

describe('parseCommand', () => {
  it('handles help and version', () => {
    expect(parseCommand([])).toEqual({ cmd: 'help' });
    expect(parseCommand(['--help'])).toEqual({ cmd: 'help' });
    expect(parseCommand(['render', '--help'])).toEqual({ cmd: 'help' });
    expect(parseCommand(['--version'])).toEqual({ cmd: 'version' });
    expect(parseCommand(['doctor'])).toEqual({ cmd: 'doctor' });
  });

  it('parses transcribe options', () => {
    expect(parseCommand(['transcribe', 'a.mp4', '--model', 'm.bin', '--threads', '4', '--language', 'tr'])).toEqual({
      cmd: 'transcribe',
      media: 'a.mp4',
      force: false,
      model: 'm.bin',
      threads: 4,
      language: 'tr',
    });
  });

  it('parses render options with defaults', () => {
    expect(parseCommand(['render', 'a.mp4', '--fillers', '--loudness', '-16', '--captions', 'srt', '-o', 'out.mp4'])).toEqual({
      cmd: 'render',
      media: 'a.mp4',
      edit: { fillers: '@en', padMs: 60, keepReplaced: false, snap: true },
      force: false,
      json: false,
      output: 'out.mp4',
      loudness: -16,
      captions: 'srt',
    });
  });

  it('lets --filler-words imply fillers and reads gap and pad', () => {
    const c = parseCommand(['plan', 'a.mp4', '--filler-words', '@tr,şey', '--max-gap', '400', '--pad', '0', '--no-snap', '--json']);
    expect(c).toMatchObject({ cmd: 'plan', json: true, edit: { fillers: '@tr,şey', maxGapMs: 400, padMs: 0, snap: false } });
  });

  it('rejects bad input with clear messages', () => {
    expect(() => parseCommand(['cut', 'a.mp4'])).toThrow(/unknown command "cut"/);
    expect(() => parseCommand(['render'])).toThrow(/exactly one media file/);
    expect(() => parseCommand(['render', 'a.mp4', 'b.mp4'])).toThrow(/exactly one media file/);
    expect(() => parseCommand(['render', 'a.mp4', '--captions', 'ass'])).toThrow(/srt or vtt/);
    expect(() => parseCommand(['render', 'a.mp4', '--loudness', '16'])).toThrow(/between -70 and -5/);
    expect(() => parseCommand(['render', 'a.mp4', '--max-gap', 'soon'])).toThrow(/--max-gap expects a number/);
    expect(() => parseCommand(['transcribe', 'a.mp4', '--threads', '1.5'])).toThrow(/integer/);
    expect(() => parseCommand(['render', 'a.mp4', '--bogus'])).toThrow(/Unknown option/);
  });
});
