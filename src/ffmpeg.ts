import { extname } from 'node:path';
import type { Range } from './types.js';

/** Pure builders and parsers for ffmpeg/ffprobe. Process spawning lives in proc.ts. */

export interface ProbeInfo {
  durationMs: number;
  hasVideo: boolean;
  hasAudio: boolean;
  /** Average frame rate, used to put cuts on frame boundaries. */
  fps: number | null;
  videoBitrate: number | null;
}

export function probeArgs(file: string): string[] {
  return ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file];
}

interface ProbeJson {
  format?: { duration?: string };
  streams?: { codec_type?: string; avg_frame_rate?: string; r_frame_rate?: string; bit_rate?: string; duration?: string; disposition?: { attached_pic?: number } }[];
}

function parseRate(r: string | undefined): number | null {
  if (!r) return null;
  const [n, d] = r.split('/').map(Number);
  if (!n || !Number.isFinite(n)) return null;
  const v = d ? n / d : n;
  return Number.isFinite(v) && v > 0 ? v : null;
}

export function parseProbe(json: string): ProbeInfo {
  const p = JSON.parse(json) as ProbeJson;
  const streams = p.streams ?? [];
  // Cover art in audio files shows up as a video stream with attached_pic=1; it is not video.
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = streams.find((s) => s.codec_type === 'audio');
  const dur = Number(p.format?.duration ?? video?.duration ?? audio?.duration ?? NaN);
  if (!Number.isFinite(dur) || dur <= 0) throw new Error('ffprobe reported no duration; is this a media file?');
  return {
    durationMs: Math.round(dur * 1000),
    hasVideo: !!video,
    hasAudio: !!audio,
    fps: video ? (parseRate(video.avg_frame_rate) ?? parseRate(video.r_frame_rate)) : null,
    videoBitrate: video?.bit_rate ? Number(video.bit_rate) || null : null,
  };
}

/** 16 kHz mono PCM: the input whisper.cpp expects. */
export function extractWavArgs(input: string, wav: string): string[] {
  return ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav];
}

export function silenceDetectArgs(input: string, noiseDb: number, minMs: number): string[] {
  return ['-hide_banner', '-nostdin', '-i', input, '-vn', '-af', `silencedetect=n=${noiseDb}dB:d=${minMs / 1000}`, '-f', 'null', '-'];
}

/** Parse silencedetect lines from ffmpeg stderr. A trailing open silence runs to the end. */
export function parseSilences(stderr: string, durationMs: number): Range[] {
  const out: Range[] = [];
  let open: number | null = null;
  for (const m of stderr.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    const t = Math.round(Number(m[2]) * 1000);
    if (m[1] === 'start') open = Math.max(0, t);
    else if (open !== null) {
      out.push({ start: open, end: t });
      open = null;
    }
  }
  if (open !== null && durationMs > open) out.push({ start: open, end: durationMs });
  return out;
}

export type VideoEncoder = 'h264_videotoolbox' | 'libx264';

/** Pick an H.264 encoder from `ffmpeg -encoders` output. */
export function chooseVideoEncoder(encodersList: string, platform: NodeJS.Platform = process.platform): VideoEncoder | null {
  const has = (name: string) => new RegExp(`^\\s*V\\S*\\s+${name}\\s`, 'm').test(encodersList);
  if (platform === 'darwin' && has('h264_videotoolbox')) return 'h264_videotoolbox';
  if (has('libx264')) return 'libx264';
  return null;
}

export type AudioOut = 'm4a' | 'mp3' | 'wav' | 'flac';

/** Default output path: talk.mp4 -> talk.edited.mp4; audio keeps mp3/wav/flac, everything else becomes m4a. */
export function defaultOutputPath(input: string, hasVideo: boolean): string {
  const ext = extname(input).toLowerCase();
  const base = input.slice(0, input.length - ext.length);
  if (hasVideo) return `${base}.edited.${['.mov', '.mkv', '.mp4', '.m4v'].includes(ext) ? ext.slice(1) : 'mp4'}`;
  const keep = ['.mp3', '.wav', '.flac', '.m4a'];
  return `${base}.edited.${keep.includes(ext) ? ext.slice(1) : 'm4a'}`;
}

export function audioCodecArgs(outputPath: string): string[] {
  const ext = extname(outputPath).toLowerCase();
  if (ext === '.mp3') return ['-c:a', 'libmp3lame', '-q:a', '2'];
  if (ext === '.wav') return ['-c:a', 'pcm_s16le'];
  if (ext === '.flac') return ['-c:a', 'flac'];
  return ['-c:a', 'aac', '-b:a', '192k'];
}

export interface LoudnormTarget {
  I: number;
  TP: number;
  LRA: number;
}

export interface LoudnormMeasured {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
}

/** Extract the JSON block that `loudnorm=print_format=json` prints at the end of stderr. */
export function parseLoudnormJson(stderr: string): LoudnormMeasured {
  const start = stderr.lastIndexOf('{');
  const end = stderr.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('loudnorm did not print a measurement');
  const j = JSON.parse(stderr.slice(start, end + 1)) as Record<string, string>;
  for (const k of ['input_i', 'input_tp', 'input_lra', 'input_thresh', 'target_offset']) {
    if (j[k] === undefined) throw new Error(`loudnorm measurement is missing ${k}`);
  }
  return j as unknown as LoudnormMeasured;
}

export interface FilterOptions {
  keep: readonly Range[];
  hasVideo: boolean;
  hasAudio: boolean;
  /** Frame rate to put cut points on frame boundaries (keeps audio and video in sync). */
  fps: number | null;
  /** Fade-out/fade-in length at each cut, against clicks. */
  fadeMs: number;
  loudnorm?: { target: LoudnormTarget; measured?: LoudnormMeasured };
}

/** Keep ranges in seconds, snapped to frame boundaries when the media has video. */
export function keepSeconds(keep: readonly Range[], fps: number | null): { start: number; end: number }[] {
  return keep
    .map((r) => {
      if (!fps) return { start: r.start / 1000, end: r.end / 1000 };
      return { start: Math.round((r.start / 1000) * fps) / fps, end: Math.round((r.end / 1000) * fps) / fps };
    })
    .filter((r) => r.end > r.start);
}

const n = (x: number) => String(Number(x.toFixed(6)));

/**
 * trim/atrim per keep range, then concat. Each audio piece gets a short fade in and out so
 * the joins do not click; fades keep durations exact, unlike acrossfade which would shorten
 * the audio at every cut and push it out of sync with the video.
 */
export function buildFilterGraph(o: FilterOptions): { graph: string; video: string | null; audio: string | null } {
  const segs = keepSeconds(o.keep, o.fps);
  if (segs.length === 0) throw new Error('nothing left to render: every part of the media is cut');
  const parts: string[] = [];
  const inputs: string[] = [];
  segs.forEach((s, i) => {
    if (o.hasVideo) {
      parts.push(`[0:v:0]trim=start=${n(s.start)}:end=${n(s.end)},setpts=PTS-STARTPTS[v${i}]`);
      inputs.push(`[v${i}]`);
    }
    if (o.hasAudio) {
      const len = s.end - s.start;
      const f = Math.min(o.fadeMs / 1000, len / 2);
      let chain = `[0:a:0]atrim=start=${n(s.start)}:end=${n(s.end)},asetpts=PTS-STARTPTS`;
      if (f > 0) chain += `,afade=t=in:st=0:d=${n(f)},afade=t=out:st=${n(len - f)}:d=${n(f)}`;
      parts.push(`${chain}[a${i}]`);
      inputs.push(`[a${i}]`);
    }
  });
  const v = o.hasVideo ? 1 : 0;
  const a = o.hasAudio ? 1 : 0;
  const outs = `${o.hasVideo ? '[vout]' : ''}${o.hasAudio ? '[aout]' : ''}`;
  parts.push(`${inputs.join('')}concat=n=${segs.length}:v=${v}:a=${a}${outs}`);
  let audio: string | null = o.hasAudio ? '[aout]' : null;
  if (o.hasAudio && o.loudnorm) {
    const t = o.loudnorm.target;
    const base = `loudnorm=I=${t.I}:TP=${t.TP}:LRA=${t.LRA}`;
    const m = o.loudnorm.measured;
    const ln = m
      ? `${base}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true:print_format=summary,aresample=48000`
      : `${base}:print_format=json`;
    parts.push(`[aout]${ln}[anorm]`);
    audio = '[anorm]';
  }
  return { graph: parts.join(';\n'), video: o.hasVideo ? '[vout]' : null, audio };
}

export interface RenderArgsOptions {
  input: string;
  output: string;
  /** Path of a file holding the filter graph (ffmpeg -filter_complex_script). */
  graphFile: string;
  video: string | null;
  audio: string | null;
  encoder: VideoEncoder | null;
  videoBitrate: number | null;
}

export function buildRenderArgs(o: RenderArgsOptions): string[] {
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-stats', '-y', '-i', o.input, '-filter_complex_script', o.graphFile];
  if (o.video) {
    if (!o.encoder) throw new Error('no H.264 encoder available in this ffmpeg build (need h264_videotoolbox or libx264)');
    args.push('-map', o.video);
    if (o.encoder === 'h264_videotoolbox') {
      // VideoToolbox has no CRF; match the source bitrate (or a generous default).
      args.push('-c:v', 'h264_videotoolbox', '-b:v', String(o.videoBitrate ?? 8_000_000));
    } else {
      args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18');
    }
    args.push('-pix_fmt', 'yuv420p');
  }
  if (o.audio) {
    args.push('-map', o.audio, ...audioCodecArgs(o.output));
  }
  const ext = extname(o.output).toLowerCase();
  if (['.mp4', '.mov', '.m4a', '.m4v'].includes(ext)) args.push('-movflags', '+faststart');
  args.push(o.output);
  return args;
}

/** First loudnorm pass: run the edit, measure the result, write nothing. */
export function buildMeasureArgs(input: string, graphFile: string, audio: string): string[] {
  return ['-hide_banner', '-nostdin', '-y', '-i', input, '-filter_complex_script', graphFile, '-map', audio, '-f', 'null', '-'];
}
