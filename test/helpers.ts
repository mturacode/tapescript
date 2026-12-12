import { run, runOk, type Tools } from '../src/proc.js';

/** Integrated loudness (LUFS) and true peak (dBTP) via ffmpeg's ebur128 filter. */
export async function measureLoudness(ffmpeg: string, file: string): Promise<{ lufs: number; truePeak: number }> {
  const r = await run(ffmpeg, ['-hide_banner', '-nostdin', '-i', file, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-']);
  const summary = r.stderr.slice(r.stderr.lastIndexOf('Summary:'));
  const i = /I:\s+(-?[\d.]+) LUFS/.exec(summary);
  const p = /Peak:\s+(-?[\d.]+|-inf) dBFS/.exec(summary);
  if (!i) throw new Error(`no ebur128 summary for ${file}`);
  return { lufs: Number(i[1]), truePeak: p ? Number(p[1]) : NaN };
}

export async function durationOf(tools: Tools, file: string): Promise<number> {
  const r = await runOk(tools.ffprobe!, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Math.round(Number(r.stdout.trim()) * 1000);
}

export async function streamTypes(tools: Tools, file: string): Promise<string[]> {
  const r = await runOk(tools.ffprobe!, ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', file]);
  return r.stdout.trim().split('\n').filter(Boolean);
}
