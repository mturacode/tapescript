import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { formatTape } from '../src/tape.js';
import type { Sidecar, Word } from '../src/types.js';

/** Runs the built CLI end to end (build first, so this also proves the package compiles). */
const root = resolve(import.meta.dirname, '..');
const cli = join(root, 'dist', 'cli.js');
const tapescript = (args: string[], cwd = root) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });

describe('tapescript CLI', () => {
  beforeAll(() => {
    execFileSync(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json'], { cwd: root });
  }, 60_000);

  it('prints usage and version', () => {
    const h = tapescript(['--help']);
    expect(h.status).toBe(0);
    expect(h.stdout).toContain('tapescript render <media>');
    const v = tapescript(['--version']);
    expect(v.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('fails with a message on bad usage', () => {
    const r = tapescript(['render']);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe('tapescript: render takes exactly one media file\n');
  });

  it('prints a plan as JSON with --json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tapescript-cli-'));
    writeFileSync(join(dir, 'a.wav'), 'not really audio');
    const words: Word[] = [
      { text: 'Hello', start: 100, end: 400 },
      { text: 'um', start: 500, end: 700 },
      { text: 'there.', start: 800, end: 1200 },
    ];
    const sidecar: Sidecar = {
      format: 'tapescript-sidecar',
      version: 1,
      source: { file: 'a.wav', sha256: 'f'.repeat(64), size: 16, durationMs: 1500, hasVideo: false, hasAudio: true },
      whisper: { model: 'm', language: 'en' },
      words,
      originalText: formatTape(words),
      silences: null,
      createdAt: '',
    };
    writeFileSync(join(dir, 'a.tape.json'), JSON.stringify(sidecar));
    writeFileSync(join(dir, 'a.tape'), formatTape(words) + 'an added line\n');

    const mismatch = tapescript(['plan', 'a.wav'], dir);
    expect(mismatch.status).toBe(1);
    expect(mismatch.stderr).toContain('does not match the transcribed source');

    const r = tapescript(['plan', 'a.wav', '--json', '--fillers', '--pad', '0', '--force'], dir);
    expect(r.status).toBe(0);
    const plan = JSON.parse(r.stdout);
    expect(plan).toMatchObject({
      source: 'a.wav',
      durationMs: 1500,
      outputMs: 1100,
      keep: [{ start: 0, end: 400 }, { start: 800, end: 1500 }],
      cuts: [{ start: 400, end: 800, reason: 'filler', text: 'um' }],
      stats: { words: 3, kept: 2, deleted: 0, fillers: 1 },
    });
    expect(plan.warnings).toEqual([expect.objectContaining({ kind: 'inserted', text: 'an added line' })]);
  });
});
