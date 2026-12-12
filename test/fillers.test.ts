import { describe, expect, it } from 'vitest';
import { detectFillers, parseFillerSpec } from '../src/fillers.js';

const ws = (s: string) => s.split(' ').map((text) => ({ text }));

describe('parseFillerSpec', () => {
  it('expands the default English preset', () => {
    const p = parseFillerSpec();
    expect(p).toContainEqual(['um']);
    expect(p).toContainEqual(['uh']);
    expect(p).not.toContainEqual(['you', 'know']);
  });

  it('mixes presets and custom phrases, longest first, without duplicates', () => {
    const p = parseFillerSpec('like, @en-phrases, um, um ,You Know');
    expect(p[0]!.length).toBe(2);
    expect(p.filter((x) => x.join(' ') === 'you know')).toHaveLength(1);
    expect(p).toContainEqual(['like']);
  });

  it('supports the Turkish preset', () => {
    expect(parseFillerSpec('@tr')).toContainEqual(['ııı']);
    expect(parseFillerSpec('@tr')).toContainEqual(['şey']);
  });

  it('rejects unknown presets', () => {
    expect(() => parseFillerSpec('@xx')).toThrow(/unknown filler preset "@xx"/);
  });
});

describe('detectFillers', () => {
  it('flags single-word fillers regardless of case and punctuation', () => {
    expect(detectFillers(ws('So Um, this is, uh, fine'), parseFillerSpec())).toEqual([false, true, false, false, true, false]);
  });

  it('flags multi-word phrases only when consecutive', () => {
    const p = parseFillerSpec('you know');
    expect(detectFillers(ws('You know, it works. Do you really know'), p)).toEqual([true, true, false, false, false, false, false, false]);
  });

  it('matches Turkish fillers', () => {
    expect(detectFillers(ws('ııı bence şey güzel'), parseFillerSpec('@tr'))).toEqual([true, false, true, false]);
  });
});
