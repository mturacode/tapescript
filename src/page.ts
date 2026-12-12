/** The single page served by `tapescript edit`. Self-contained: no external scripts, styles or fonts. */
export const PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>tapescript</title>
<style>
  :root { color-scheme: light dark; --bg: #fbfaf7; --fg: #1d1d1b; --muted: #77746c; --line: #e3e0d8; --accent: #2f6fde; --cut: #c2410c; --sel: #fde68a; --now: #bfdbfe; }
  @media (prefers-color-scheme: dark) { :root { --bg: #161615; --fg: #ecebe6; --muted: #9a978e; --line: #2c2b28; --accent: #7aa7ff; --cut: #fb923c; --sel: #5c4a12; --now: #1e3a5f; } }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  header { position: sticky; top: 0; z-index: 2; background: var(--bg); border-bottom: 1px solid var(--line); padding: 10px 20px; display: flex; gap: 16px; align-items: center; flex-wrap: wrap; }
  header h1 { font-size: 15px; margin: 0; font-weight: 600; }
  header .stats { color: var(--muted); font-variant-numeric: tabular-nums; }
  header label { display: inline-flex; gap: 6px; align-items: center; color: var(--muted); }
  header input[type=number] { width: 72px; }
  button { font: inherit; padding: 4px 12px; border-radius: 6px; border: 1px solid var(--line); background: var(--bg); color: var(--fg); cursor: pointer; }
  button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  button:disabled { opacity: .5; cursor: default; }
  #status { color: var(--muted); }
  main { display: grid; grid-template-columns: minmax(280px, 42%) 1fr; gap: 24px; padding: 20px; align-items: start; }
  @media (max-width: 800px) { main { grid-template-columns: 1fr; } }
  #player { position: sticky; top: 64px; }
  video { width: 100%; background: #000; border-radius: 6px; }
  video.audio { height: 54px; background: transparent; }
  .help { color: var(--muted); font-size: 13px; margin-top: 10px; }
  .help kbd { border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; font: 12px ui-monospace, monospace; }
  #warnings { color: var(--cut); font-size: 13px; white-space: pre-wrap; }
  #text p { margin: 0 0 10px; }
  .w { cursor: pointer; border-radius: 3px; padding: 0 1px; }
  .w:hover { outline: 1px solid var(--line); }
  .w.del { color: var(--cut); text-decoration: line-through; opacity: .65; }
  .w.filler { color: var(--muted); text-decoration: line-through dotted; }
  .w.sel { background: var(--sel); }
  .w.now { background: var(--now); }
</style>
</head>
<body>
<header>
  <h1 id="title">tapescript</h1>
  <span class="stats" id="stats"></span>
  <label><input type="checkbox" id="fillers"> preview --fillers</label>
  <label>--max-gap <input type="number" id="maxgap" min="0" step="50" placeholder="off"> ms</label>
  <button id="save" class="primary" disabled>Save .tape</button>
  <span id="status"></span>
</header>
<main>
  <section id="player">
    <video id="video" controls preload="auto"></video>
    <div class="help">
      Click a word to jump to it, <kbd>Shift</kbd>+click to select a range, <kbd>Delete</kbd> or <kbd>Backspace</kbd> to cut or restore it,
      <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Z</kbd> to undo, <kbd>Space</kbd> to play or pause. Playback skips cut parts.
      Saving rewrites the .tape from the kept words (line comments and inserted text are not kept).
      Filler and gap settings here are only a preview; pass the same flags to <code>tapescript render</code>.
    </div>
    <div id="warnings"></div>
  </section>
  <section id="text"></section>
</main>
<script>
(() => {
  const token = new URLSearchParams(location.search).get('t');
  const api = (path, body) => fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-tapescript-token': token, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error || r.statusText); return j; });

  const $ = (id) => document.getElementById(id);
  const video = $('video');
  let words = [], deleted = [], fillers = [], spans = [], keep = [], history = [];
  let selA = -1, selB = -1, dirty = false, durationMs = 0, current = -1;

  const fmt = (ms) => { const s = Math.round(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const status = (t) => { $('status').textContent = t; };

  function sentenceEnd(t) { return /[.?!\\u2026]["'\\u201d\\u2019)\\]]*$/u.test(t); }

  function build() {
    const root = $('text');
    root.textContent = '';
    let p = document.createElement('p');
    let n = 0;
    words.forEach((w, i) => {
      const s = document.createElement('span');
      s.className = 'w';
      s.textContent = w.text;
      s.dataset.i = String(i);
      spans.push(s);
      p.appendChild(s);
      p.appendChild(document.createTextNode(' '));
      n++;
      if (sentenceEnd(w.text) || n >= 40) { root.appendChild(p); p = document.createElement('p'); n = 0; }
    });
    if (p.childNodes.length) root.appendChild(p);
  }

  function paint() {
    const useF = $('fillers').checked;
    const lo = Math.min(selA, selB), hi = Math.max(selA, selB);
    spans.forEach((s, i) => {
      s.classList.toggle('del', deleted[i]);
      s.classList.toggle('filler', !deleted[i] && useF && fillers[i]);
      s.classList.toggle('sel', selA >= 0 && i >= lo && i <= hi);
    });
  }

  let planTimer = 0;
  function replan() {
    clearTimeout(planTimer);
    planTimer = setTimeout(async () => {
      const gap = Number($('maxgap').value);
      const plan = await api('/api/plan', { deleted, fillers: $('fillers').checked, maxGapMs: gap > 0 ? gap : undefined });
      keep = plan.keep;
      $('stats').textContent = fmt(durationMs) + ' \\u2192 ' + fmt(plan.outputMs) + ' (' + plan.cuts.length + ' cuts)';
    }, 120);
  }

  function changed() { dirty = true; $('save').disabled = false; status('unsaved'); paint(); replan(); }

  function toggleSelection() {
    if (selA < 0) return;
    const lo = Math.min(selA, selB), hi = Math.max(selA, selB);
    history.push(deleted.slice());
    let all = true;
    for (let i = lo; i <= hi; i++) if (!deleted[i]) all = false;
    for (let i = lo; i <= hi; i++) deleted[i] = !all;
    changed();
  }

  $('text').addEventListener('click', (e) => {
    const t = e.target.closest('.w');
    if (!t) return;
    const i = Number(t.dataset.i);
    if (e.shiftKey && selA >= 0) { selB = i; } else { selA = selB = i; video.currentTime = words[i].start / 1000; }
    paint();
  });

  document.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); toggleSelection(); }
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      const prev = history.pop();
      if (prev) { deleted = prev; changed(); }
    } else if (e.key === ' ' && e.target === document.body) { e.preventDefault(); video.paused ? video.play() : video.pause(); }
    else if (e.key === 'Escape') { selA = selB = -1; paint(); }
  });

  $('fillers').addEventListener('change', () => { paint(); replan(); });
  $('maxgap').addEventListener('input', replan);

  $('save').addEventListener('click', async () => {
    try {
      const r = await api('/api/save', { deleted });
      dirty = false; $('save').disabled = true; status('saved (' + r.deletedWords + ' words cut)');
    } catch (err) { status('save failed: ' + err.message); }
  });
  window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

  // Play the edit: whenever the playhead is outside every keep range, jump to the next one.
  function tick() {
    if (!video.paused && keep.length) {
      const t = video.currentTime * 1000;
      const inKeep = keep.some((r) => t >= r.start && t < r.end - 5);
      if (!inKeep) {
        const next = keep.find((r) => r.start > t - 5);
        if (next) video.currentTime = next.start / 1000; else video.pause();
      }
    }
    const t = video.currentTime * 1000;
    let now = -1;
    for (let i = 0; i < words.length; i++) { if (words[i].start <= t && t < words[i].end) { now = i; break; } }
    if (now !== current) {
      if (current >= 0) spans[current].classList.remove('now');
      if (now >= 0) spans[now].classList.add('now');
      current = now;
    }
    requestAnimationFrame(tick);
  }

  api('/api/state').then((s) => {
    words = s.words; deleted = s.deleted; fillers = s.fillers; durationMs = s.durationMs;
    $('title').textContent = s.file;
    document.title = s.file + ' - tapescript';
    if (!s.hasVideo) video.classList.add('audio');
    video.src = '/media?t=' + encodeURIComponent(token);
    $('warnings').textContent = s.warnings.map((w) => 'line ' + w.line + ': ' + w.kind + ' "' + w.text + '"').join('\\n');
    build(); paint(); replan(); requestAnimationFrame(tick);
  }).catch((err) => status('failed to load: ' + err.message));
})();
</script>
</body>
</html>
`;
