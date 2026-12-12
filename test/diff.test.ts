import { describe, expect, it } from 'vitest';
import { lcsPairs } from '../src/diff.js';

function dpLcsLength(a: string[], b: string[]): number {
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i]![j] = a[i - 1] === b[j - 1] ? dp[i - 1]![j - 1]! + 1 : Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!);
  return dp[a.length]![b.length]!;
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function checkPairs(a: string[], b: string[], pairs: [number, number][]) {
  let pi = -1;
  let pj = -1;
  for (const [i, j] of pairs) {
    expect(i).toBeGreaterThan(pi);
    expect(j).toBeGreaterThan(pj);
    expect(a[i]).toBe(b[j]);
    pi = i;
    pj = j;
  }
}

describe('lcsPairs', () => {
  it('handles empty inputs', () => {
    expect(lcsPairs([], [])).toEqual([]);
    expect(lcsPairs(['a'], [])).toEqual([]);
    expect(lcsPairs([], ['a'])).toEqual([]);
  });

  it('finds deletions', () => {
    expect(lcsPairs(['a', 'b', 'c', 'd'], ['a', 'c'])).toEqual([[0, 0], [2, 1]]);
  });

  it('matches a brute-force LCS length on 2000 random cases', () => {
    const r = rng(42);
    for (let n = 0; n < 2000; n++) {
      const alpha = 1 + Math.floor(r() * 5);
      const a = Array.from({ length: Math.floor(r() * 25) }, () => String.fromCharCode(97 + Math.floor(r() * alpha)));
      // b: mostly a subsequence of a (like a real edit) plus random noise
      const b = a.filter(() => r() > 0.3);
      if (r() > 0.5) b.splice(Math.floor(r() * (b.length + 1)), 0, String.fromCharCode(97 + Math.floor(r() * 7)));
      const pairs = lcsPairs(a, b);
      checkPairs(a, b, pairs);
      expect(pairs.length).toBe(dpLcsLength(a, b));
    }
  });

  it('matches brute force on unrelated random strings', () => {
    const r = rng(7);
    for (let n = 0; n < 1000; n++) {
      const a = Array.from({ length: Math.floor(r() * 20) }, () => String.fromCharCode(97 + Math.floor(r() * 3)));
      const b = Array.from({ length: Math.floor(r() * 20) }, () => String.fromCharCode(97 + Math.floor(r() * 3)));
      const pairs = lcsPairs(a, b);
      checkPairs(a, b, pairs);
      expect(pairs.length).toBe(dpLcsLength(a, b));
    }
  });

  it('aligns 10k words with 3k deletions quickly', () => {
    const r = rng(1);
    const a = Array.from({ length: 10_000 }, () => `w${Math.floor(r() * 800)}`);
    const b = a.filter(() => r() > 0.3);
    const t0 = performance.now();
    const pairs = lcsPairs(a, b);
    const ms = performance.now() - t0;
    expect(pairs.length).toBe(b.length);
    expect(ms).toBeLessThan(5000);
  });
});
