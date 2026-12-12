import { describe, expect, it } from 'vitest';
import {
  audioCodecArgs,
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
} from '../src/ffmpeg.js';

describe('parseProbe', () => {
  it('reads duration, streams, fps and bitrate', () => {
    const json = JSON.stringify({
      streams: [
        { codec_type: 'video', avg_frame_rate: '30000/1001', bit_rate: '2500000' },
        { codec_type: 'audio' },
      ],
      format: { duration: '12.345000' },
    });
    const p = parseProbe(json);
    expect(p).toMatchObject({ durationMs: 12345, hasVideo: true, hasAudio: true, videoBitrate: 2500000 });
    expect(p.fps).toBeCloseTo(29.97, 2);
  });

  it('does not treat cover art as video', () => {
    const json = JSON.stringify({
      streams: [{ codec_type: 'audio' }, { codec_type: 'video', disposition: { attached_pic: 1 }, avg_frame_rate: '0/0' }],
      format: { duration: '3.0' },
    });
    expect(parseProbe(json)).toMatchObject({ hasVideo: false, hasAudio: true, fps: null });
  });

  it('rejects files without a duration', () => {
    expect(() => parseProbe('{"streams":[],"format":{}}')).toThrow(/no duration/);
  });
});

describe('parseSilences', () => {
  const stderr = `
[silencedetect @ 0x1] silence_start: 0.573
[silencedetect @ 0x1] silence_end: 1.021 | silence_duration: 0.448
[silencedetect @ 0x1] silence_start: -0.002
[silencedetect @ 0x1] silence_end: 0.3 | silence_duration: 0.3
[silencedetect @ 0x1] silence_start: 6.981
`;
  it('pairs start/end and closes a trailing silence at the end of the media', () => {
    expect(parseSilences(stderr, 9960)).toEqual([
      { start: 573, end: 1021 },
      { start: 0, end: 300 },
      { start: 6981, end: 9960 },
    ]);
  });
});

describe('chooseVideoEncoder', () => {
  const list = ` V....D h264_videotoolbox    VideoToolbox H.264 Encoder (codec h264)
 V....D libx264              libx264 H.264 / AVC (codec h264)
 A....D aac                  AAC (Advanced Audio Coding)`;
  it('prefers VideoToolbox on macOS', () => {
    expect(chooseVideoEncoder(list, 'darwin')).toBe('h264_videotoolbox');
  });
  it('uses libx264 elsewhere', () => {
    expect(chooseVideoEncoder(list, 'linux')).toBe('libx264');
  });
  it('returns null without an H.264 encoder', () => {
    expect(chooseVideoEncoder(' A....D aac   AAC', 'linux')).toBeNull();
  });
});

describe('output paths and codecs', () => {
  it('derives the output name from the input', () => {
    expect(defaultOutputPath('/x/talk.mp4', true)).toBe('/x/talk.edited.mp4');
    expect(defaultOutputPath('/x/talk.webm', true)).toBe('/x/talk.edited.mp4');
    expect(defaultOutputPath('/x/talk.mp3', false)).toBe('/x/talk.edited.mp3');
    expect(defaultOutputPath('/x/talk.aiff', false)).toBe('/x/talk.edited.m4a');
    expect(defaultOutputPath('/x/talk.mp4', false)).toBe('/x/talk.edited.m4a');
  });
  it('picks an audio codec from the extension', () => {
    expect(audioCodecArgs('a.mp3')).toEqual(['-c:a', 'libmp3lame', '-q:a', '2']);
    expect(audioCodecArgs('a.wav')).toEqual(['-c:a', 'pcm_s16le']);
    expect(audioCodecArgs('a.m4a')).toEqual(['-c:a', 'aac', '-b:a', '192k']);
  });
});

describe('extractWavArgs', () => {
  it('asks for 16 kHz mono PCM', () => {
    expect(extractWavArgs('in.mp4', 'out.wav').join(' ')).toContain('-vn -ac 1 -ar 16000 -c:a pcm_s16le out.wav');
  });
});

describe('buildFilterGraph', () => {
  const keep = [
    { start: 0, end: 1000 },
    { start: 2500, end: 4000 },
  ];

  it('trims video and audio per keep range and concatenates', () => {
    const g = buildFilterGraph({ keep, hasVideo: true, hasAudio: true, fps: 25, fadeMs: 10 });
    expect(g.graph.split(';\n')).toEqual([
      '[0:v:0]trim=start=0:end=1,setpts=PTS-STARTPTS[v0]',
      '[0:a:0]atrim=start=0:end=1,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.01,afade=t=out:st=0.99:d=0.01[a0]',
      '[0:v:0]trim=start=2.52:end=4,setpts=PTS-STARTPTS[v1]',
      '[0:a:0]atrim=start=2.52:end=4,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.01,afade=t=out:st=1.47:d=0.01[a1]',
      '[v0][a0][v1][a1]concat=n=2:v=1:a=1[vout][aout]',
    ]);
    expect(g.video).toBe('[vout]');
    expect(g.audio).toBe('[aout]');
  });

  it('builds an audio-only graph', () => {
    const g = buildFilterGraph({ keep, hasVideo: false, hasAudio: true, fps: null, fadeMs: 0 });
    expect(g.graph).toContain('[a0][a1]concat=n=2:v=0:a=1[aout]');
    expect(g.graph).not.toContain('afade');
    expect(g.video).toBeNull();
  });

  it('adds a measuring loudnorm pass', () => {
    const g = buildFilterGraph({ keep, hasVideo: false, hasAudio: true, fps: null, fadeMs: 10, loudnorm: { target: { I: -16, TP: -1.5, LRA: 11 } } });
    expect(g.graph).toContain('[aout]loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json[anorm]');
    expect(g.audio).toBe('[anorm]');
  });

  it('feeds measured values into the second loudnorm pass', () => {
    const measured = { input_i: '-27.61', input_tp: '-4.47', input_lra: '18.06', input_thresh: '-39.20', target_offset: '0.58' };
    const g = buildFilterGraph({ keep, hasVideo: false, hasAudio: true, fps: null, fadeMs: 10, loudnorm: { target: { I: -16, TP: -1.5, LRA: 11 }, measured } });
    expect(g.graph).toContain(
      'loudnorm=I=-16:TP=-1.5:LRA=11:measured_I=-27.61:measured_TP=-4.47:measured_LRA=18.06:measured_thresh=-39.20:offset=0.58:linear=true:print_format=summary,aresample=48000[anorm]',
    );
  });

  it('refuses to render nothing', () => {
    expect(() => buildFilterGraph({ keep: [], hasVideo: true, hasAudio: true, fps: 30, fadeMs: 10 })).toThrow(/nothing left/);
  });

  it('clamps fades on very short pieces', () => {
    const g = buildFilterGraph({ keep: [{ start: 0, end: 10 }], hasVideo: false, hasAudio: true, fps: null, fadeMs: 10 });
    expect(g.graph).toContain('afade=t=in:st=0:d=0.005,afade=t=out:st=0.005:d=0.005');
  });
});

describe('keepSeconds', () => {
  it('snaps to frame boundaries and drops pieces that collapse', () => {
    expect(keepSeconds([{ start: 1010, end: 2030 }, { start: 3000, end: 3010 }], 25)).toEqual([{ start: 1, end: 2.04 }]);
    expect(keepSeconds([{ start: 1010, end: 2030 }], null)).toEqual([{ start: 1.01, end: 2.03 }]);
  });
});

describe('buildRenderArgs', () => {
  const base = { input: 'in.mp4', graphFile: 'g.txt', video: '[vout]', audio: '[aout]', videoBitrate: null };
  it('encodes with VideoToolbox at a fixed bitrate', () => {
    const a = buildRenderArgs({ ...base, output: 'out.mp4', encoder: 'h264_videotoolbox' });
    expect(a.join(' ')).toContain('-filter_complex_script g.txt -map [vout] -c:v h264_videotoolbox -b:v 8000000 -pix_fmt yuv420p -map [aout] -c:a aac -b:a 192k -movflags +faststart out.mp4');
  });
  it('encodes with libx264 at CRF 18', () => {
    const a = buildRenderArgs({ ...base, output: 'out.mkv', encoder: 'libx264', videoBitrate: 1_000_000 });
    expect(a.join(' ')).toContain('-c:v libx264 -preset veryfast -crf 18');
    expect(a).not.toContain('-movflags');
  });
  it('writes audio-only outputs', () => {
    const a = buildRenderArgs({ ...base, video: null, output: 'out.mp3', encoder: null });
    expect(a.join(' ')).toContain('-map [aout] -c:a libmp3lame -q:a 2 out.mp3');
    expect(a).not.toContain('-c:v');
  });
  it('fails clearly without an encoder for video', () => {
    expect(() => buildRenderArgs({ ...base, output: 'out.mp4', encoder: null })).toThrow(/no H.264 encoder/);
  });
  it('measures to the null muxer', () => {
    expect(buildMeasureArgs('in.mp4', 'g.txt', '[anorm]').slice(-6)).toEqual(['g.txt', '-map', '[anorm]', '-f', 'null', '-']);
  });
});

describe('parseLoudnormJson', () => {
  it('reads the JSON block at the end of stderr', () => {
    const stderr = `size=N/A time=00:00:09.96\n[Parsed_loudnorm_5 @ 0x6000]\n{\n\t"input_i" : "-27.61",\n\t"input_tp" : "-4.47",\n\t"input_lra" : "18.06",\n\t"input_thresh" : "-39.20",\n\t"output_i" : "-16.0",\n\t"target_offset" : "0.58"\n}\n`;
    expect(parseLoudnormJson(stderr)).toMatchObject({ input_i: '-27.61', target_offset: '0.58' });
  });
  it('fails without a measurement', () => {
    expect(() => parseLoudnormJson('nothing here')).toThrow(/did not print/);
  });
});
