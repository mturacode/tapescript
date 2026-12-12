#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { basename, relative } from 'node:path';
import { formatWarning } from './align.js';
import { parseCommand, USAGE } from './args.js';
import { doctor } from './doctor.js';
import { loadEdit, render, transcribe } from './pipeline.js';
import { resolveTools } from './proc.js';
import { tapePaths } from './project.js';
import { startEditServer } from './server.js';
import { DEFAULT_FILLER_SPEC } from './fillers.js';

const log = (line: string) => process.stderr.write(line + '\n');
const sec = (ms: number) => `${(ms / 1000).toFixed(2)}s`;
const rel = (p: string) => {
  const r = relative(process.cwd(), p);
  return r.startsWith('..') ? p : r;
};

async function main(argv: string[]): Promise<number> {
  const c = parseCommand(argv);
  const tools = resolveTools();
  switch (c.cmd) {
    case 'help':
      process.stdout.write(USAGE);
      return 0;
    case 'version': {
      const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
      process.stdout.write(pkg.version + '\n');
      return 0;
    }
    case 'doctor': {
      const r = await doctor(tools);
      process.stdout.write(r.text);
      return r.ok ? 0 : 1;
    }
    case 'transcribe': {
      const r = await transcribe(tools, c.media, c, log);
      log(`${r.words} words, ${sec(r.durationMs)}, ${r.silences} silences`);
      process.stdout.write(`${rel(r.tape)}\n`);
      return 0;
    }
    case 'plan': {
      const l = await loadEdit(c.media, { ...c.edit, ...(c.tape ? { tape: c.tape } : {}), force: c.force });
      const { plan, warnings, stats } = l.edit;
      if (c.json) {
        process.stdout.write(
          JSON.stringify({ source: l.sidecar.source.file, durationMs: plan.durationMs, outputMs: plan.outputMs, keep: plan.keep, cuts: plan.cuts, warnings, stats }, null, 2) + '\n',
        );
        return 0;
      }
      for (const w of warnings) log(formatWarning(w));
      const out: string[] = [`${l.sidecar.source.file}: ${sec(plan.durationMs)} -> ${sec(plan.outputMs)}, ${plan.cuts.length} cut${plan.cuts.length === 1 ? '' : 's'}`];
      for (const cut of plan.cuts) out.push(`  cut ${sec(cut.start).padStart(9)} - ${sec(cut.end).padStart(9)}  ${cut.reason.padEnd(7)} ${cut.text}`);
      out.push(`words: ${stats.words} total, ${stats.deleted} deleted, ${stats.fillers} fillers, ${stats.kept} kept`);
      process.stdout.write(out.join('\n') + '\n');
      return 0;
    }
    case 'render': {
      const l = await loadEdit(c.media, { ...c.edit, ...(c.tape ? { tape: c.tape } : {}), force: c.force });
      const r = await render(
        tools,
        l,
        {
          ...(c.output ? { output: c.output } : {}),
          ...(c.loudness !== undefined ? { loudness: c.loudness } : {}),
          ...(c.truePeak !== undefined ? { truePeak: c.truePeak } : {}),
          ...(c.captions ? { captions: c.captions } : {}),
        },
        log,
      );
      log(`${sec(r.sourceMs)} -> ${sec(r.outputMs)}, ${r.cuts} cut${r.cuts === 1 ? '' : 's'}${r.measured ? `, loudness before normalization ${r.measured.input_i} LUFS` : ''}`);
      process.stdout.write(`${rel(r.output)}\n${r.captions ? rel(r.captions) + '\n' : ''}`);
      return 0;
    }
    case 'edit': {
      const l = await loadEdit(c.media, { ...c.edit, ...(c.tape ? { tape: c.tape } : {}), force: c.force });
      const s = await startEditServer({
        media: l.media,
        tapePath: tapePaths(l.media, c.tape).tape,
        sidecar: l.sidecar,
        tapeText: l.tapeText,
        edit: { ...c.edit, fillers: c.edit.fillers ?? DEFAULT_FILLER_SPEC },
        log,
      });
      log(`editing ${basename(l.media)}; open this URL (Ctrl+C to stop):`);
      process.stdout.write(s.url + '\n');
      await new Promise<void>((resolve) => {
        process.once('SIGINT', () => resolve());
        process.once('SIGTERM', () => resolve());
      });
      await s.close();
      return 0;
    }
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    log(`tapescript: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  },
);
