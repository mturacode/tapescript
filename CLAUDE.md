# CLAUDE.md

tapescript: transcribe media to a `.tape` text file, let a person or agent delete words, render the cut with ffmpeg. TypeScript CLI, Node >= 22, pnpm.

## Commands

```bash
pnpm install
pnpm typecheck        # tsc --noEmit, strict, NodeNext
pnpm test             # vitest; render tests need ffmpeg on PATH, whisper e2e skips itself without whisper-cli + model + say
pnpm build            # dist/
pnpm e2e              # e2e/real.sh: real say -> transcribe -> render -> re-transcribe run (macOS, local only)
node dist/cli.js doctor
```

## Layout

- `src/whisper.ts` parses whisper-cli `-ojf` JSON into words. `src/tape.ts` formats and parses `.tape`.
- `src/diff.ts` + `src/align.ts` map an edited `.tape` back onto the original words (Myers diff on normalized tokens).
- `src/fillers.ts`, `src/edl.ts` (cut ranges, pause trimming, silence snapping, merge), `src/captions.ts` (SRT/VTT retimed).
- `src/ffmpeg.ts` builds every ffmpeg argument list and filter graph as pure functions; `src/pipeline.ts` runs them.
- `src/server.ts` + `src/page.ts` are `tapescript edit` (127.0.0.1, random port, token, no external assets).
- `src/args.ts` parses argv, `src/cli.ts` dispatches, `src/doctor.ts` reports tools.

## Constraints

- Zero runtime npm dependencies. Do not add one without a written reason and the owner's approval.
- No network calls at runtime and no LLM calls. If an LLM call is ever added it must go through turac-llm-router-pro (`TURAC_LLM_ROUTER_URL`, default http://localhost:8000, `TURAC_LLM_ROUTER_KEY`, POST /v1/chat/completions). There is none today.
- ffmpeg and whisper-cli are external binaries found on PATH or via `TAPESCRIPT_FFMPEG`, `TAPESCRIPT_FFPROBE`, `TAPESCRIPT_WHISPER`; the model via `--model` or `TAPESCRIPT_WHISPER_MODEL` or `~/.cache/tapescript/models`. Never download anything automatically.
- Filter graphs go through `-filter_complex_script` (a file), never a single argument: Linux caps one argument at 128 KiB.
- Every new `src/` file ships with a test. New behavior gets a test first when it is logic, not wiring.
- Do not commit media over 1 MB; tests generate media in a temp dir.
- Docs: no emoji, no em-dashes. Numbers in the README must come from a run, with the machine named.
- Commits: author mturacode, small and logical, ending with one `Decision: ...` trailer line. No Co-Authored-By or session lines.
