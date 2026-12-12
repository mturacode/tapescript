import { mapTime } from './edl.js';
import type { Range, Word } from './types.js';

export interface TimedText {
  text: string;
  start: number;
  end: number;
}

export interface CueOptions {
  maxChars?: number;
  maxDurationMs?: number;
  /** Start a new cue when the output-time gap between words is larger than this. */
  breakGapMs?: number;
}

/**
 * Re-time kept words onto the edited output timeline.
 * `captionText[i]` overrides the word text ('' hides it, null keeps the original).
 */
export function retimeWords(
  words: readonly Word[],
  kept: readonly boolean[],
  keep: readonly Range[],
  captionText: readonly (string | null)[] = [],
): TimedText[] {
  const out: TimedText[] = [];
  words.forEach((w, i) => {
    if (!kept[i]) return;
    const text = captionText[i] ?? w.text;
    if (text === '') return;
    const start = mapTime(keep, w.start);
    const end = mapTime(keep, w.end);
    if (end <= start) return; // the word fell entirely inside a cut
    out.push({ text, start, end });
  });
  return out;
}

const SENTENCE_END = /[.?!…]["'”’)\]]*$/u;

export function groupCues(words: readonly TimedText[], o: CueOptions = {}): TimedText[] {
  const maxChars = o.maxChars ?? 42;
  const maxDur = o.maxDurationMs ?? 5000;
  const breakGap = o.breakGapMs ?? 700;
  const cues: TimedText[] = [];
  let cur: TimedText | null = null;
  let prevEnd = -Infinity;
  for (const w of words) {
    if (cur) {
      const tooLong = cur.text.length + 1 + w.text.length > maxChars;
      const tooSlow = w.end - cur.start > maxDur;
      const gap = w.start - prevEnd > breakGap;
      if (tooLong || tooSlow || gap) {
        cues.push(cur);
        cur = null;
      }
    }
    if (cur) {
      cur.text += ' ' + w.text;
      cur.end = w.end;
    } else {
      cur = { ...w };
    }
    prevEnd = w.end;
    if (SENTENCE_END.test(w.text)) {
      cues.push(cur);
      cur = null;
    }
  }
  if (cur) cues.push(cur);
  // Cues must not overlap: players stack overlapping cues.
  for (let i = 0; i + 1 < cues.length; i++) {
    if (cues[i]!.end > cues[i + 1]!.start) cues[i]!.end = cues[i + 1]!.start;
  }
  return cues.filter((c) => c.end > c.start);
}

function stamp(ms: number, sep: ',' | '.'): string {
  const t = Math.max(0, Math.round(ms));
  const h = Math.floor(t / 3_600_000);
  const m = Math.floor(t / 60_000) % 60;
  const s = Math.floor(t / 1000) % 60;
  const r = t % 1000;
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)}${sep}${p(r, 3)}`;
}

export function toSrt(cues: readonly TimedText[]): string {
  return cues.map((c, i) => `${i + 1}\n${stamp(c.start, ',')} --> ${stamp(c.end, ',')}\n${c.text}\n`).join('\n');
}

export function toVtt(cues: readonly TimedText[]): string {
  return 'WEBVTT\n\n' + cues.map((c) => `${stamp(c.start, '.')} --> ${stamp(c.end, '.')}\n${c.text}\n`).join('\n');
}
