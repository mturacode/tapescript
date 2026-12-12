import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { formatWarning } from './align.js';
import { groupCues, retimeWords, toSrt, toVtt } from './captions.js';
import {
  buildFilterGraph,
  buildMeasureArgs,
  buildRenderArgs,
  chooseVideoEncoder,
  defaultOutputPath,
  extractWavArgs,
  keepSeconds,
  parseLoudnormJson,
  parseProbe,
  parseSilences,
  probeArgs,
  silenceDetectArgs,
  type ProbeInfo,
} from './ffmpeg.js';
import { resolveModel, runOk, type Tools } from './proc.js';
import { computeEdit, loadSidecar, sha256File, tapePaths, verifySource, type EditOptions, type EditResult } from './project.js';
import { formatTape } from './tape.js';
import type { Range, Sidecar } from './types.js';
import { buildWhisperArgs, defaultLanguage, parseWhisperFullJson } from './whisper.js';

/** Silence detection settings stored in the sidecar and used to snap cut edges. */
export const SILENCE_NOISE_DB = -40;
export const SILENCE_MIN_MS = 60;

export type Log = (line: string) => void;

function need(tool: string | null, name: string): string {
  if (!tool) throw new Error(`${name} not found. Run "tapescript doctor" for install hints.`);
  return tool;
}

export async function probe(tools: Tools, media: string): Promise<ProbeInfo> {
  const r = await runOk(need(tools.ffprobe, 'ffprobe'), probeArgs(media));
  return parseProbe(r.stdout);
}

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'tapescript-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface TranscribeOptions {
  model?: string;
  language?: string;
  threads?: number;
  prompt?: string;
  tape?: string;
  /** Overwrite a .tape that has been edited since it was written. */
  force?: boolean;
}

export interface TranscribeResult {
  tape: string;
  sidecar: string;
  words: number;
  durationMs: number;
  silences: number;
}

export async function transcribe(tools: Tools, mediaArg: string, o: TranscribeOptions, log: Log): Promise<TranscribeResult> {
  const media = resolve(mediaArg);
  const ffmpeg = need(tools.ffmpeg, 'ffmpeg');
  const whisper = need(tools.whisper, 'whisper-cli (whisper.cpp)');
  const model = resolveModel(o.model);
  if (!model) throw new Error('no whisper model. Pass --model, set TAPESCRIPT_WHISPER_MODEL, or put a ggml-*.bin in ~/.cache/tapescript/models (see "tapescript doctor").');
  if (!existsSync(model)) throw new Error(`whisper model not found: ${model}`);
  const paths = tapePaths(media, o.tape);
  if (!o.force && existsSync(paths.tape) && existsSync(paths.sidecar)) {
    const [current, side] = await Promise.all([readFile(paths.tape, 'utf8'), loadSidecar(paths.sidecar).catch(() => null)]);
    if (side && current !== side.originalText) {
      throw new Error(`${paths.tape} has edits that transcribing again would overwrite. Pass --force to overwrite it.`);
    }
  }

  const info = await probe(tools, media);
  if (!info.hasAudio) throw new Error(`${basename(media)} has no audio stream`);
  const [sha256, st] = await Promise.all([sha256File(media), stat(media)]);
  const language = o.language ?? defaultLanguage(model);

  const { words, silences } = await withTempDir(async (dir) => {
    const wav = join(dir, 'audio.wav');
    log(`extracting audio from ${basename(media)}`);
    await runOk(ffmpeg, extractWavArgs(media, wav));
    const sd = await runOk(ffmpeg, silenceDetectArgs(wav, SILENCE_NOISE_DB, SILENCE_MIN_MS));
    const silences = parseSilences(sd.stderr, info.durationMs);
    log(`transcribing with ${basename(model)} (language ${language})`);
    const outBase = join(dir, 'whisper');
    await runOk(whisper, buildWhisperArgs({
      model,
      wav,
      outBase,
      language,
      threads: o.threads ?? Math.max(1, Math.min(8, cpus().length)),
      ...(o.prompt ? { prompt: o.prompt } : {}),
    }));
    const words = parseWhisperFullJson(await readFile(`${outBase}.json`));
    return { words, silences };
  });

  const originalText = formatTape(words, { sourceName: basename(media) });
  const sidecar: Sidecar = {
    format: 'tapescript-sidecar',
    version: 1,
    source: { file: basename(media), sha256, size: st.size, durationMs: info.durationMs, hasVideo: info.hasVideo, hasAudio: info.hasAudio },
    whisper: { model: basename(model), language },
    words,
    originalText,
    silences: { noiseDb: SILENCE_NOISE_DB, minMs: SILENCE_MIN_MS, ranges: silences },
    createdAt: new Date().toISOString(),
  };
  await writeFile(paths.sidecar, JSON.stringify(sidecar, null, 1) + '\n');
  await writeFile(paths.tape, originalText);
  return { tape: paths.tape, sidecar: paths.sidecar, words: words.length, durationMs: info.durationMs, silences: silences.length };
}

export interface LoadedEdit {
  media: string;
  sidecar: Sidecar;
  tapeText: string;
  edit: EditResult;
}

export async function loadEdit(mediaArg: string, o: EditOptions & { tape?: string; force?: boolean }): Promise<LoadedEdit> {
  const media = resolve(mediaArg);
  const paths = tapePaths(media, o.tape);
  const sidecar = await loadSidecar(paths.sidecar);
  let tapeText: string;
  try {
    tapeText = await readFile(paths.tape, 'utf8');
  } catch {
    throw new Error(`no transcript at ${paths.tape}`);
  }
  if (!o.force) await verifySource(media, sidecar);
  return { media, sidecar, tapeText, edit: computeEdit(sidecar, tapeText, o) };
}

export interface RenderOptions {
  output?: string;
  /** Target integrated loudness in LUFS (two-pass loudnorm), or undefined to leave levels alone. */
  loudness?: number;
  truePeak?: number;
  captions?: 'srt' | 'vtt';
  fadeMs?: number;
}

export interface RenderResult {
  output: string;
  captions: string | null;
  sourceMs: number;
  outputMs: number;
  cuts: number;
  encoder: string | null;
  measured: { input_i: string; input_tp: string } | null;
}

export async function render(tools: Tools, loaded: LoadedEdit, o: RenderOptions, log: Log): Promise<RenderResult> {
  const ffmpeg = need(tools.ffmpeg, 'ffmpeg');
  const { media, edit, sidecar } = loaded;
  for (const w of edit.warnings) log(formatWarning(w));
  const info = await probe(tools, media);
  const output = resolve(o.output ?? defaultOutputPath(media, info.hasVideo));
  if (output === media) throw new Error('refusing to overwrite the source media; pick another -o');
  const outIsAudio = ['.m4a', '.mp3', '.wav', '.flac', '.aac', '.ogg', '.opus'].includes(extname(output).toLowerCase());
  const hasVideo = info.hasVideo && !outIsAudio;

  let encoder: ReturnType<typeof chooseVideoEncoder> = null;
  if (hasVideo) {
    const enc = await runOk(ffmpeg, ['-hide_banner', '-encoders']);
    encoder = chooseVideoEncoder(enc.stdout);
  }
  const fps = hasVideo ? info.fps : null;
  const base = { keep: edit.plan.keep, hasVideo, hasAudio: info.hasAudio, fps, fadeMs: o.fadeMs ?? 10 };
  const target = o.loudness !== undefined ? { I: o.loudness, TP: o.truePeak ?? -1.5, LRA: 11 } : null;
  if (target && !info.hasAudio) throw new Error('--loudness needs an audio stream');

  let measured: RenderResult['measured'] = null;
  await withTempDir(async (dir) => {
    const graphFile = join(dir, 'graph.txt');
    let g = buildFilterGraph(base);
    if (target) {
      log(`measuring loudness (pass 1 of 2)`);
      // Same audio cuts (fps still drives the trim points), but no video branch to leave dangling.
      const m1 = buildFilterGraph({ ...base, hasVideo: false, loudnorm: { target } });
      await writeFile(graphFile, m1.graph);
      const m = await runOk(ffmpeg, buildMeasureArgs(media, graphFile, m1.audio!));
      const values = parseLoudnormJson(m.stderr);
      measured = { input_i: values.input_i, input_tp: values.input_tp };
      g = buildFilterGraph({ ...base, loudnorm: { target, measured: values } });
    }
    await writeFile(graphFile, g.graph);
    log(`rendering ${basename(output)}${encoder ? ` with ${encoder}` : ''}`);
    await runOk(ffmpeg, buildRenderArgs({ input: media, output, graphFile, video: g.video, audio: g.audio, encoder, videoBitrate: info.videoBitrate }));
  });

  // Captions follow the ranges ffmpeg actually cut (frame-snapped for video), not the raw plan.
  const cutRanges: Range[] = keepSeconds(edit.plan.keep, fps).map((r) => ({ start: Math.round(r.start * 1000), end: Math.round(r.end * 1000) }));
  let captions: string | null = null;
  if (o.captions) {
    const cues = groupCues(retimeWords(sidecar.words, edit.kept, cutRanges, edit.captionText));
    captions = output.slice(0, output.length - extname(output).length) + '.' + o.captions;
    await writeFile(captions, o.captions === 'srt' ? toSrt(cues) : toVtt(cues));
  }
  const outputMs = cutRanges.reduce((s, r) => s + r.end - r.start, 0);
  return { output, captions, sourceMs: sidecar.source.durationMs, outputMs, cuts: edit.plan.cuts.length, encoder, measured };
}
