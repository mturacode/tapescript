# tapescript

Edit spoken video and podcasts by editing a plain text file.

```bash
tapescript transcribe talk.mp4      # writes talk.tape and talk.tape.json
$EDITOR talk.tape                   # delete words or whole lines
tapescript render talk.mp4 --fillers --loudness -16 --captions srt
                                    # writes talk.edited.mp4 and talk.edited.srt
```

`talk.tape` is the transcript, one sentence per line. Delete a word and its audio and video are cut. Delete a line and the sentence is gone. Because the edit is a text file, it works in any editor, it diffs in git, and a coding agent can do it with the same file tools it uses on source code. `tapescript plan` prints the resulting cut list as JSON so a script or agent can check the edit before rendering.

Everything runs on your machine. Transcription is [whisper.cpp](https://github.com/ggml-org/whisper.cpp), cutting is ffmpeg. tapescript makes no network requests and calls no LLM.

## Install

Requirements: Node 22 or newer, ffmpeg (with ffprobe), whisper.cpp's `whisper-cli`, and one ggml model.

```bash
# macOS
brew install ffmpeg whisper-cpp
# Debian/Ubuntu: apt install ffmpeg, then build whisper.cpp from source

mkdir -p ~/.cache/tapescript/models
curl -L -o ~/.cache/tapescript/models/ggml-base.en.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin

npm install -g @mturac/tapescript   # installs the `tapescript` command
tapescript doctor
```

From source: `git clone https://github.com/mturacode/tapescript && cd tapescript && pnpm install && pnpm build && node dist/cli.js doctor`.

`tapescript doctor` lists what it found and how to install what is missing. It never downloads anything. Binaries are taken from `PATH` unless `TAPESCRIPT_FFMPEG`, `TAPESCRIPT_FFPROBE` or `TAPESCRIPT_WHISPER` point elsewhere. The model comes from `--model`, then `TAPESCRIPT_WHISPER_MODEL`, then the first `ggml-*.bin` in `~/.cache/tapescript/models` (preferring `ggml-base.en.bin`). The npm package is scoped (`@mturac/tapescript`) because npm refuses the bare name `tapescript` as too similar to `typescript`.

## Commands

| Command | What it does |
| --- | --- |
| `transcribe <media>` | Extracts 16 kHz mono audio, finds silences, runs whisper-cli with word timestamps, writes `<name>.tape` and `<name>.tape.json`. Refuses to overwrite a `.tape` you have already edited unless `--force`. |
| `plan <media> [--json]` | Shows what `render` would cut: keep ranges, cuts with reasons, warnings. |
| `render <media>` | Cuts the media. `--loudness -16` runs two-pass EBU R128 loudness normalization. `--captions srt\|vtt` writes captions timed to the edited output. |
| `edit <media>` | Opens a review page on `127.0.0.1` (random port). |
| `doctor` | Reports ffmpeg, ffprobe, whisper-cli, model and the video encoder it would use. |

Options shared by `plan`, `render` and `edit`:

- `--fillers` also cuts filler words. The default list is `@en` (um, uh, erm, er, ah, hmm, mm, mhm and spelling variants). `--filler-words "@en,@en-phrases,@tr,like"` sets the list; `@en-phrases` is "you know" and "i mean", `@tr` is Turkish (ııı, eee, şey). Phrases are opt-in because they are real words in other sentences.
- `--max-gap 400` shortens every pause longer than 400 ms down to 400 ms.
- `--pad 60` keeps up to 60 ms of audio around kept words at each cut (the default).
- `--no-snap` turns off moving cut edges into detected silence.
- `--keep-replaced` treats retyped words as transcript corrections (see below).

Video output is H.264 + AAC in mp4 (or the source's mov, mkv, m4v container). On macOS with `h264_videotoolbox` available it is used at the source video bitrate (8 Mb/s if unknown); otherwise `libx264 -preset veryfast -crf 18`. Audio-only sources keep their format when it is mp3, wav, flac or m4a, and become m4a otherwise. `-o` picks any other path. Every cut gets a short audio fade on both sides so it does not click.

## The edit page

`tapescript edit talk.mp4` prints a URL. The page shows every word; click a word to seek, Shift-click to select a range, Delete or Backspace to cut or restore, Ctrl/Cmd+Z to undo, Space to play. Playback skips the cut ranges, so you hear the edit before rendering. The `--fillers` checkbox and `--max-gap` field preview those options. Save writes `talk.tape`; then run `render` as usual.

The server only listens on 127.0.0.1, every request needs a random token that is in the printed URL, and requests with a foreign `Host` header are rejected. The page loads nothing from the network.

## File format

`talk.tape` is UTF-8 text:

```
# tapescript transcript. Delete words or lines to cut them from the media.
# source: talk.mp4
# Lines starting with # are ignored: comment a line out to cut it.
# Then run: tapescript render <media>

So um, this is a test of the editor.
You know, it should, uh, cut the filler words.
Then we wait a moment.
And this is the last sentence.
```

Lines starting with `#` are comments, so `#` in front of a sentence cuts it while keeping it readable. Line breaks carry no meaning: joining or splitting lines changes nothing.

`talk.tape.json` is the sidecar that makes the text file editable without timestamps in it. It holds the source file's SHA-256, size and duration, the whisper words with millisecond times, the original `.tape` text, and the detected silences. tapescript only ever reads it after transcription; do not edit it.

When you render, the edited `.tape` is compared with the original word list using a word-level diff that ignores case and punctuation. Words missing from your file are cut. Text you add is never silently ignored:

- Text inserted where nothing was deleted is reported as a warning and ignored, because tapescript cannot create speech.
- Text that replaces deleted words is reported. By default the original words are cut. With `--keep-replaced` the audio is kept and the new text is used in the captions, which is how you fix a misheard word.

If the media file no longer matches the hash in the sidecar, `plan` and `render` stop (override with `--force`).

`plan --json` output from the run below:

```json
{
  "source": "talk.mp4",
  "durationMs": 9961,
  "outputMs": 8381,
  "keep": [{ "start": 0, "end": 190 }, { "start": 961, "end": 3733 }, { "start": 4542, "end": 9961 }],
  "cuts": [
    { "start": 190, "end": 961, "reason": "filler", "text": "um," },
    { "start": 3733, "end": 4542, "reason": "filler", "text": "uh," }
  ],
  "warnings": [],
  "stats": { "words": 29, "kept": 27, "deleted": 0, "fillers": 2 }
}
```

## Measured

One run of `e2e/real.sh` on an Apple M2 Pro (macOS, ffmpeg 8.1, whisper-cli from Homebrew, model `ggml-base.en.bin`). The input is a 9.96 s clip made with macOS `say` containing three fillers, muxed onto a 640x360 color video.

- Transcription: 29 words in 778 ms wall time. whisper dropped one of the three fillers ("this is uh a test" came back as "this is a test"), so only two could be cut.
- `render --fillers --loudness -16 --captions srt`: 903 ms wall time including both loudness passes, encoder `h264_videotoolbox`. Duration 9.96 s to 8.40 s.
- Loudness (ffmpeg ebur128): input -20.9 LUFS integrated, output -16.2 LUFS.
- Transcribing the rendered file again: 27 words, both fillers gone, no other word lost.

This is one short synthetic clip, not a benchmark. Run `pnpm e2e` to reproduce it on your machine.

## Compared with

[rescript](https://github.com/wassgha/rescript) and [CutScript](https://github.com/DataAnts-AI/CutScript) are transcript editors with a full UI: rescript runs in the browser or as a desktop app (Next.js, Electron, ffmpeg.wasm), CutScript is an Electron + React app with a Python/FastAPI backend using WhisperX. If you want to edit in a polished interface, use one of those. [auto-editor](https://github.com/WyattBlue/auto-editor) is a CLI that cuts by audio loudness or motion rather than by words, and exports timelines to other editors; it is the better tool for removing dead air without a transcript.

tapescript is narrower. The edit is a text file plus a CLI, so it fits git, shell scripts and coding agents, and the review page is about 200 lines of HTML and script served from the CLI itself. It has no timeline, no multi-track editing and no speaker labels.

## Limitations

- Fillers can only be cut when whisper transcribes them, and whisper models often leave them out. In the run above base.en dropped one of three.
- Cut edges come from whisper's word times, moved into nearby silence when there is any. When a filler is spoken with no pause ("So um"), the edge depends on whisper's boundary and can clip a few milliseconds of the neighbouring word.
- Only deletions. Words cannot be moved or reordered, and inserted text is ignored with a warning.
- If the same word or phrase is repeated and you delete one copy, the diff decides which copy you meant. It prefers the alignment with the fewest changes, which is usually but not always the one you deleted. Check with `plan`.
- Cuts are hard video cuts with short audio fades, not crossfades.
- Saving from the edit page rewrites `.tape` from the kept words: your own comments and inserted text in that file are not preserved.
- Captions keep each word's punctuation, so removing "uh," after "should," leaves "should, cut". Whisper sometimes gives the last words of a clip very short times, which makes the last cue short.
- Developed and tested on macOS. The CI workflow runs typecheck and tests (including real ffmpeg renders, without whisper) on Ubuntu with Node 22 and 24. Not tested on Windows.

## Development

```bash
pnpm typecheck
pnpm test     # unit tests, plus render tests against the real ffmpeg; the whisper e2e test skips itself without whisper-cli and a model
pnpm e2e      # the measured run above (macOS)
```

MIT license.
