import { isLexical, normalizeToken } from './text.js';
import type { Word } from './types.js';

/**
 * whisper.cpp integration. Verified against whisper-cli 1.9.6 (`whisper-cli --help`):
 *   -ojf  --output-json-full  per-token text + offsets (ms) + p
 *   -of   --output-file       output path without extension
 *   -np   --no-prints         keep stdout clean
 *   -l    --language          'auto' or a code
 *   -t    --threads
 *   --prompt                  initial prompt
 */
export interface WhisperArgsOptions {
  model: string;
  wav: string;
  outBase: string;
  language: string;
  threads: number;
  prompt?: string;
}

export function buildWhisperArgs(o: WhisperArgsOptions): string[] {
  const args = ['-m', o.model, '-f', o.wav, '-ojf', '-of', o.outBase, '-np', '-l', o.language, '-t', String(o.threads)];
  if (o.prompt) args.push('--prompt', o.prompt);
  return args;
}

/** Default language: English-only models (".en") must run with "en"; others auto-detect. */
export function defaultLanguage(modelPath: string): string {
  return /\.en(\.|-|_|$)/.test(modelPath.replace(/\.bin$/, '')) ? 'en' : 'auto';
}

interface RawToken {
  text: string;
  offsets: { from: number; to: number };
}
interface RawSegment {
  offsets: { from: number; to: number };
  tokens?: RawToken[];
}

/**
 * Whisper sometimes glues a filler onto the previous word as a separate BPE token
 * without a leading space (" So" + "um" -> "Soum"). We split those back out so the
 * filler can be cut on its own. Only exact matches of these tokens trigger a split.
 */
const GLUED_FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'uhm', 'erm', 'hmm', 'mm']);

export interface ParseOptions {
  splitGluedFillers?: boolean;
}

interface Building {
  raw: string; // latin1-encoded bytes of the word so far
  start: number;
  end: number;
  hasCore: boolean;
}

/**
 * Parse whisper-cli `-ojf` output into words.
 *
 * The file is decoded as latin1 on purpose: BPE tokens can split a multi-byte UTF-8
 * character across two tokens, so individual token strings are not valid UTF-8.
 * Concatenating the raw bytes per word and decoding once restores the character.
 */
export function parseWhisperFullJson(data: Buffer | string, opts: ParseOptions = {}): Word[] {
  const splitGlued = opts.splitGluedFillers ?? true;
  const text = typeof data === 'string' ? Buffer.from(data, 'utf8').toString('latin1') : data.toString('latin1');
  const json = JSON.parse(text) as { transcription?: RawSegment[] };
  if (!json || !Array.isArray(json.transcription)) {
    throw new Error('whisper JSON has no "transcription" array; was whisper-cli run with -ojf?');
  }

  const out: { text: string; start: number; end: number; segEnd: number }[] = [];
  for (const seg of json.transcription) {
    let cur: Building | null = null;
    const flush = () => {
      if (cur) {
        const t = Buffer.from(cur.raw, 'latin1').toString('utf8').trim();
        if (t.length > 0) out.push({ text: t, start: cur.start, end: cur.end, segEnd: seg.offsets.to });
      }
      cur = null;
    };
    for (const tok of seg.tokens ?? []) {
      const raw = tok.text;
      if (raw.length === 0 || /^\[_.*\]$/.test(raw)) continue; // [_BEG_], [_TT_123], ...
      const decoded = Buffer.from(raw, 'latin1').toString('utf8');
      // An incomplete UTF-8 sequence decodes to U+FFFD; it is part of a real character.
      const lexical = isLexical(decoded) || decoded.includes('�');
      const startsWord = raw.startsWith(' ');
      const glued =
        splitGlued &&
        !startsWord &&
        cur !== null &&
        (cur as Building).hasCore &&
        GLUED_FILLERS.has(decoded.toLowerCase());
      if (cur === null || startsWord || glued) {
        flush();
        cur = { raw, start: tok.offsets.from, end: tok.offsets.to, hasCore: lexical };
        continue;
      }
      const c: Building = cur;
      c.raw += raw;
      if (lexical) {
        if (!c.hasCore) {
          c.start = tok.offsets.from;
          c.hasCore = true;
        }
        c.end = tok.offsets.to;
      }
    }
    flush();
  }

  // Fold punctuation-only "words" into their neighbour; they cannot be aligned on their own.
  const folded: typeof out = [];
  for (const w of out) {
    if (normalizeToken(w.text) === '') {
      const prev = folded[folded.length - 1];
      if (prev) prev.text += w.text;
      continue;
    }
    folded.push({ ...w });
  }
  return repairTimings(folded);
}

/**
 * whisper offsets are coarse: runs of words can share one timestamp with zero length,
 * and timestamps can step backwards slightly. Make them monotonic and spread
 * zero-length runs evenly up to the next distinct timestamp.
 */
export function repairTimings(words: { text: string; start: number; end: number; segEnd?: number }[]): Word[] {
  const ws = words.map((w) => ({ text: w.text, start: w.start, end: w.end, segEnd: w.segEnd ?? w.end }));
  for (let i = 1; i < ws.length; i++) {
    const p = ws[i - 1]!;
    const w = ws[i]!;
    if (w.start < p.start) w.start = p.start;
    if (w.end < w.start) w.end = w.start;
  }
  let i = 0;
  while (i < ws.length) {
    const w = ws[i]!;
    if (w.end > w.start) {
      i++;
      continue;
    }
    let j = i;
    while (j < ws.length && ws[j]!.end <= ws[j]!.start && ws[j]!.start === w.start) j++;
    const next = ws[j];
    let limit = next ? next.start : Math.max(w.segEnd, w.start + 200 * (j - i));
    if (limit <= w.start) limit = w.start + 40 * (j - i);
    const step = (limit - w.start) / (j - i);
    for (let k = i; k < j; k++) {
      ws[k]!.start = Math.round(w.start + step * (k - i));
      ws[k]!.end = Math.round(w.start + step * (k - i + 1));
    }
    i = j;
  }
  return ws.map(({ text, start, end }) => ({ text, start, end }));
}
