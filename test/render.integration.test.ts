import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadEdit, render, transcribe } from '../src/pipeline.js';
import { resolveTools, runOk } from '../src/proc.js';
import { sha256File } from '../src/project.js';
import { formatTape } from '../src/tape.js';
import type { Sidecar, Word } from '../src/types.js';
import { durationOf, measureLoudness, streamTypes } from './helpers.js';

/**
 * Renders synthetic media with the real ffmpeg (no whisper needed): four 500 ms tone bursts stand in
 * for four words, a hand-written sidecar gives their times. Runs in CI with apt's ffmpeg.
 */
const tools = resolveTools();
const haveFfmpeg = !!(tools.ffmpeg && tools.ffprobe);

// Bursts at 0.5, 1.5, 2.5, 3.5 s; 5 s total.
const words: Word[] = ['one', 'two', 'three', 'four.'].map((text, i) => ({ text, start: 500 + i * 1000, end: 1000 + i * 1000 }));
const tone = "aevalsrc='0.1*sin(2*PI*440*t)*between(mod(t,1),0.5,1)':s=48000:d=5";

describe.skipIf(!haveFfmpeg)('render with real ffmpeg', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tapescript-render-'));
  const quiet: string[] = [];
  const log = (l: string) => quiet.push(l);

  async function project(media: string, hasVideo: boolean, tape: string): Promise<void> {
    const sidecar: Sidecar = {
      format: 'tapescript-sidecar',
      version: 1,
      source: { file: media.split('/').pop()!, sha256: await sha256File(media), size: 0, durationMs: 5000, hasVideo, hasAudio: true },
      whisper: { model: 'none', language: 'en' },
      words,
      originalText: formatTape(words),
      silences: { noiseDb: -40, minMs: 60, ranges: [0, 1, 2, 3].map((i) => ({ start: i * 1000, end: 500 + i * 1000 })).concat([{ start: 4000, end: 5000 }]) },
      createdAt: '',
    };
    const base = media.replace(/\.[^.]+$/, '');
    writeFileSync(`${base}.tape.json`, JSON.stringify(sidecar));
    writeFileSync(`${base}.tape`, tape);
  }

  beforeAll(async () => {
    await runOk(tools.ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=160x90:r=25:d=5', '-f', 'lavfi', '-i', tone,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(dir, 'clip.mp4')]).catch(async () => {
      // Builds without libx264 still have the native mpeg4 encoder.
      await runOk(tools.ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=160x90:r=25:d=5', '-f', 'lavfi', '-i', tone,
        '-c:v', 'mpeg4', '-c:a', 'aac', '-shortest', join(dir, 'clip.mp4')]);
    });
    await runOk(tools.ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', tone, join(dir, 'voice.wav')]);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('cuts a deleted word out of a video, normalizes loudness and writes captions', async () => {
    const media = join(dir, 'clip.mp4');
    await project(media, true, 'one three four.\n');
    const loaded = await loadEdit(media, { fillers: null, padMs: 50, keepReplaced: false, snap: true });
    // "two" (1500-2000) is cut out to the silences around it: 1000+50 .. 2500-50.
    expect(loaded.edit.plan.cuts).toEqual([{ start: 1050, end: 2450, reason: 'deleted', text: 'two' }]);

    const r = await render(tools, loaded, { loudness: -16, captions: 'srt' }, log);
    expect(r.output).toBe(join(dir, 'clip.edited.mp4'));
    expect(await streamTypes(tools, r.output)).toEqual(['video', 'audio']);
    const dur = await durationOf(tools, r.output);
    expect(Math.abs(dur - 3600)).toBeLessThan(80);

    const before = await measureLoudness(tools.ffmpeg!, media);
    const after = await measureLoudness(tools.ffmpeg!, r.output);
    expect(before.lufs).toBeLessThan(-20);
    expect(Math.abs(after.lufs - -16)).toBeLessThan(1);

    const srt = readFileSync(r.captions!, 'utf8');
    // "four." ended at 4000 in the source and ends at 2600 after the 1400 ms cut.
    expect(srt).toBe('1\n00:00:00,500 --> 00:00:02,600\none three four.\n');
  }, 60_000);

  it('renders audio-only input to an audio file', async () => {
    const media = join(dir, 'voice.wav');
    await project(media, false, formatTape(words));
    const loaded = await loadEdit(media, { fillers: null, padMs: 50, keepReplaced: false, snap: true, maxGapMs: 200 });
    const r = await render(tools, loaded, { captions: 'vtt' }, log);
    expect(r.output).toBe(join(dir, 'voice.edited.wav'));
    expect(await streamTypes(tools, r.output)).toEqual(['audio']);
    // Every 500 ms pause is shortened to 200 ms: 4 x 500 speech + 3 x 200 + 100 head + 100 tail.
    expect(Math.abs((await durationOf(tools, r.output)) - 2800)).toBeLessThan(30);
    expect(readFileSync(r.captions!, 'utf8')).toMatch(/^WEBVTT\n\n00:00:00\.100 --> /);
  }, 60_000);

  it('refuses media that does not match the sidecar', async () => {
    const media = join(dir, 'clip.mp4');
    await project(media, true, formatTape(words));
    const side = JSON.parse(readFileSync(join(dir, 'clip.tape.json'), 'utf8')) as Sidecar;
    side.source.sha256 = '0'.repeat(64);
    writeFileSync(join(dir, 'clip.tape.json'), JSON.stringify(side));
    await expect(loadEdit(media, { fillers: null, padMs: 50, keepReplaced: false, snap: true })).rejects.toThrow(/does not match/);
  });

  it('transcribe explains a missing whisper binary before doing work', async () => {
    await expect(transcribe({ ...tools, whisper: null }, join(dir, 'voice.wav'), {}, log)).rejects.toThrow(/whisper-cli \(whisper.cpp\) not found/);
  });
});
