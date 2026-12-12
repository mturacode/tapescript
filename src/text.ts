/**
 * Token normalization shared by alignment and filler detection.
 * Case, punctuation and Unicode compatibility forms are ignored so that
 * "Editor." in the transcript matches "editor" typed by a person or agent.
 */
export function normalizeToken(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** True when the string has at least one letter or digit. */
export function isLexical(s: string): boolean {
  return /[\p{L}\p{N}]/u.test(s);
}

/** Split text into whitespace separated tokens. */
export function splitTokens(line: string): string[] {
  return line.split(/\s+/u).filter((t) => t.length > 0);
}
