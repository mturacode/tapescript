import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, extname } from 'node:path';
import { buildPlan, type RemoveReason } from './edl.js';
import { detectFillers, parseFillerSpec } from './fillers.js';
import { PAGE_HTML } from './page.js';
import { computeEdit, type EditOptions } from './project.js';
import { formatTape } from './tape.js';
import type { Sidecar } from './types.js';

export interface EditServerOptions {
  media: string;
  tapePath: string;
  sidecar: Sidecar;
  tapeText: string;
  edit: Omit<EditOptions, 'fillers'> & { fillers: string };
  /** Fixed token for tests; random otherwise. */
  token?: string;
  port?: number;
  log?: (line: string) => void;
}

export interface RunningServer {
  url: string;
  token: string;
  server: Server;
  close(): Promise<void>;
}

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
};

/** Parse a single "bytes=a-b" range. Returns null for absent/unsupported, 'invalid' for unsatisfiable. */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | 'invalid' {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  let start: number;
  let end: number;
  if (m[1] === '' && m[2] === '') return 'invalid';
  if (m[1] === '') {
    const n = Number(m[2]);
    if (n === 0) return 'invalid';
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return 'invalid';
  return { start, end };
}

function send(res: ServerResponse, status: number, body: string | object, type = 'application/json; charset=utf-8'): void {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(text);
}

async function readJson(req: IncomingMessage, limit = 4 * 1024 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new Error('request body too large');
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function boolArray(v: unknown, n: number): boolean[] {
  if (!Array.isArray(v) || v.length !== n || !v.every((x) => typeof x === 'boolean')) {
    throw new Error(`expected "deleted" to be an array of ${n} booleans`);
  }
  return v as boolean[];
}

export function startEditServer(o: EditServerOptions): Promise<RunningServer> {
  const token = o.token ?? randomBytes(16).toString('hex');
  const s = o.sidecar;
  const words = s.words;
  const fillerFlags = detectFillers(words, parseFillerSpec(o.edit.fillers));
  let tapeText = o.tapeText;
  let port = 0;

  const state = () => {
    const e = computeEdit(s, tapeText, { ...o.edit, fillers: null });
    return {
      file: basename(o.media),
      tape: basename(o.tapePath),
      durationMs: s.source.durationMs,
      hasVideo: s.source.hasVideo,
      words,
      deleted: e.kept.map((k) => !k),
      fillers: fillerFlags,
      warnings: e.warnings,
    };
  };

  const plan = (deleted: boolean[], useFillers: boolean, maxGapMs: number | undefined) => {
    const removed = words.map((_, i): RemoveReason | null => (deleted[i] ? 'deleted' : useFillers && fillerFlags[i] ? 'filler' : null));
    return buildPlan(words, removed, {
      durationMs: s.source.durationMs,
      padMs: o.edit.padMs,
      ...(maxGapMs !== undefined ? { maxGapMs } : {}),
      ...(o.edit.snap && s.silences ? { silences: s.silences.ranges } : {}),
    });
  };

  const server = createServer((req, res) => {
    void (async () => {
      // Only answer requests addressed to us by IP or localhost (blocks DNS rebinding) and carrying the token.
      const host = req.headers.host ?? '';
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, { error: 'bad host' });
      const url = new URL(req.url ?? '/', `http://${host}`);
      const given = url.searchParams.get('t') ?? req.headers['x-tapescript-token'];
      if (given !== token) return send(res, 403, { error: 'missing or wrong token' });

      if (req.method === 'GET' && url.pathname === '/') {
        return send(res, 200, PAGE_HTML, 'text/html; charset=utf-8');
      }
      if (req.method === 'GET' && url.pathname === '/media') {
        const st = await stat(o.media);
        const type = MIME[extname(o.media).toLowerCase()] ?? 'application/octet-stream';
        const r = parseRange(req.headers.range, st.size);
        if (r === 'invalid') {
          res.writeHead(416, { 'content-range': `bytes */${st.size}` });
          return res.end();
        }
        const headers: Record<string, string | number> = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
        if (r) {
          res.writeHead(206, { ...headers, 'content-range': `bytes ${r.start}-${r.end}/${st.size}`, 'content-length': r.end - r.start + 1 });
          createReadStream(o.media, { start: r.start, end: r.end }).pipe(res);
        } else {
          res.writeHead(200, { ...headers, 'content-length': st.size });
          createReadStream(o.media).pipe(res);
        }
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/state') return send(res, 200, state());
      if (req.method === 'POST' && url.pathname === '/api/plan') {
        const body = (await readJson(req)) as { deleted?: unknown; fillers?: unknown; maxGapMs?: unknown };
        const deleted = boolArray(body.deleted, words.length);
        const maxGap = typeof body.maxGapMs === 'number' && body.maxGapMs > 0 ? body.maxGapMs : undefined;
        return send(res, 200, plan(deleted, body.fillers === true, maxGap));
      }
      if (req.method === 'POST' && url.pathname === '/api/save') {
        const body = (await readJson(req)) as { deleted?: unknown };
        const deleted = boolArray(body.deleted, words.length);
        tapeText = formatTape(words, { sourceName: s.source.file, keep: deleted.map((d) => !d) });
        await writeFile(o.tapePath, tapeText);
        o.log?.(`saved ${o.tapePath} (${deleted.filter(Boolean).length} words deleted)`);
        return send(res, 200, { ok: true, deletedWords: deleted.filter(Boolean).length });
      }
      return send(res, 404, { error: 'not found' });
    })().catch((err: unknown) => {
      if (!res.headersSent) send(res, 400, { error: err instanceof Error ? err.message : String(err) });
      else res.destroy();
    });
  });

  return new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(o.port ?? 0, '127.0.0.1', () => {
      port = (server.address() as AddressInfo).port;
      resolvePromise({
        url: `http://127.0.0.1:${port}/?t=${token}`,
        token,
        server,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}
