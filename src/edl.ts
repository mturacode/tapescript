import type { Range, Word } from './types.js';

export type RemoveReason = 'deleted' | 'filler';

export interface Cut extends Range {
  reason: 'deleted' | 'filler' | 'gap';
  /** The removed words, for humans and agents reading the plan. Empty for gaps. */
  text: string;
}

export interface PlanOptions {
  durationMs: number;
  /** Audio kept around each cut so word edges are not clipped. */
  padMs: number;
  /** Shorten pauses between kept words to at most this many ms. Undefined disables it. */
  maxGapMs?: number;
  /** Detected silences; cut edges next to deleted words are moved into them. */
  silences?: Range[];
  /** How far whisper's word edge may be from the silence edge it is snapped to (default 100). */
  snapToleranceMs?: number;
}

export interface Plan {
  durationMs: number;
  outputMs: number;
  keep: Range[];
  cuts: Cut[];
}

interface Bound {
  start: number;
  end: number;
  virtual: boolean;
}

/**
 * Build the edit decision list. `removed[i]` says why word i is removed, or null if kept.
 *
 * The media is walked as a sequence of kept words with virtual words at 0 and at the end.
 * Between two neighbours, deleted words produce a cut that covers them fully and leaves
 * `padMs` of air next to the kept words; pauses between kept words longer than maxGapMs
 * are shortened by cutting their middle.
 */
export function buildPlan(words: readonly Word[], removed: readonly (RemoveReason | null)[], o: PlanOptions): Plan {
  const pad = o.padMs;
  const tol = o.snapToleranceMs ?? 100;
  const silences = o.silences ?? [];
  const dur = o.durationMs;
  const cuts: Cut[] = [];

  const bounds: { b: Bound; idx: number }[] = [{ b: { start: 0, end: 0, virtual: true }, idx: -1 }];
  words.forEach((w, i) => {
    if (removed[i] == null) bounds.push({ b: { start: w.start, end: w.end, virtual: false }, idx: i });
  });
  bounds.push({ b: { start: dur, end: dur, virtual: true }, idx: words.length });

  for (let n = 0; n + 1 < bounds.length; n++) {
    const { b: prev, idx: pi } = bounds[n]!;
    const { b: next, idx: ni } = bounds[n + 1]!;
    if (ni - pi > 1) {
      const first = words[pi + 1]!;
      const last = words[ni - 1]!;
      let cs = prev.virtual ? 0 : Math.max(prev.end, Math.min(first.start, prev.end + pad));
      let ce = next.virtual ? dur : Math.min(next.start, Math.max(last.end, next.start - pad));
      // Never leave part of a deleted word, even with odd timestamps.
      cs = Math.min(cs, first.start);
      ce = Math.max(ce, last.end);
      if (!prev.virtual) {
        // The silence after the kept word: it ends near whisper's word end (whisper tends to stretch
        // word ends up to the next word), starts no earlier than ~the word itself, and does not
        // start inside the deleted words.
        const s = nearestSilence(
          silences,
          prev.end,
          (x) => x.end >= prev.end - tol && x.start >= prev.start - 2 * tol && x.start <= first.start + 30,
        );
        // Speech really ends where the silence starts; whisper word ends are often late.
        if (s) cs = Math.min(Math.min(s.start + pad, s.end), first.start);
      }
      if (!next.virtual) {
        const s = nearestSilence(
          silences,
          next.start,
          (x) => x.start <= next.start + tol && x.end <= next.end + 2 * tol && x.end >= last.end - 30,
        );
        if (s) ce = Math.max(Math.max(s.end - pad, s.start), last.end);
      }
      cs = Math.max(0, cs);
      ce = Math.min(dur, ce);
      if (ce > cs) {
        const reasons = removed.slice(pi + 1, ni);
        const reason = reasons.every((r) => r === 'filler') ? 'filler' : 'deleted';
        const text = words.slice(pi + 1, ni).map((w) => w.text).join(' ');
        cuts.push({ start: cs, end: ce, reason, text });
      }
    } else if (o.maxGapMs !== undefined) {
      const gap = next.start - prev.end;
      if (gap > o.maxGapMs) {
        const half = o.maxGapMs / 2;
        // At the very start or end of the media there is only one side to keep air on.
        const cs = prev.virtual ? 0 : prev.end + half;
        const ce = next.virtual ? dur : next.start - half;
        if (ce - cs >= 1) cuts.push({ start: Math.round(cs), end: Math.round(ce), reason: 'gap', text: '' });
      }
    }
  }

  const merged = mergeCuts(cuts);
  const keep = invert(merged, dur);
  return { durationMs: dur, outputMs: keep.reduce((s, r) => s + (r.end - r.start), 0), keep, cuts: merged };
}

function nearestSilence(silences: readonly Range[], at: number, ok: (s: Range) => boolean): Range | null {
  let best: Range | null = null;
  let bestDist = Infinity;
  for (const s of silences) {
    if (!ok(s)) continue;
    const d = at < s.start ? s.start - at : at > s.end ? at - s.end : 0;
    if (d < bestDist || (d === bestDist && best && s.end - s.start > best.end - best.start)) {
      best = s;
      bestDist = d;
    }
  }
  return best;
}

/** Sort and merge overlapping or touching cuts. The merged reason is the most significant one. */
export function mergeCuts(cuts: readonly Cut[]): Cut[] {
  const rank = { gap: 0, filler: 1, deleted: 2 } as const;
  const sorted = [...cuts].sort((a, b) => a.start - b.start);
  const out: Cut[] = [];
  for (const c of sorted) {
    const last = out[out.length - 1];
    if (last && c.start <= last.end) {
      last.end = Math.max(last.end, c.end);
      if (rank[c.reason] > rank[last.reason]) last.reason = c.reason;
      last.text = [last.text, c.text].filter(Boolean).join(' ');
    } else {
      out.push({ ...c });
    }
  }
  return out;
}

/** Complement of sorted, non-overlapping cuts within [0, duration]. */
export function invert(cuts: readonly Range[], durationMs: number): Range[] {
  const keep: Range[] = [];
  let t = 0;
  for (const c of cuts) {
    if (c.start > t) keep.push({ start: t, end: c.start });
    t = Math.max(t, c.end);
  }
  if (durationMs > t) keep.push({ start: t, end: durationMs });
  return keep.filter((r) => r.end - r.start >= 1);
}

/** Map a source timestamp onto the edited output timeline. Times inside a cut snap to the cut point. */
export function mapTime(keep: readonly Range[], t: number): number {
  let acc = 0;
  for (const r of keep) {
    if (t < r.start) return acc;
    if (t <= r.end) return acc + (t - r.start);
    acc += r.end - r.start;
  }
  return acc;
}
