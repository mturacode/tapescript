import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { alignTape, type AlignWarning } from './align.js';
import { buildPlan, type Plan, type RemoveReason } from './edl.js';
import { detectFillers, parseFillerSpec } from './fillers.js';
import type { Sidecar } from './types.js';

export function tapePaths(media: string, tapeOverride?: string): { tape: string; sidecar: string } {
  const tape = tapeOverride ?? media.slice(0, media.length - extname(media).length) + '.tape';
  return { tape, sidecar: tape + '.json' };
}

export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path)
      .on('data', (d) => h.update(d))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

export async function loadSidecar(path: string): Promise<Sidecar> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    throw new Error(`no sidecar at ${path}; run "tapescript transcribe <media>" first`);
  }
  const s = JSON.parse(raw) as Sidecar;
  if (s.format !== 'tapescript-sidecar' || s.version !== 1 || !Array.isArray(s.words)) {
    throw new Error(`${path} is not a tapescript v1 sidecar`);
  }
  return s;
}

/** Refuse to cut a different file than the one that was transcribed. */
export async function verifySource(media: string, s: Sidecar): Promise<void> {
  const hash = await sha256File(media);
  if (hash !== s.source.sha256) {
    throw new Error(
      `${basename(media)} does not match the transcribed source (${s.source.file}, sha256 ${s.source.sha256.slice(0, 12)}...). ` +
        'Re-run transcribe, or pass --force to cut anyway.',
    );
  }
}

export interface EditOptions {
  /** Filler spec ("@en,you know") or null to keep fillers. */
  fillers: string | null;
  maxGapMs?: number;
  padMs: number;
  keepReplaced: boolean;
  snap: boolean;
}

export const DEFAULT_PAD_MS = 60;

export interface EditResult {
  plan: Plan;
  kept: boolean[];
  removed: (RemoveReason | null)[];
  captionText: (string | null)[];
  warnings: AlignWarning[];
  stats: { words: number; kept: number; deleted: number; fillers: number };
}

/** Everything between "here is the edited text" and "here is the EDL". Pure; shared by plan, render and edit. */
export function computeEdit(s: Sidecar, tapeText: string, o: EditOptions): EditResult {
  const a = alignTape(s.words, tapeText, { keepReplaced: o.keepReplaced });
  const isFiller = o.fillers ? detectFillers(s.words, parseFillerSpec(o.fillers)) : s.words.map(() => false);
  const removed = s.words.map((_, i): RemoveReason | null => (!a.keep[i] ? 'deleted' : isFiller[i] ? 'filler' : null));
  const plan = buildPlan(s.words, removed, {
    durationMs: s.source.durationMs,
    padMs: o.padMs,
    ...(o.maxGapMs !== undefined ? { maxGapMs: o.maxGapMs } : {}),
    ...(o.snap && s.silences ? { silences: s.silences.ranges } : {}),
  });
  const kept = removed.map((r) => r === null);
  return {
    plan,
    kept,
    removed,
    captionText: a.captionText,
    warnings: a.warnings,
    stats: {
      words: s.words.length,
      kept: kept.filter(Boolean).length,
      deleted: removed.filter((r) => r === 'deleted').length,
      fillers: removed.filter((r) => r === 'filler').length,
    },
  };
}
