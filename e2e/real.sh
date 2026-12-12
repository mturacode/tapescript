#!/usr/bin/env bash
# Real end-to-end run: macOS `say` -> mp4 -> transcribe -> render --fillers --loudness -16
# --captions srt -> transcribe the output again -> measure. Needs macOS (say), ffmpeg,
# whisper-cli and a ggml model. Not run in CI. Set KEEP=1 to keep the temp dir.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
for bin in say ffmpeg ffprobe; do
  command -v "$bin" >/dev/null || { echo "e2e: $bin not found, skipping" >&2; exit 0; }
done

(cd "$root" && pnpm -s build)
ts() { node "$root/dist/cli.js" "$@"; }
if ! ts doctor >/dev/null; then
  ts doctor >&2 || true
  echo "e2e: tools missing, skipping" >&2
  exit 0
fi

work="$(mktemp -d "${TMPDIR:-/tmp}/tapescript-e2e.XXXXXX")"
[[ "${KEEP:-0}" == 1 ]] || trap 'rm -rf "$work"' EXIT
cd "$work"

now() { node -e 'process.stdout.write(String(Date.now()))'; }
dur() { ffprobe -v error -show_entries format=duration -of csv=p=0 "$1"; }
loud() { ffmpeg -hide_banner -nostdin -i "$1" -vn -af ebur128=peak=true -f null - 2>&1 | awk '/Summary:/{s=1} s&&/I:/{i=$2} s&&/Peak:/{p=$2} END{print i" LUFS, true peak "p" dBFS"}'; }
body() { grep -v '^#' "$1" | sed '/^$/d'; }

text="So um, this is uh a test of the editor. You know, it should, uh, cut the filler words. Then we wait a moment. [[slnc 1500]] And this is the last sentence."
say -o speech.aiff "$text"
ffmpeg -hide_banner -loglevel error -f lavfi -i color=c=0x335577:s=640x360:r=30 -i speech.aiff -shortest \
  -c:v libx264 -pix_fmt yuv420p -c:a aac -b:a 128k talk.mp4

t0=$(now); ts transcribe talk.mp4 2>/dev/null >/dev/null; t1=$(now)
words_in=$(node -e 'console.log(require("./talk.tape.json").words.length)')
echo "== transcript of talk.mp4"
body talk.tape
echo "== plan --fillers"
ts plan talk.mp4 --fillers
t2=$(now); ts render talk.mp4 --fillers --loudness -16 --captions srt >/dev/null; t3=$(now)
echo "== captions"
cat talk.edited.srt

mkdir re && cp talk.edited.mp4 re/talk.mp4
ts transcribe re/talk.mp4 2>/dev/null >/dev/null
words_out=$(node -e 'console.log(require("./re/talk.tape.json").words.length)')
echo "== transcript of talk.edited.mp4"
body re/talk.tape

echo "== numbers ($(uname -m), $(sysctl -n machdep.cpu.brand_string 2>/dev/null || uname -s))"
echo "duration   before $(dur talk.mp4)s  after $(dur talk.edited.mp4)s"
echo "words      before ${words_in}  after ${words_out}"
echo "loudness   before $(loud talk.mp4)"
echo "loudness   after  $(loud talk.edited.mp4)"
echo "time       transcribe $((t1 - t0)) ms  render (2-pass loudnorm) $((t3 - t2)) ms"
if grep -qiE '\b(um|uh)\b' re/talk.tape; then echo "FAIL: filler still transcribed in output" >&2; exit 1; fi
echo "ok"
