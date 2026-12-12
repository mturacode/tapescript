import { splitTokens } from './text.js';
import type { Word } from './types.js';

/**
 * The `.tape` file: the transcript as plain text, one sentence per line.
 * Lines whose first non-space character is `#` are comments and are ignored,
 * so prefixing a line with `#` cuts it while keeping it readable.
 */

export const TAPE_HEADER = [
  '# tapescript transcript. Delete words or lines to cut them from the media.',
  '# Lines starting with # are ignored: comment a line out to cut it.',
  '# Then run: tapescript render <media>',
];

const SENTENCE_END = /[.?!…]["'”’)\]]*$/u;
const MAX_WORDS_PER_LINE = 40;

/** Group word indices into lines: break after sentence-ending punctuation or after 40 words. */
export function sentenceLines(words: readonly Pick<Word, 'text'>[]): number[][] {
  const lines: number[][] = [];
  let cur: number[] = [];
  words.forEach((w, i) => {
    cur.push(i);
    if (SENTENCE_END.test(w.text) || cur.length >= MAX_WORDS_PER_LINE) {
      lines.push(cur);
      cur = [];
    }
  });
  if (cur.length > 0) lines.push(cur);
  return lines;
}

export interface FormatOptions {
  sourceName?: string;
  /** When given, words with keep[i] === false are left out. */
  keep?: readonly boolean[];
}

export function formatTape(words: readonly Pick<Word, 'text'>[], opts: FormatOptions = {}): string {
  const header = [...TAPE_HEADER];
  if (opts.sourceName) header.splice(1, 0, `# source: ${opts.sourceName}`);
  const body: string[] = [];
  for (const line of sentenceLines(words)) {
    const kept = opts.keep ? line.filter((i) => opts.keep![i]) : line;
    if (kept.length === 0) continue;
    body.push(kept.map((i) => words[i]!.text).join(' '));
  }
  return [...header, '', ...body, ''].join('\n');
}

export interface TapeToken {
  text: string;
  /** 1-based line number in the .tape file. */
  line: number;
}

export function parseTape(text: string): TapeToken[] {
  const out: TapeToken[] = [];
  text.split(/\r?\n/).forEach((raw, idx) => {
    if (/^\s*#/.test(raw)) return;
    for (const t of splitTokens(raw)) out.push({ text: t, line: idx + 1 });
  });
  return out;
}
