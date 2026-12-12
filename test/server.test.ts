import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseRange, startEditServer, type RunningServer } from '../src/server.js';
import { formatTape } from '../src/tape.js';
import type { Sidecar, Word } from '../src/types.js';

describe('parseRange', () => {
  it('handles the forms browsers send', () => {
    expect(parseRange(undefined, 100)).toBeNull();
    expect(parseRange('bytes=0-', 100)).toEqual({ start: 0, end: 99 });
    expect(parseRange('bytes=10-19', 100)).toEqual({ start: 10, end: 19 });
    expect(parseRange('bytes=90-500', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=100-', 100)).toBe('invalid');
    expect(parseRange('bytes=5-2', 100)).toBe('invalid');
    expect(parseRange('bytes=0-1,5-6', 100)).toBeNull();
  });
});

const words: Word[] = [
  { text: 'So', start: 0, end: 200 },
  { text: 'um,', start: 300, end: 500 },
  { text: 'hello', start: 600, end: 900 },
  { text: 'world.', start: 1000, end: 1400 },
];

function call(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: init.method ?? 'GET', headers: init.headers ?? {} }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(init.body);
  });
}

describe('edit server', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tapescript-server-'));
  const media = join(dir, 'talk.mp4');
  const tapePath = join(dir, 'talk.tape');
  const mediaBytes = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
  writeFileSync(media, mediaBytes);
  const original = formatTape(words, { sourceName: 'talk.mp4' });
  const sidecar: Sidecar = {
    format: 'tapescript-sidecar',
    version: 1,
    source: { file: 'talk.mp4', sha256: 'x', size: 1000, durationMs: 1500, hasVideo: true, hasAudio: true },
    whisper: { model: 'm', language: 'en' },
    words,
    originalText: original,
    silences: null,
    createdAt: '',
  };
  let s: RunningServer;
  let base: string;
  const auth = () => ({ 'x-tapescript-token': s.token, 'content-type': 'application/json' });

  beforeAll(async () => {
    // The tape on disk already has "hello" deleted.
    writeFileSync(tapePath, original.replace('hello ', ''));
    s = await startEditServer({
      media,
      tapePath,
      sidecar,
      tapeText: readFileSync(tapePath, 'utf8'),
      edit: { fillers: '@en', padMs: 0, keepReplaced: false, snap: true },
      token: 'secret',
    });
    base = s.url.replace(/\/\?t=.*$/, '');
  });
  afterAll(() => s.close());

  it('binds to 127.0.0.1 and puts the token in the URL', () => {
    expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?t=secret$/);
  });

  it('serves the page only with the token', async () => {
    expect((await call(`${base}/`)).status).toBe(403);
    const ok = await call(s.url);
    expect(ok.status).toBe(200);
    const html = ok.body.toString();
    expect(html).toContain('<video id="video"');
    expect(html).not.toMatch(/src="https?:|href="https?:/);
    // The inline script must at least parse (it is a template string inside TypeScript, so escapes matter).
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
    expect(() => new Function(script)).not.toThrow();
    expect(script).toContain('/[.?!\\u2026]');
  });

  it('rejects other Host headers', async () => {
    const r = await call(s.url, { headers: { host: 'evil.example:80' } });
    expect(r.status).toBe(403);
  });

  it('reports the current state from the tape on disk', async () => {
    const r = await call(`${base}/api/state`, { headers: auth() });
    const j = JSON.parse(r.body.toString());
    expect(j.deleted).toEqual([false, false, true, false]);
    expect(j.fillers).toEqual([false, true, false, false]);
    expect(j.words).toHaveLength(4);
  });

  it('streams media with byte ranges', async () => {
    const full = await call(`${base}/media?t=secret`);
    expect(full.status).toBe(200);
    expect(full.body.equals(mediaBytes)).toBe(true);
    const part = await call(`${base}/media?t=secret`, { headers: { range: 'bytes=10-19' } });
    expect(part.status).toBe(206);
    expect(part.headers['content-range']).toBe('bytes 10-19/1000');
    expect(part.body.equals(mediaBytes.subarray(10, 20))).toBe(true);
    const bad = await call(`${base}/media?t=secret`, { headers: { range: 'bytes=5000-' } });
    expect(bad.status).toBe(416);
  });

  it('plans with the same rules as the CLI', async () => {
    const r = await call(`${base}/api/plan`, { method: 'POST', headers: auth(), body: JSON.stringify({ deleted: [false, false, true, false], fillers: true }) });
    const j = JSON.parse(r.body.toString());
    // "um," (filler) and "hello" (deleted) are adjacent, so they become one cut labelled by the stronger reason.
    expect(j.cuts).toEqual([{ start: 200, end: 1000, reason: 'deleted', text: 'um, hello' }]);
    expect(j.keep).toEqual([{ start: 0, end: 200 }, { start: 1000, end: 1500 }]);
  });

  it('validates request bodies', async () => {
    const r = await call(`${base}/api/plan`, { method: 'POST', headers: auth(), body: JSON.stringify({ deleted: [true] }) });
    expect(r.status).toBe(400);
    expect(JSON.parse(r.body.toString()).error).toMatch(/array of 4 booleans/);
    const t = await call(`${base}/api/save`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(t.status).toBe(403);
  });

  it('saves the tape from the kept words', async () => {
    const r = await call(`${base}/api/save`, { method: 'POST', headers: auth(), body: JSON.stringify({ deleted: [false, true, false, false] }) });
    expect(JSON.parse(r.body.toString())).toEqual({ ok: true, deletedWords: 1 });
    const text = readFileSync(tapePath, 'utf8');
    expect(text).toContain('\nSo hello world.\n');
    const st = JSON.parse((await call(`${base}/api/state`, { headers: auth() })).body.toString());
    expect(st.deleted).toEqual([false, true, false, false]);
  });
});
