import { normalizeToken, splitTokens } from './text.js';
import type { Word } from './types.js';

/**
 * Filler presets. Single-word hesitation sounds are safe to cut everywhere;
 * phrases like "you know" and Turkish "şey" (also "thing") are real words in
 * other contexts, so they live in opt-in presets.
 */
export const FILLER_PRESETS: Record<string, string[]> = {
  en: ['um', 'umm', 'uh', 'uhh', 'uhm', 'erm', 'er', 'ah', 'hmm', 'mm', 'mhm'],
  'en-phrases': ['you know', 'i mean'],
  tr: ['ııı', 'ıı', 'eee', 'ee', 'ıh', 'şey'],
};

export const DEFAULT_FILLER_SPEC = '@en';

/**
 * Parse a filler spec: comma separated phrases, where `@name` expands a preset.
 * Example: "@en,@tr,you know,like".
 */
export function parseFillerSpec(spec: string = DEFAULT_FILLER_SPEC): string[][] {
  const phrases: string[][] = [];
  const seen = new Set<string>();
  for (const part of spec.split(',')) {
    const p = part.trim();
    if (!p) continue;
    const expanded = p.startsWith('@') ? FILLER_PRESETS[p.slice(1)] : [p];
    if (!expanded) throw new Error(`unknown filler preset "${p}" (known: ${Object.keys(FILLER_PRESETS).map((k) => '@' + k).join(', ')})`);
    for (const e of expanded) {
      const toks = splitTokens(e).map(normalizeToken).filter((t) => t.length > 0);
      const key = toks.join(' ');
      if (toks.length > 0 && !seen.has(key)) {
        seen.add(key);
        phrases.push(toks);
      }
    }
  }
  // Longest phrases first so "you know" wins over a single-word entry starting the same way.
  return phrases.sort((a, b) => b.length - a.length);
}

/** Returns isFiller[i] for every word. Multi-word phrases must match consecutive words. */
export function detectFillers(words: readonly Pick<Word, 'text'>[], phrases: string[][]): boolean[] {
  const norm = words.map((w) => normalizeToken(w.text));
  const out = new Array<boolean>(words.length).fill(false);
  for (let i = 0; i < norm.length; i++) {
    for (const ph of phrases) {
      if (i + ph.length > norm.length) continue;
      let ok = true;
      for (let k = 0; k < ph.length; k++) {
        if (norm[i + k] !== ph[k]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        for (let k = 0; k < ph.length; k++) out[i + k] = true;
        i += ph.length - 1;
        break;
      }
    }
  }
  return out;
}
