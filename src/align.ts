import { lcsPairs } from './diff.js';
import { parseTape } from './tape.js';
import { normalizeToken } from './text.js';
import type { Word } from './types.js';

export interface AlignWarning {
  kind: 'inserted' | 'replaced';
  /** 1-based line in the edited .tape where the unmatched text starts. */
  line: number;
  /** The edited text that has no counterpart in the original transcript. */
  text: string;
  /** For 'replaced': the original words that were removed at the same spot. */
  replaced?: string;
  /** What tapescript did about it, in words a person can act on. */
  action: string;
}

export interface Alignment {
  /** keep[i] is true when original word i survives the edit. */
  keep: boolean[];
  /** Caption text overrides for kept words (only with keepReplaced). null = use the original text. */
  captionText: (string | null)[];
  warnings: AlignWarning[];
}

export interface AlignOptions {
  /**
   * Treat "deleted words immediately replaced by new text" as a transcript correction:
   * keep the original audio and use the new text in captions. Off by default because a
   * replacement is ambiguous; by default the original audio is cut and a warning is raised.
   */
  keepReplaced?: boolean;
}

/**
 * Align an edited .tape against the original word sequence.
 * Matching is word-level LCS on normalized tokens (case, punctuation and Unicode form ignored).
 * Text that cannot be matched is never silently dropped: it is reported as a warning.
 */
export function alignTape(words: readonly Pick<Word, 'text'>[], tapeText: string, opts: AlignOptions = {}): Alignment {
  const orig = words.map((w) => normalizeToken(w.text));
  const editedTokens = parseTape(tapeText).filter((t) => normalizeToken(t.text) !== '');
  const edited = editedTokens.map((t) => normalizeToken(t.text));

  const pairs = lcsPairs(orig, edited);
  const keep = new Array<boolean>(words.length).fill(false);
  const captionText = new Array<string | null>(words.length).fill(null);
  const warnings: AlignWarning[] = [];

  let pi = 0;
  let pj = 0;
  const hunk = (iEnd: number, jEnd: number) => {
    if (jEnd > pj) {
      const ins = editedTokens.slice(pj, jEnd);
      const text = ins.map((t) => t.text).join(' ');
      const line = ins[0]!.line;
      if (iEnd > pi) {
        const replaced = words.slice(pi, iEnd).map((w) => w.text).join(' ');
        if (opts.keepReplaced) {
          for (let i = pi; i < iEnd; i++) keep[i] = true;
          captionText[pi] = text;
          for (let i = pi + 1; i < iEnd; i++) captionText[i] = '';
          warnings.push({ kind: 'replaced', line, text, replaced, action: 'kept the original audio, captions use the new text' });
        } else {
          warnings.push({
            kind: 'replaced',
            line,
            text,
            replaced,
            action: 'the original words are cut and the new text is ignored (pass --keep-replaced to treat it as a transcript correction)',
          });
        }
      } else {
        warnings.push({ kind: 'inserted', line, text, action: 'ignored: tapescript only cuts, it cannot add speech' });
      }
    }
  };
  for (const [i, j] of pairs) {
    hunk(i, j);
    keep[i] = true;
    pi = i + 1;
    pj = j + 1;
  }
  hunk(words.length, edited.length);
  return { keep, captionText, warnings };
}

export function formatWarning(w: AlignWarning): string {
  if (w.kind === 'replaced') return `line ${w.line}: "${w.replaced}" was replaced by "${w.text}": ${w.action}`;
  return `line ${w.line}: "${w.text}" is not in the original transcript: ${w.action}`;
}
