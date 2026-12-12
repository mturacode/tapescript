import { parseArgs } from 'node:util';
import { DEFAULT_FILLER_SPEC } from './fillers.js';
import { DEFAULT_PAD_MS, type EditOptions } from './project.js';

export const USAGE = `tapescript: edit audio and video by editing a text file

Usage:
  tapescript transcribe <media> [--model PATH] [--language CODE] [--threads N] [--prompt TEXT] [--force]
  tapescript plan <media> [edit options] [--json]
  tapescript render <media> [edit options] [-o OUT] [--loudness LUFS] [--captions srt|vtt]
  tapescript edit <media> [edit options]
  tapescript doctor

Edit options (plan, render, edit):
  --fillers                 also cut filler words (default list: @en = um, uh, erm, ...)
  --filler-words SPEC       filler list, comma separated; presets @en, @en-phrases, @tr
                            (example: "@en,@en-phrases,like"); implies --fillers
  --max-gap MS              shorten pauses longer than MS down to MS
  --pad MS                  keep up to MS of audio around kept words at a cut (default ${DEFAULT_PAD_MS})
  --keep-replaced           when a word was retyped, keep its audio and caption the new text
  --no-snap                 do not move cut edges into detected silences
  --tape PATH               use this .tape instead of <media minus extension>.tape
  --force                   cut even if the media hash differs from the transcribed file

Render options:
  -o, --output PATH         output file (default <name>.edited.<ext>)
  --loudness LUFS           two-pass loudness normalization to LUFS (for example -16)
  --true-peak DBTP          true-peak ceiling for --loudness (default -1.5)
  --captions srt|vtt        write captions re-timed to the edited output next to it

Environment:
  TAPESCRIPT_FFMPEG, TAPESCRIPT_FFPROBE, TAPESCRIPT_WHISPER, TAPESCRIPT_WHISPER_MODEL
`;

const STRING_OPTS = new Set(['--model', '--language', '--threads', '--prompt', '--filler-words', '--max-gap', '--pad', '--tape', '-o', '--output', '--loudness', '--true-peak', '--captions']);

/** util.parseArgs rejects "--loudness -16"; turn a negative number after a value option into "--loudness=-16". */
export function joinNegativeValues(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = argv[i + 1];
    if (STRING_OPTS.has(a) && next !== undefined && /^-\d/.test(next)) {
      out.push(a.startsWith('--') ? `${a}=${next}` : `${a}${next}`);
      i++;
    } else out.push(a);
  }
  return out;
}

function num(name: string, v: string | undefined, { min, int = false }: { min?: number; int?: boolean } = {}): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || (int && !Number.isInteger(n)) || (min !== undefined && n < min)) {
    throw new Error(`--${name} expects ${int ? 'an integer' : 'a number'}${min !== undefined ? ` >= ${min}` : ''}, got "${v}"`);
  }
  return n;
}

export type Command =
  | { cmd: 'help' }
  | { cmd: 'version' }
  | { cmd: 'doctor' }
  | { cmd: 'transcribe'; media: string; model?: string; language?: string; threads?: number; prompt?: string; tape?: string; force: boolean }
  | { cmd: 'plan' | 'render' | 'edit'; media: string; edit: EditOptions; tape?: string; force: boolean; json: boolean; output?: string; loudness?: number; truePeak?: number; captions?: 'srt' | 'vtt' };

export function parseCommand(argv: readonly string[]): Command {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') return { cmd: 'help' };
  if (cmd === '--version' || cmd === '-v' || cmd === 'version') return { cmd: 'version' };
  const { values: v, positionals } = parseArgs({
    args: joinNegativeValues(rest),
    allowPositionals: true,
    strict: true,
    options: {
      model: { type: 'string' },
      language: { type: 'string' },
      threads: { type: 'string' },
      prompt: { type: 'string' },
      tape: { type: 'string' },
      force: { type: 'boolean', default: false },
      fillers: { type: 'boolean', default: false },
      'filler-words': { type: 'string' },
      'max-gap': { type: 'string' },
      pad: { type: 'string' },
      'keep-replaced': { type: 'boolean', default: false },
      'no-snap': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      output: { type: 'string', short: 'o' },
      loudness: { type: 'string' },
      'true-peak': { type: 'string' },
      captions: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (v.help) return { cmd: 'help' };
  if (cmd === 'doctor') return { cmd: 'doctor' };
  if (cmd !== 'transcribe' && cmd !== 'plan' && cmd !== 'render' && cmd !== 'edit') {
    throw new Error(`unknown command "${cmd}". Run "tapescript help".`);
  }
  if (positionals.length !== 1) throw new Error(`${cmd} takes exactly one media file`);
  const media = positionals[0]!;
  const opt = <T>(key: string, value: T | undefined) => (value === undefined ? {} : { [key]: value });

  if (cmd === 'transcribe') {
    return {
      cmd,
      media,
      force: v.force,
      ...opt('model', v.model),
      ...opt('language', v.language),
      ...opt('threads', num('threads', v.threads, { min: 1, int: true })),
      ...opt('prompt', v.prompt),
      ...opt('tape', v.tape),
    };
  }
  const captions = v.captions;
  if (captions !== undefined && captions !== 'srt' && captions !== 'vtt') throw new Error(`--captions expects srt or vtt, got "${captions}"`);
  const maxGap = num('max-gap', v['max-gap'], { min: 0 });
  const edit: EditOptions = {
    fillers: v['filler-words'] ?? (v.fillers ? DEFAULT_FILLER_SPEC : null),
    padMs: num('pad', v.pad, { min: 0 }) ?? DEFAULT_PAD_MS,
    keepReplaced: v['keep-replaced'],
    snap: !v['no-snap'],
    ...(maxGap !== undefined ? { maxGapMs: maxGap } : {}),
  };
  const loudness = num('loudness', v.loudness);
  if (loudness !== undefined && (loudness < -70 || loudness > -5)) throw new Error('--loudness expects LUFS between -70 and -5 (for example -16)');
  return {
    cmd,
    media,
    edit,
    force: v.force,
    json: v.json,
    ...opt('tape', v.tape),
    ...opt('output', v.output),
    ...opt('loudness', loudness),
    ...opt('truePeak', num('true-peak', v['true-peak'])),
    ...opt('captions', captions),
  };
}
