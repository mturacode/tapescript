/**
 * Longest common subsequence via Myers' O(ND) diff with the linear-space
 * "middle snake" refinement. Edits to a transcript are mostly deletions,
 * so D stays small relative to N and an hour of speech (~10k words) aligns
 * without the O(N*M) memory of a dynamic programming table.
 *
 * Returns matched index pairs [i, j] (a[i] === b[j]) in increasing order.
 */
export function lcsPairs<T>(a: readonly T[], b: readonly T[]): [number, number][] {
  const out: [number, number][] = [];
  rec(a, 0, a.length, b, 0, b.length, out);
  return out;
}

function rec<T>(a: readonly T[], aLo: number, aHi: number, b: readonly T[], bLo: number, bHi: number, out: [number, number][]): void {
  while (aLo < aHi && bLo < bHi && a[aLo] === b[bLo]) {
    out.push([aLo, bLo]);
    aLo++;
    bLo++;
  }
  const suffix: [number, number][] = [];
  while (aLo < aHi && bLo < bHi && a[aHi - 1] === b[bHi - 1]) {
    aHi--;
    bHi--;
    suffix.push([aHi, bHi]);
  }
  if (aLo < aHi && bLo < bHi) {
    const [x, y, u, v] = middleSnake(a, aLo, aHi, b, bLo, bHi);
    rec(a, aLo, x, b, bLo, y, out);
    for (let k = 0; k < u - x; k++) out.push([x + k, y + k]);
    rec(a, u, aHi, b, v, bHi, out);
  }
  for (let k = suffix.length - 1; k >= 0; k--) out.push(suffix[k]!);
}

/** Returns the middle snake [x, y, u, v] in absolute coordinates. */
function middleSnake<T>(a: readonly T[], aLo: number, aHi: number, b: readonly T[], bLo: number, bHi: number): [number, number, number, number] {
  const N = aHi - aLo;
  const M = bHi - bLo;
  const delta = N - M;
  const odd = (delta & 1) !== 0;
  const max = Math.ceil((N + M) / 2);
  const off = max + 1;
  const vf = new Int32Array(2 * max + 3);
  const vb = new Int32Array(2 * max + 3);

  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && vf[off + k - 1]! < vf[off + k + 1]!) ? vf[off + k + 1]! : vf[off + k - 1]! + 1;
      let y = x - k;
      const x0 = x;
      const y0 = y;
      while (x < N && y < M && a[aLo + x] === b[bLo + y]) {
        x++;
        y++;
      }
      vf[off + k] = x;
      const kr = delta - k;
      if (odd && kr >= -(d - 1) && kr <= d - 1 && vf[off + k]! + vb[off + kr]! >= N) {
        return [aLo + x0, bLo + y0, aLo + x, bLo + y];
      }
    }
    for (let kr = -d; kr <= d; kr += 2) {
      let x = kr === -d || (kr !== d && vb[off + kr - 1]! < vb[off + kr + 1]!) ? vb[off + kr + 1]! : vb[off + kr - 1]! + 1;
      let y = x - kr;
      const x0 = x;
      const y0 = y;
      while (x < N && y < M && a[aHi - 1 - x] === b[bHi - 1 - y]) {
        x++;
        y++;
      }
      vb[off + kr] = x;
      const k = delta - kr;
      if (!odd && k >= -d && k <= d && vf[off + k]! + vb[off + kr]! >= N) {
        return [aLo + N - x, bLo + M - y, aLo + N - x0, bLo + M - y0];
      }
    }
  }
  /* c8 ignore next */
  throw new Error('middleSnake: no overlap found (unreachable)');
}
