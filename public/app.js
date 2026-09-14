/* Aether — local LaTeX editor front-end. No build step, no framework. */
const $ = (id) => document.getElementById(id);
const api = async (method, path, body) => {
  const r = await fetch(path, body ? { method, headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body) } : { method });
  const j = await r.json();
  if (!r.ok) {
    const err = new Error(j.error || r.statusText);
    Object.assign(err, j);            // carries `conflict`, `text`, `version`
    throw err;
  }
  return j;
};

const icon = (name, cls = 'ico') => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', cls);
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
};

const state = { file: 'main.tex', root: 'main.tex', project: '', pdf: null, dirty: false,
  marks: [], bib: [], files: [], open: [], bad: new Set(), version: null, conflict: null };
const setStatus = (text, kind = '') => {
  $('status').textContent = text;
  $('status').style.color = kind === 'err' ? 'var(--warn)'
    : kind === 'ok' ? 'var(--ok)' : kind === 'busy' ? 'var(--live)' : '';
};

// The annunciator row: fixed cells that change state in place and never move.
const tile = (id, value, cls = '') => {
  $('t' + id).className = `tile ${cls}`;
  $('v' + id).textContent = value;
};

let buildTimer, buildStart;
function buildRunning(on) {
  clearInterval(buildTimer);
  if (!on) return;
  buildStart = performance.now();
  tile('Build', '0.0', 'lit');
  buildTimer = setInterval(() => {
    tile('Build', ((performance.now() - buildStart) / 1000).toFixed(1), 'lit');
  }, 100);
}

const cm = CodeMirror.fromTextArea($('code'), {
  mode: 'stex', lineNumbers: true, lineWrapping: true, autoCloseBrackets: true,
  styleActiveLine: true, indentUnit: 2, tabSize: 2,
});

/* ══ autocomplete ═══════════════════════════════════════════════ */
const ENVS = ['itemize', 'enumerate', 'description', 'equation', 'equation*', 'align', 'align*',
  'gather', 'gather*', 'split', 'cases', 'matrix', 'pmatrix', 'bmatrix', 'vmatrix', 'array',
  'figure', 'table', 'tabular', 'center', 'quote', 'verbatim', 'abstract', 'theorem', 'proof',
  'lemma', 'definition', 'remark', 'algorithm', 'lstlisting', 'minipage', 'subfigure'];

const CMDS = ['begin', 'end', 'section', 'subsection', 'subsubsection', 'paragraph', 'chapter',
  'textbf', 'textit', 'texttt', 'emph', 'underline', 'textsc', 'item', 'label', 'ref', 'eqref',
  'pageref', 'autoref', 'cite', 'citep', 'citet', 'footnote', 'caption', 'includegraphics',
  'usepackage', 'documentclass', 'newcommand', 'renewcommand', 'frac', 'sqrt', 'sum', 'prod',
  'int', 'oint', 'lim', 'infty', 'partial', 'nabla', 'cdot', 'times', 'leq', 'geq', 'neq',
  'approx', 'equiv', 'subset', 'subseteq', 'in', 'notin', 'forall', 'exists', 'mathbb', 'mathcal',
  'mathbf', 'mathrm', 'left', 'right', 'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'theta',
  'lambda', 'mu', 'pi', 'sigma', 'phi', 'omega', 'Gamma', 'Delta', 'Theta', 'Lambda', 'Sigma',
  'Phi', 'Omega', 'quad', 'qquad', 'hspace', 'vspace', 'newpage', 'clearpage', 'tableofcontents',
  'bibliography', 'bibliographystyle', 'maketitle', 'title', 'author', 'date'];

const scan = (re) => {
  const out = new Set(), text = cm.getValue();
  for (const m of text.matchAll(re)) out.add(m[1]);
  return [...out];
};

// Completing \begin{x} should write the matching \end{x} too — that is the whole point.
const envCompletion = (name) => ({
  text: name, displayText: name,
  hint(cm, data, c) {
    const indent = cm.getLine(data.from.line).match(/^\s*/)[0];
    cm.replaceRange(`${c.text}}\n${indent}  \n${indent}\\end{${c.text}}`, data.from, data.to);
    cm.setCursor({ line: data.from.line + 1, ch: indent.length + 2 });
  },
});

function hints(cm) {
  const cur = cm.getCursor(), upto = cm.getLine(cur.line).slice(0, cur.ch);
  const build = (pool, typed, wrap = (x) => x) => {
    const list = pool.filter(x => x.toLowerCase().startsWith(typed.toLowerCase())).slice(0, 40);
    return list.length ? { list: list.map(wrap), from: CodeMirror.Pos(cur.line, cur.ch - typed.length), to: cur } : null;
  };

  let m = upto.match(/\\(?:ref|eqref|pageref|autoref)\{([^}{]*)$/);
  if (m) return build(scan(/\\label\{([^}]+)\}/g), m[1]);

  m = upto.match(/\\cite[a-zA-Z]*\{(?:[^}{]*,)?([^}{,]*)$/);
  if (m) return build(state.bib, m[1]);

  m = upto.match(/\\begin\{([^}{]*)$/);
  if (m) return build(ENVS, m[1], envCompletion);

  m = upto.match(/\\end\{([^}{]*)$/);
  if (m) return build([...new Set([...scan(/\\begin\{([^}]+)\}/g), ...ENVS])], m[1]);

  m = upto.match(/\\([a-zA-Z]*)$/);
  if (m) return build(CMDS, m[1], (x) => '\\' + x);
  return null;
}

cm.on('inputRead', (_, chg) => {
  if (/[\\{a-zA-Z]/.test(chg.text[0])) cm.showHint({ hint: hints, completeSingle: false });
});

// \cite{} keys come from whatever .bib files sit in the workspace.
async function loadBib() {
  const { files } = await api('GET', '/api/files');
  const keys = [];
  for (const f of files.filter(n => n.endsWith('.bib'))) {
    const { text } = await api('GET', `/api/file?name=${encodeURIComponent(f)}`);
    for (const m of text.matchAll(/@\w+\s*\{\s*([^,\s}]+)/g)) keys.push(m[1]);
  }
  state.bib = [...new Set(keys)].sort();
}

/* ══ pdf.js viewer ══════════════════════════════════════════════ */
pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.js';
const view = { doc: null, scale: 1, fitWidth: true, pages: [], tasks: [], gen: 0, observer: null };

// Pages are sized and swapped in one shot, then painted lazily. Building them one at
// a time left the pane blank mid-recompile; painting them all eagerly meant a 200-page
// document rendered 200 canvases on every compile.
async function renderPdf(url, keepScroll = true) {
  const box = $('pdfview');
  // A recompile/zoom/resize can land mid-paint. Cancel the old tasks: pdf.js render
  // promises on a canvas we are about to drop never settle, which used to wedge compile().
  const gen = ++view.gen;
  view.tasks.forEach(t => t.cancel());
  view.tasks = [];
  view.observer?.disconnect();

  const ratio = keepScroll && box.scrollHeight > box.clientHeight
    ? box.scrollTop / box.scrollHeight : 0;
  const prev = view.doc;
  const doc = await pdfjsLib.getDocument({ url }).promise;
  if (gen !== view.gen) { doc.destroy(); return; }
  view.doc = doc;

  if (view.fitWidth) {
    const vp = (await doc.getPage(1)).getViewport({ scale: 1 });
    view.scale = Math.max(0.25, (box.clientWidth - 44) / vp.width);
  }

  // Size every page up front so scroll geometry is correct before anything is painted.
  const first = await doc.getPage(1);
  const base = first.getViewport({ scale: view.scale });
  const frag = document.createDocumentFragment();
  const wraps = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const wrap = document.createElement('div');
    wrap.className = 'page pending'; wrap.dataset.page = i;
    wrap.style.width = `${base.width}px`; wrap.style.height = `${base.height}px`;
    wrap.style.setProperty('--scale-factor', view.scale);
    frag.append(wrap); wraps.push(wrap);
  }

  if (gen !== view.gen) { doc.destroy(); return; }
  box.replaceChildren(frag);
  view.pages = wraps;
  box.scrollTop = ratio * box.scrollHeight;   // land in the same spot after a recompile
  // A recompile replaces the document, so an active search has to be rebuilt against
  // it. Clearing instead would silently wipe results if a re-render landed just after
  // a search — which is exactly what happened.
  if (finder.query) reindex();
  $('zoomLabel').textContent = `${Math.round(view.scale * 100)}%`;
  updatePageLabel();
  // Every recompile loads a new document; without this each one leaks a worker port
  // and enough of them stall rendering outright.
  if (prev && prev !== doc) prev.destroy().catch(() => {});

  const paint = async (wrap) => {
    if (gen !== view.gen || !wrap.classList.contains('pending')) return;
    wrap.classList.remove('pending');
    const page = await doc.getPage(Number(wrap.dataset.page));
    if (gen !== view.gen) return;
    const dpr = window.devicePixelRatio || 1;
    const css = page.getViewport({ scale: view.scale });
    const dev = page.getViewport({ scale: view.scale * dpr });
    wrap.style.width = `${css.width}px`; wrap.style.height = `${css.height}px`;

    const canvas = document.createElement('canvas');
    canvas.width = dev.width; canvas.height = dev.height;
    canvas.style.width = `${css.width}px`; canvas.style.height = `${css.height}px`;
    wrap.append(canvas);

    const task = page.render({ canvasContext: canvas.getContext('2d'), viewport: dev });
    view.tasks.push(task);
    try { await task.promise; } catch (e) { if (e?.name !== 'RenderingCancelledException') throw e; }
    if (gen !== view.gen) return;

    // Invisible, positioned text on top of the canvas: selectable and searchable.
    const layer = document.createElement('div');
    layer.className = 'textLayer';
    wrap.append(layer);
    try {
      await pdfjsLib.renderTextLayer({
        textContentSource: page.streamTextContent(), container: layer, viewport: css,
      }).promise;
    } catch { layer.remove(); }
  };

  view.observer = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) paint(e.target);
  }, { root: box, rootMargin: '600px 0px' });
  wraps.forEach(w => view.observer.observe(w));
}

const updatePageLabel = () => {
  if (!view.doc) return;
  const box = $('pdfview'), mid = box.scrollTop + box.clientHeight / 2;
  const i = view.pages.findIndex(p => p.offsetTop + p.offsetHeight > mid);
  const n = i < 0 ? view.pages.length : i + 1;
  $('pageLabel').textContent = `${n} / ${view.doc.numPages}`;
  tile('Page', `${n}/${view.doc.numPages}`);
};
$('pdfview').addEventListener('scroll', () => {
  updatePageLabel();
  const b = $('pdfview');
  markAxis(b.scrollTop / Math.max(1, b.scrollHeight - b.clientHeight));
}, { passive: true });

const rezoom = (fn) => {
  view.fitWidth = false; view.scale = Math.min(4, Math.max(0.25, fn(view.scale)));
  if (state.pdf) renderPdf(`/out/${state.pdf}?t=${Date.now()}`);
};
$('zoomIn').onclick = () => rezoom(s => s * 1.2);
$('zoomOut').onclick = () => rezoom(s => s / 1.2);
$('zoomFit').onclick = () => { view.fitWidth = true; if (state.pdf) renderPdf(`/out/${state.pdf}?t=${Date.now()}`); };

/* ══ the position axis ══════════════════════════════════════════ */
// Both panes show the same document, so each pane's own scroll fraction reads the
// same position. Whichever the author last moved drives the marker.
let axisHide;
function markAxis(fraction) {
  const axis = $('handle'), h = axis.clientHeight;
  if (!h) return;
  $('axisMark').style.top = `${Math.round(Math.min(1, Math.max(0, fraction)) * (h - 2))}px`;
  axis.classList.add('tracking');
  clearTimeout(axisHide);
  axisHide = setTimeout(() => axis.classList.remove('tracking'), 2400);
}

/* ══ find in the PDF ════════════════════════════════════════════ */
// The index comes from getTextContent, which needs no rendering — so a match on
// page 90 is found without painting the 89 pages before it.
const finder = { query: '', hits: [], at: -1 };

async function buildIndex(query, doc = view.doc) {
  if (!doc || !query) return [];
  const needle = query.toLowerCase();
  const hits = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const text = (await page.getTextContent()).items.map(t => t.str).join('').toLowerCase();
    let from = 0, nth = 0;
    for (;;) {
      const at = text.indexOf(needle, from);
      if (at < 0) break;
      hits.push({ page: i, nth: nth++ });
      from = at + needle.length;
    }
  }
  return hits;
}

// Rebuild the hit list for the current document without moving the viewport.
async function reindex() {
  if (!finder.query) return;
  finder.hits = await buildIndex(finder.query);
  finder.at = finder.hits.length ? Math.min(Math.max(finder.at, 0), finder.hits.length - 1) : -1;
  $('pdfFindCount').textContent = finder.hits.length
    ? `${finder.at + 1}/${finder.hits.length}` : '0';
}

let findTimer;
async function runFind(query) {
  finder.query = query;
  clearMarks();
  if (!query) { $('pdfFindCount').textContent = ''; finder.hits = []; finder.at = -1; return; }
  $('pdfFindCount').textContent = '…';
  finder.hits = await buildIndex(query);
  finder.at = finder.hits.length ? 0 : -1;
  if (!finder.hits.length) { $('pdfFindCount').textContent = '0'; return; }
  await gotoHit(0);
}

const clearMarks = () => {
  for (const m of $('pdfview').querySelectorAll('.textLayer mark')) {
    m.replaceWith(document.createTextNode(m.textContent));
  }
};

async function gotoHit(i) {
  if (!finder.hits.length) return;
  finder.at = (i + finder.hits.length) % finder.hits.length;
  const hit = finder.hits[finder.at];
  $('pdfFindCount').textContent = `${finder.at + 1}/${finder.hits.length}`;

  const wrap = view.pages[hit.page - 1];
  if (!wrap) return;
  wrap.scrollIntoView({ block: 'center', behavior: 'smooth' });
  // The page may still be an unpainted placeholder; the observer paints it on scroll.
  for (let t = 0; t < 40 && !wrap.querySelector('.textLayer'); t++) {
    await new Promise(r => setTimeout(r, 100));
  }
  clearMarks();
  highlight(wrap, finder.query, hit.nth);
}

// Walk the text-layer spans of one page and mark the nth occurrence.
function highlight(wrap, query, nth) {
  const layer = wrap.querySelector('.textLayer');
  if (!layer) return;
  const needle = query.toLowerCase();
  let count = 0;
  for (const span of layer.querySelectorAll('span')) {
    const text = span.textContent;
    let from = 0;
    for (;;) {
      const at = text.toLowerCase().indexOf(needle, from);
      if (at < 0) break;
      if (count === nth) {
        // Split the span so only the matched run is wrapped.
        const before = document.createTextNode(text.slice(0, at));
        const mark = document.createElement('mark');
        mark.className = 'current';
        mark.textContent = text.slice(at, at + query.length);
        const after = document.createTextNode(text.slice(at + query.length));
        span.replaceChildren(before, mark, after);
        return;
      }
      count++;
      from = at + needle.length;
    }
  }
}

$('pdfFind').oninput = (e) => {
  clearTimeout(findTimer);
  const q = e.target.value.trim();
  findTimer = setTimeout(() => runFind(q), 250);
};
$('pdfFind').onkeydown = (e) => {
  if (e.key === 'Enter' || e.key === 'Return') {
    e.preventDefault();
    finder.hits.length ? gotoHit(finder.at + (e.shiftKey ? -1 : 1)) : runFind($('pdfFind').value.trim());
  }
  if (e.key === 'Escape') { $('pdfFind').value = ''; runFind(''); cm.focus(); }
};
$('pdfNext').onclick = () => gotoHit(finder.at + 1);
$('pdfPrev').onclick = () => gotoHit(finder.at - 1);

/* ══ SyncTeX ════════════════════════════════════════════════════ */
// PDF click → source line.
$('pdfview').onclick = async (e) => {
  const wrap = e.target.closest('.page');
  if (!wrap || !state.pdf) return;
  const r = wrap.getBoundingClientRect();
  const x = (e.clientX - r.left) / view.scale, y = (e.clientY - r.top) / view.scale;
  try {
    const { file, line } = await api('POST', '/api/synctex',
      { mode: 'edit', pdf: state.pdf, tex: state.file, page: Number(wrap.dataset.page), x, y });
    if (file && file !== state.file) await openFile(file);
    cm.setCursor({ line: Math.max(0, line - 1), ch: 0 });
    cm.scrollIntoView({ line: line - 1, ch: 0 }, 120);
    cm.focus();
    setStatus(`line ${line}`, 'ok');
  } catch (err) { setStatus(err.message, 'err'); }
};

// Cursor → PDF position.
async function findInPdf() {
  if (!state.pdf) return;
  try {
    const { page, y } = await api('POST', '/api/synctex',
      { mode: 'view', pdf: state.pdf, tex: state.file, line: cm.getCursor().line + 1 });
    const wrap = view.pages[page - 1];
    if (!wrap) return;
    wrap.scrollIntoView({ block: 'nearest' });   // force the lazy renderer to paint it
    await new Promise(r => setTimeout(r, 60));
    const top = wrap.offsetTop + y * view.scale;
    $('pdfview').scrollTo({ top: top - $('pdfview').clientHeight / 3, behavior: 'smooth' });
    const flash = document.createElement('div');
    flash.className = 'flash';
    flash.style.top = `${y * view.scale - 8}px`;
    wrap.append(flash);
    setTimeout(() => flash.remove(), 1600);
  } catch (err) { setStatus(err.message, 'err'); }
}

/* ══ files ══════════════════════════════════════════════════════ */
const collapsed = new Set();

async function loadFiles() {
  const { files } = await api('GET', '/api/files');
  state.files = files;

  // Open files stay as tabs; the tree is the full project.
  $('files').textContent = '';
  for (const name of state.open) {
    const b = document.createElement('button');
    b.className = 'tab' + (name === state.file ? ' on' : '') + (name === state.file && state.dirty ? ' dirty' : '');
    b.textContent = name.split('/').pop();
    b.title = name;
    b.onclick = () => openFile(name);
    $('files').append(b);
  }
  renderTree(files);
}

// Flat "a/b/c.tex" list in, indented collapsible tree out.
function renderTree(files) {
  const box = $('tree');
  box.textContent = '';
  const dirs = new Set();
  for (const f of files) {
    const parts = f.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }
  const hidden = (path) => [...collapsed].some(d => path.startsWith(d + '/'));

  const rows = [...dirs, ...files].sort((a, b) => a.localeCompare(b));
  for (const path of rows) {
    if (hidden(path)) continue;
    const isDir = dirs.has(path);
    const depth = path.split('/').length - 1;
    const b = document.createElement('button');
    b.className = 'node' + (isDir ? ' dir' : '') + (collapsed.has(path) ? ' closed' : '')
      + (path === state.file ? ' on' : '');
    b.style.paddingLeft = `${7 + depth * 12}px`;
    b.append(icon(isDir ? 'caret' : 'file', isDir ? 'ico caret' : 'ico'));
    if (isDir) b.append(icon('folder'));
    b.append(document.createTextNode(path.split('/').pop()));
    if (path === state.root) {
      const dot = icon('root', 'ico rootdot');
      dot.setAttribute('aria-label', 'root document');
      b.append(dot);
    }
    b.title = path;
    b.onclick = () => {
      if (isDir) { collapsed.has(path) ? collapsed.delete(path) : collapsed.add(path); renderTree(state.files); }
      else openFile(path);
    };
    box.append(b);
  }
}

async function openFile(name) {
  if (state.dirty) await save();
  const { text, version } = await api('GET', `/api/file?name=${encodeURIComponent(name)}`);
  state.file = name; state.dirty = false; state.version = version;
  if (!state.open.includes(name)) state.open = [...state.open, name].slice(-8);
  cm.setValue(text); cm.clearHistory(); cm.focus();
  loadFiles(); refreshMeta(); checkSpelling();
}

async function save(force = false) {
  const name = state.file, text = cm.getValue();
  try {
    const r = await api('PUT', '/api/file', { name, text, base: state.version, force });
    state.version = r.version;
    state.dirty = false; loadFiles();
    if (name.endsWith('.bib')) loadBib();   // keep \cite{} completions current
  } catch (e) {
    if (e.conflict) return showConflict(e);   // never overwrite someone else's work
    throw e;
  }
}

// The file moved under us. Offer both sides rather than picking one.
function showConflict(e) {
  state.conflict = e;
  $('conflictFile').textContent = state.file;
  openModal('conflict');
}

$('conflictTheirs').onclick = async () => {
  closeModal('conflict');
  const { text, version } = await api('GET', `/api/file?name=${encodeURIComponent(state.file)}`);
  cm.setValue(text); state.version = version; state.dirty = false;
  setStatus('reloaded from disk', 'ok');
};
$('conflictMine').onclick = async () => {
  closeModal('conflict');
  await api('POST', '/api/snapshot', { label: `before overwriting ${state.file}` }).catch(() => {});
  await save(true);
  setStatus('overwrote disk version', 'ok');
};

/* ── external changes ── */
function watchFiles() {
  const es = new EventSource('/api/watch');
  es.addEventListener('change', (ev) => {
    const { file, version } = JSON.parse(ev.data);
    loadFiles();
    if (file !== state.file) return;
    if (state.dirty) {
      // Local edits pending: warn instead of clobbering either side.
      state.version = state.version;
      setStatus('changed on disk — saving will ask', 'err');
      return;
    }
    api('GET', `/api/file?name=${encodeURIComponent(file)}`).then(({ text, version: v }) => {
      const cur = cm.getCursor();
      cm.setValue(text); cm.setCursor(cur);
      state.version = v; state.dirty = false;
      setStatus('reloaded (changed on disk)', 'ok');
    }).catch(() => {});
  });
  es.onerror = () => { /* EventSource reconnects on its own */ };
}
watchFiles();

/* ══ outline + word count ═══════════════════════════════════════ */
function refreshMeta() {
  const text = cm.getValue();

  const box = $('outline');
  box.textContent = '';
  const depth = ['chapter', 'section', 'subsection', 'subsubsection'];
  text.split('\n').forEach((l, i) => {
    const m = l.match(/^\s*\\(chapter|section|subsection|subsubsection)\*?\{(.+?)\}/);
    if (!m) return;
    const b = document.createElement('button');
    b.className = 'node';
    b.style.paddingLeft = `${8 + depth.indexOf(m[1]) * 13}px`;
    b.textContent = m[2];
    b.title = m[2];
    b.onclick = () => {
      cm.setCursor({ line: i, ch: 0 });
      cm.scrollIntoView({ line: i, ch: 0 }, 200);
      cm.focus();
    };
    box.append(b);
  });
  if (!box.children.length) {
    const note = document.createElement('div');
    note.className = 'empty-note';
    note.textContent = 'No sections in this file.';
    box.append(note);
  }

  // Rough prose count: drop preamble, commands, math and comments.
  const bodyText = (text.split(/\\begin\{document\}/)[1] || text)
    .replace(/%.*$/gm, '').replace(/\$[^$]*\$/g, '').replace(/\\\[[\s\S]*?\\\]/g, '')
    .replace(/\\begin\{(equation|align|gather)\*?\}[\s\S]*?\\end\{\1\*?\}/g, '')
    .replace(/\\[a-zA-Z]+\*?(\[[^\]]*\])?(\{[^}]*\})?/g, ' ');
  const n = (bodyText.match(/\b[\w'’-]+\b/g) || []).length;
  $('words').textContent = `${n.toLocaleString()} words`;
  tile('Words', n.toLocaleString());
}

/* ══ compile ════════════════════════════════════════════════════ */
let compiling = false;
async function compile() {
  if (compiling) return;
  compiling = true; setStatus('Compiling…', 'busy'); buildRunning(true);
  try {
    await save();
    const r = await api('POST', '/api/compile', { engine: $('engine').value });
    state.root = r.root;
    showRoot(r.root);
    showLog(r);
    if (r.pdf) {
      state.pdf = r.pdf;
      $('download').href = `/out/${r.pdf}`;
      $('download').setAttribute('download', r.pdf);
      await renderPdf(`/out/${r.pdf}?t=${Date.now()}`);
    }
    const n = r.errors.length, w = r.warnings.length;
    setStatus(n ? `${n} error${n > 1 ? 's' : ''}` : w ? `${w} warning${w > 1 ? 's' : ''}` : 'Compiled',
      n ? 'err' : 'ok');
    tile('Err', n || (w ? `${w}w` : '0'), n ? 'warn' : w ? 'caution' : 'ok');
    if (!$('history').hidden) loadHistory();
  } catch (e) { setStatus(e.message, 'err'); tile('Err', '—', 'warn'); }
  finally {
    compiling = false;
    buildRunning(false);
    tile('Build', `${((performance.now() - buildStart) / 1000).toFixed(1)}s`);
  }
}

function showLog({ errors, warnings }) {
  state.marks.forEach(m => cm.removeLineClass(m, 'background', 'cm-err-line'));
  state.marks = [];
  const items = [...errors.map(e => ({ ...e, kind: 'error' })),
                 ...warnings.slice(0, 8).map(w => ({ ...w, kind: 'warn' }))];
  const bar = $('logbar');
  bar.hidden = items.length === 0;
  bar.textContent = '';
  for (const it of items) {
    // An error in an \\input-ed file must not highlight that line number here.
    if (it.kind === 'error' && it.line && (!it.file || it.file === state.file)) {
      const ln = Math.min(it.line - 1, cm.lastLine());
      cm.addLineClass(ln, 'background', 'cm-err-line');
      state.marks.push(ln);
    }
    const row = document.createElement('div');
    row.className = 'item' + (it.kind === 'warn' ? ' warn' : '');
    const tag = document.createElement('b');
    tag.textContent = (it.file && it.file !== state.file ? it.file + ':' : '') + (it.line ? 'L' + it.line : it.kind);
    const msg = document.createElement('span'); msg.textContent = it.msg;
    row.append(tag, msg);
    row.onclick = () => goToError(it);
    if (it.kind === 'error' && it.line) {
      const fix = document.createElement('button');
      fix.className = 'fix'; fix.textContent = 'Fix';
      fix.onclick = (e) => { e.stopPropagation(); fixError(it); };
      row.append(fix);
    }
    bar.append(row);
  }
}

// An error can live in an \\input-ed file, so open it before jumping.
async function goToError(it) {
  if (it.file && it.file !== state.file) await openFile(it.file).catch(() => {});
  if (!it.line) return;
  const line = Math.min(it.line - 1, cm.lastLine());
  cm.setCursor({ line, ch: 0 });
  cm.scrollIntoView({ line, ch: 0 }, 160);
  cm.focus();
}

// Hand the TeX error and the lines around it to Claude, then reuse the ⌘K preview
// so nothing reaches the buffer until you have looked at it.
async function fixError(it) {
  await goToError(it);
  const line = Math.min(it.line - 1, cm.lastLine());
  const last = Math.min(cm.lastLine(), line + 2);
  const from = { line: Math.max(0, line - 2), ch: 0 };
  const to = { line: last, ch: cm.getLine(last).length };
  cm.setSelection(from, to);
  openKbar({ from, to });
  $('kprompt').value = `Fix this LaTeX error on line ${it.line}: ${it.msg}`;
  $('kform').requestSubmit();
}

/* ══ assistant ══════════════════════════════════════════════════ */
const render = (text) => {
  const frag = document.createDocumentFragment();
  text.split(/```(?:latex|tex)?\n?/).forEach((part, i) => {
    if (i % 2) {
      const pre = document.createElement('pre'); pre.textContent = part.replace(/\n$/, '');
      const btn = document.createElement('button');
      btn.className = 'btn insert'; btn.textContent = 'Insert at cursor';
      btn.onclick = () => { cm.replaceSelection(pre.textContent); cm.focus(); };
      frag.append(pre, btn);
    } else if (part.trim()) {
      frag.append(document.createTextNode(part.trim() + '\n'));
    }
  });
  return frag;
};

// The assistant panel says what it is for rather than sitting blank.
function chatEmptyState() {
  const box = $('chat');
  if (box.children.length) return;
  const wrap = document.createElement('div');
  wrap.className = 'chat-empty';
  const head = document.createElement('p');
  head.textContent = 'Claude reads the root document and everything it pulls in, plus the last compile log.';
  const list = document.createElement('dl');
  for (const [k, v] of [['Ask here', 'questions about the document, or for LaTeX you can insert'],
                        ['⌘K', 'rewrite the selection, with a diff to approve first'],
                        ['Fix', 'on any compile error, routed through the same diff']]) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    list.append(dt, dd);
  }
  const note = document.createElement('p');
  note.className = 'note';
  note.textContent = 'It has no tools and cannot change files on its own.';
  wrap.append(head, list, note);
  box.append(wrap);
}

function bubble(cls, content) {
  $('chat').querySelector('.chat-empty')?.remove();
  const d = document.createElement('div');
  d.className = `msg ${cls}`;
  if (typeof content === 'string') d.textContent = content; else d.append(content);
  $('chat').append(d); $('chat').scrollTop = 1e9;
  return d;
}

let resetChat = false;   // set by "clear", consumed by the next turn

// What the last message actually cost. The per-file dedupe saves most of it and
// was previously invisible.
function showContext({ chars = 0, sent = [], unchanged = [], files = 0 }) {
  const kb = chars >= 1000 ? `${(chars / 1000).toFixed(1)}k` : `${chars}`;
  const bits = [`${files} file${files === 1 ? '' : 's'}`, `${kb} sent`];
  if (unchanged.length) bits.push(`${unchanged.length} unchanged`);
  const el = $('ctxReadout');
  el.textContent = bits.join(' · ');
  el.title = [sent.length ? `Sent: ${sent.join(', ')}` : 'Nothing resent',
    unchanged.length ? `Unchanged, not resent: ${unchanged.join(', ')}` : ''].filter(Boolean).join('\n');
}

// A project's conversation comes back with it.
async function restoreChat() {
  try {
    const { turns = [] } = await api('GET', '/api/chat');
    $('chat').textContent = '';
    if (!turns.length) return chatEmptyState();
    for (const t of turns) {
      if (t.role === 'user') bubble('me', t.text);
      else bubble('bot', render(t.text));
    }
    $('chat').scrollTop = 1e9;
  } catch { chatEmptyState(); }
}

$('ask').onsubmit = async (e) => {
  e.preventDefault();
  const prompt = $('prompt').value.trim();
  if (!prompt) return;
  $('prompt').value = '';
  bubble('me', prompt);
  const out = bubble('bot streaming', '');
  const chatBox = $('chat');

  try {
    if (state.dirty) await save();          // the server reads the project from disk
    const r = await fetch('/api/ai/stream', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt, file: state.file, selection: cm.getSelection(),
        mode: 'chat', reset: resetChat }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
    resetChat = false;

    // SSE frames are separated by a blank line; a chunk can split one in half.
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '', text = '', failed = null;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      const frames = buf.split('\n\n');
      buf = frames.pop();
      for (const frame of frames) {
        const ev = frame.match(/^event: (.+)$/m)?.[1];
        const data = frame.match(/^data: ([\s\S]+)$/m)?.[1];
        if (!ev || data === undefined) continue;
        const payload = JSON.parse(data);
        if (ev === 'delta') {
          text += payload;
          out.textContent = text;                    // cheap while streaming
          chatBox.scrollTop = 1e9;
        } else if (ev === 'error') { failed = payload; }
        else if (ev === 'done') { text = payload.text || text; showContext(payload); }
      }
    }
    out.className = 'msg bot';
    if (failed) out.textContent = '⚠ ' + failed;
    else { out.textContent = ''; out.append(render(text)); }   // re-render with code blocks
  } catch (err) {
    out.className = 'msg bot'; out.textContent = '⚠ ' + err.message;
  }
  chatBox.scrollTop = 1e9;
};

$('prompt').onkeydown = (e) => {
  if ((e.key === 'Enter' || e.key === 'Return') && !e.shiftKey) { e.preventDefault(); $('ask').requestSubmit(); }
};
$('clearChat').onclick = () => {
  $('chat').textContent = ''; $('ctxReadout').textContent = '';
  resetChat = true; chatEmptyState();
};

/* ══ ⌘K — ghosted streaming edit ════════════════════════════════ */
// The buffer never holds a character the author has not accepted. The proposal
// streams into a DOM widget sitting under the selection; the original stays put
// and dims. Accept replaces the range in one undo step; Esc leaves no trace.
const kedit = {
  open: false, from: null, to: null, original: '',
  attempts: [], at: -1, widget: null, mark: null, streaming: false,
};

function ghostNode() {
  const el = document.createElement('div');
  el.className = 'ghost';
  const tag = document.createElement('span');
  tag.className = 'ghost-tag';
  tag.textContent = 'proposed';
  const body = document.createElement('div');
  body.className = 'ghost-body';
  el.append(tag, body);
  return el;
}

function showGhost(text) {
  if (!kedit.widget) {
    const node = ghostNode();
    kedit.widget = cm.addLineWidget(kedit.to.line, node, { coverGutter: false });
  }
  kedit.widget.node.querySelector('.ghost-body').textContent = text;
  kedit.widget.changed();
  placeKbar();                      // the proposal changed height
}

function clearGhost() {
  kedit.widget?.clear();
  kedit.mark?.clear();
  kedit.widget = kedit.mark = null;
}

function openKbar(anchor) {
  const from = anchor?.from ?? cm.getCursor('from');
  const to = anchor?.to ?? cm.getCursor('to');
  Object.assign(kedit, { open: true, from, to, original: cm.getRange(from, to),
    attempts: [], at: -1, streaming: false });
  clearGhost();
  if (kedit.original) {
    kedit.mark = cm.markText(from, to, { className: 'cm-replaced' });
  }
  $('kprompt').value = '';
  $('kstate').textContent = '';
  $('khint').textContent = kedit.original
    ? `${kedit.original.length} chars selected`
    : 'nothing selected — Claude will insert at the cursor';
  $('kgo').textContent = 'Ask';
  $('kbar').hidden = false;
  placeKbar();
  $('kprompt').focus();
}

// Above the selection: the space below belongs to the proposal.
function placeKbar() {
  if (!kedit.open) return;
  const bar = $('kbar');
  const host = bar.parentElement.getBoundingClientRect();
  const h = bar.offsetHeight || 72;
  let top = cm.charCoords(kedit.from, 'page').top - host.top - h - 6;
  if (top < 6) {
    // No room above, so sit under the proposal rather than on top of it.
    const ghost = kedit.widget?.node;
    const below = ghost ? ghost.getBoundingClientRect().bottom
                        : cm.charCoords(kedit.to, 'page').bottom;
    top = below - host.top + 6;
  }
  bar.style.top = `${Math.max(6, Math.min(top, host.height - h - 6))}px`;
}
cm.on('scroll', placeKbar);

function closeKbar() {
  kedit.open = false;
  kedit.streaming = false;
  clearGhost();
  $('kbar').hidden = true;
  cm.focus();
}

function acceptKedit() {
  const text = kedit.attempts[kedit.at];
  if (text == null) return;
  const { from, to } = kedit;
  const label = kedit.label || 'edit';
  closeKbar();
  (async () => {
    await save();
    await api('POST', '/api/snapshot', { label: `before: ${label}` }).catch(() => {});
    cm.replaceRange(text, from, to);        // one undo step
    await save();
    await api('POST', '/api/snapshot', { label }).catch(() => {});
    setStatus('Applied — ⌘Z to undo', 'ok');
  })();
}

function stepAttempt(delta) {
  if (kedit.attempts.length < 2) return;
  kedit.at = (kedit.at + delta + kedit.attempts.length) % kedit.attempts.length;
  showGhost(kedit.attempts[kedit.at]);
  $('khint').textContent = `attempt ${kedit.at + 1} of ${kedit.attempts.length} · ⌥↑ ⌥↓ to compare`;
}

$('kform').onsubmit = async (e) => {
  e.preventDefault();
  if (kedit.streaming) return;
  const instruction = $('kprompt').value.trim();
  // With a proposal showing and an empty box, Enter accepts it.
  if (!instruction) { if (kedit.at >= 0) acceptKedit(); return; }

  const first = kedit.attempts.length === 0;
  kedit.label = instruction.slice(0, 60);
  kedit.streaming = true;
  $('kstate').textContent = first ? 'asking…' : 'refining…';
  $('kprompt').value = '';

  let text = '';
  try {
    const r = await fetch('/api/ai/edit', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: instruction, selection: kedit.original,
        file: state.file, reset: first }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '', failed = null;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      const frames = buf.split('\n\n');
      buf = frames.pop();
      for (const frame of frames) {
        const ev = frame.match(/^event: (.+)$/m)?.[1];
        const data = frame.match(/^data: ([\s\S]+)$/m)?.[1];
        if (!ev || data === undefined) continue;
        const payload = JSON.parse(data);
        if (ev === 'delta') { text += payload; showGhost(stripFence(text)); }
        else if (ev === 'error') failed = payload;
        else if (ev === 'done') text = payload.text || text;
      }
    }
    if (failed) throw new Error(failed);
    const clean = stripFence(text);
    kedit.attempts.push(clean);
    kedit.at = kedit.attempts.length - 1;
    showGhost(clean);
    $('kgo').textContent = 'Accept';
    $('kstate').textContent = '';
    $('khint').textContent = kedit.attempts.length > 1
      ? `attempt ${kedit.at + 1} of ${kedit.attempts.length} · ⌥↑ ⌥↓ to compare · ↵ accepts`
      : '↵ accepts · type again to refine · Esc discards';
  } catch (err) {
    $('kstate').textContent = '';
    $('khint').textContent = `⚠ ${err.message}`;
  } finally {
    kedit.streaming = false;
    $('kprompt').focus();
  }
};

const stripFence = (t) => t.replace(/^```(?:latex|tex)?\n?/, '').replace(/\n?```$/, '');
$('kcancel').onclick = closeKbar;
$('kprompt').onkeydown = (e) => {
  if (e.key === 'Escape') { e.preventDefault(); closeKbar(); }
  if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); stepAttempt(-1); }
  if (e.altKey && e.key === 'ArrowDown') { e.preventDefault(); stepAttempt(1); }
};

/* ══ paste an image ═════════════════════════════════════════════ */
cm.getWrapperElement().addEventListener('paste', async (e) => {
  const file = [...(e.clipboardData?.files || [])][0];
  if (!file || !file.type.startsWith('image/')) return;
  e.preventDefault();
  const ext = (file.name.match(/\.\w+$/) || ['.png'])[0];
  const name = `img-${Date.now()}${ext}`;
  setStatus('uploading image…', 'busy');
  try {
    const r = await fetch(`/api/upload?name=${encodeURIComponent(name)}`, { method: 'POST', body: file });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    cm.replaceSelection(`\\begin{figure}[h]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{${j.name}}\n  \\caption{}\n  \\label{fig:${j.name.replace(/\.\w+$/, '')}}\n\\end{figure}\n`);
    setStatus(`inserted ${j.name}`, 'ok');
    loadFiles();
  } catch (err) { setStatus(err.message, 'err'); }
});

/* ══ wiring ═════════════════════════════════════════════════════ */
let saveTimer, autoTimer;
cm.on('scroll', () => {
  const i = cm.getScrollInfo();
  markAxis(scrollFraction(i.top, i.height, i.clientHeight));
});
const scrollFraction = (top, total, visible) => (total > visible ? top / (total - visible) : 0);

cm.on('change', () => {
  state.dirty = true;
  document.querySelector('.tab.on')?.classList.add('dirty');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { save(); refreshMeta(); }, 1200);
  clearTimeout(spellTimer);
  spellTimer = setTimeout(checkSpelling, 1500);
  if ($('auto').checked) {
    clearTimeout(autoTimer);
    autoTimer = setTimeout(compile, 2500);
  }
});

// Enter inside an itemize/enumerate/description keeps the list going, and a second
// Enter on an empty \item clears it rather than leaving a stray bullet.
function newlineInList(cm) {
  const cur = cm.getCursor();
  const line = cm.getLine(cur.line);
  const m = line.match(/^(\s*)\\item(\s*)(.*)$/);
  if (!m) return CodeMirror.Pass;
  if (!m[3].trim()) {                       // empty item: drop it and break out
    cm.replaceRange('', { line: cur.line, ch: 0 }, { line: cur.line, ch: line.length });
    cm.replaceSelection('\n');
    return;
  }
  cm.replaceSelection(`\n${m[1]}\\item `);
}

cm.setOption('extraKeys', {
  'Enter': newlineInList,
  'Cmd-S': compile, 'Ctrl-S': compile,
  'Cmd-K': () => openKbar(), 'Ctrl-K': () => openKbar(),
  'Shift-Cmd-Enter': findInPdf, 'Shift-Ctrl-Enter': findInPdf,
  'Ctrl-Space': (cm) => cm.showHint({ hint: hints, completeSingle: false }),
  'Cmd-F': 'find', 'Cmd-Alt-F': 'replace', 'Cmd-G': 'findNext', 'Shift-Cmd-G': 'findPrev',
  'Cmd-L': 'jumpToLine', 'Ctrl-L': 'jumpToLine',
});

document.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && !e.shiftKey && e.key === 'f') {
    e.preventDefault();
    // Focus decides which pane gets searched.
    if (cm.hasFocus()) cm.execCommand('find');
    else { $('pdfFind').focus(); $('pdfFind').select(); }
  }
  if (mod && e.altKey && e.key === 'f') { e.preventDefault(); cm.execCommand('replace'); }
  if (mod && e.key === 'g') { e.preventDefault(); cm.execCommand(e.shiftKey ? 'findPrev' : 'findNext'); }
  if (mod && e.key === 'b') { e.preventDefault(); $('toggleFiles').click(); }
  if (mod && e.key === 's') { e.preventDefault(); compile(); }
  if (mod && e.key === 'k') { e.preventDefault(); openKbar(); }
  if (mod && e.shiftKey && e.key === 'Enter') { e.preventDefault(); findInPdf(); }
  if (e.key === 'Escape' && !$('projects').hidden) closeModal('projects');
  if (e.key === 'Escape' && !$('revision').hidden) closeModal('revision');
  if (e.key === 'Escape' && !$('conflict').hidden) closeModal('conflict');
});

$('compile').onclick = compile;

// Below 900px the panes cannot sit side by side, so one is shown at a time.
function showPane(which) {
  const pdf = which === 'pdf';
  $('grid').classList.toggle('show-pdf', pdf);
  $('viewPdf').setAttribute('aria-pressed', String(pdf));
  $('viewSource').setAttribute('aria-pressed', String(!pdf));
  if (pdf && state.pdf && view.fitWidth) {
    setTimeout(() => renderPdf(`/out/${state.pdf}?t=${Date.now()}`), 60);
  }
}
$('viewSource').onclick = () => showPane('source');
$('viewPdf').onclick = () => showPane('pdf');
$('auto').onchange = (e) => {
  try { localStorage.setItem('auto', e.target.checked ? '1' : ''); } catch {}
  $('autoWrap').classList.toggle('on', e.target.checked);
  if (e.target.checked) compile();
};
$('toggleAi').onclick = () => {
  const showing = $('ai').hidden;
  if (showing && !$('chat').children.length) restoreChat();
  $('ai').hidden = !showing;
  $('toggleAi').classList.toggle('on', showing);
  $('grid').classList.toggle('with-ai', showing);
  $('grid').style.gridTemplateColumns = '';   // drop any manual split so the layout re-flows
  if (showing) $('prompt').focus();
  if (state.pdf && view.fitWidth) setTimeout(() => renderPdf(`/out/${state.pdf}?t=${Date.now()}`), 220);
};
$('newFolderFile').onclick = async () => {
  const name = window.prompt('New file — include a folder to create one', 'chapters/intro.tex');
  if (!name) return;
  try {
    const r = await api('POST', '/api/file', { name });
    await openFile(r.name); loadBib();
  } catch (e) { setStatus(e.message, 'err'); }
};

$('toggleFiles').onclick = () => {
  const on = $('side').hidden;
  $('side').hidden = !on;
  $('toggleFiles').classList.toggle('on', on);
  $('grid').classList.toggle('with-files', on);
  $('grid').style.gridTemplateColumns = '';
  if (state.pdf && view.fitWidth) setTimeout(() => renderPdf(`/out/${state.pdf}?t=${Date.now()}`), 220);
};
$('theme').onclick = () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('theme', next); } catch {}
};

let fitTimer;
addEventListener('resize', () => {
  if (!state.pdf || !view.fitWidth) return;
  clearTimeout(fitTimer);
  fitTimer = setTimeout(() => renderPdf(`/out/${state.pdf}?t=${Date.now()}`), 250);
});

$('handle').onmousedown = (e) => {
  e.preventDefault();
  const move = (ev) => {
    const g = $('grid');
    const side = g.classList.contains('with-files') ? 216 : 0;
    const ai = g.classList.contains('with-ai') ? 340 : 0;
    const w = window.innerWidth - side - ai;
    const pct = Math.min(85, Math.max(15, ((ev.clientX - side) / w) * 100));
    g.style.gridTemplateColumns =
      `${side ? '216px ' : ''}${pct}fr 4px ${100 - pct}fr${ai ? ' 340px' : ''}`;
  };
  const up = () => {
    removeEventListener('mousemove', move); removeEventListener('mouseup', up);
    if (state.pdf && view.fitWidth) renderPdf(`/out/${state.pdf}?t=${Date.now()}`);
  };
  addEventListener('mousemove', move); addEventListener('mouseup', up);
};

/* ══ spelling ═══════════════════════════════════════════════════ */
// Only prose is checked. Commands, their braced arguments, math and comments are
// skipped by the same tokeniser that CodeMirror's overlay uses, so the two agree.
const SKIP_ARG = /^\\(?:label|ref|eqref|pageref|autoref|cite[a-zA-Z]*|input|include|usepackage|documentclass|includegraphics|bibliography|bibliographystyle|begin|end|texttt|verb)\s*(?:\[[^\]]*\])?\s*\{[^}]*\}/;

function eachProseWord(text, fn) {
  const lines = text.split('\n');
  let inMath = false;
  for (const line of lines) {
    if (/^\s*\\begin\{(equation|align|gather|multline|eqnarray|displaymath)\*?\}/.test(line)) inMath = true;
    else if (/^\s*\\end\{(equation|align|gather|multline|eqnarray|displaymath)\*?\}/.test(line)) { inMath = false; continue; }
    if (inMath) continue;
    let rest = line, guard = 0;
    while (rest && guard++ < 4000) {
      let m;
      if ((m = rest.match(/^%.*/))) break;
      if ((m = rest.match(SKIP_ARG)) || (m = rest.match(/^\$[^$]*\$/))
          || (m = rest.match(/^\\[a-zA-Z@]+\*?/)) || (m = rest.match(/^\\./))) {
        rest = rest.slice(m[0].length); continue;
      }
      if ((m = rest.match(/^[A-Za-z][A-Za-z'\u2019]*/))) {
        if (m[0].length > 2) fn(m[0]);
        rest = rest.slice(m[0].length); continue;
      }
      rest = rest.slice(1);
    }
  }
}

CodeMirror.defineMode('spell-overlay', () => ({
  token(stream) {
    let m;
    if (stream.sol() && stream.match(/^\s*/)) { /* fall through */ }
    if ((m = stream.match(/^%.*/))) return null;
    if (stream.match(SKIP_ARG) || stream.match(/^\$[^$]*\$/)
        || stream.match(/^\\[a-zA-Z@]+\*?/) || stream.match(/^\\./)) return null;
    if ((m = stream.match(/^[A-Za-z][A-Za-z'\u2019]*/))) {
      return m[0].length > 2 && state.bad.has(m[0].toLowerCase()) ? 'spell-bad' : null;
    }
    stream.next();
    return null;
  },
}));

let spellTimer, spellOverlayOn = false;
// Cache the verdict, not just "asked about". Remembering only which words had been
// sent meant a word resolved as misspelled, then dropped when you switched files,
// could never be flagged again.
const spellGood = new Set();
const spellBad = new Set();

async function checkSpelling() {
  if (!state.file.endsWith('.tex')) return;
  const words = new Set();
  eachProseWord(cm.getValue(), w => words.add(w.toLowerCase()));
  if (!words.size) { state.bad = new Set(); $('spellState').textContent = ''; return; }

  const unasked = [...words].filter(w => !spellGood.has(w) && !spellBad.has(w));
  try {
    if (unasked.length) {
      const { unknown, available } = await api('POST', '/api/spell', { words: unasked });
      if (!available) { $('spellState').textContent = 'no dictionary'; return; }
      const bad = new Set(unknown.map(w => w.toLowerCase()));
      for (const w of unasked) (bad.has(w) ? spellBad : spellGood).add(w);
    }
    // Recomputed from the cache every time, so corrections clear and reopened files
    // light up again without another round trip.
    state.bad = new Set([...words].filter(w => spellBad.has(w)));
    if (!spellOverlayOn) { cm.addOverlay('spell-overlay'); spellOverlayOn = true; }
    else { cm.removeOverlay('spell-overlay'); cm.addOverlay('spell-overlay'); }
    $('spellState').textContent = state.bad.size ? `${state.bad.size} spelling` : '';
  } catch { /* spelling is a nicety; never block editing on it */ }
}

// Right-click a flagged word to teach it to this project.
cm.getWrapperElement().addEventListener('contextmenu', (e) => {
  const pos = cm.coordsChar({ left: e.clientX, top: e.clientY });
  const word = cm.findWordAt(pos);
  const text = cm.getRange(word.anchor, word.head).trim();
  if (!text || !state.bad.has(text.toLowerCase())) return;
  e.preventDefault();
  const menu = $('spellMenu');
  menu.textContent = '';
  const add = document.createElement('button');
  add.textContent = `Add “${text}” to dictionary`;
  add.onclick = async () => {
    menu.hidden = true;
    await api('POST', '/api/spell/add', { word: text });
    const w = text.toLowerCase();
    spellBad.delete(w); spellGood.add(w);
    state.bad.delete(w);
    checkSpelling();
  };
  menu.append(add);
  menu.style.left = `${e.clientX}px`; menu.style.top = `${e.clientY}px`;
  menu.hidden = false;
});
addEventListener('mousedown', (e) => { if (!$('spellMenu').contains(e.target)) $('spellMenu').hidden = true; });

/* ══ history ════════════════════════════════════════════════════ */
let revision = null;

async function loadHistory() {
  const { entries } = await api('GET', `/api/history?file=${encodeURIComponent(state.file)}`);
  const box = $('history');
  box.textContent = '';
  if (!entries.length) { box.textContent = 'No history yet.'; return; }
  for (const e of entries) {
    const b = document.createElement('button');
    b.className = 'rev';
    const t = document.createElement('b'); t.textContent = e.subject;
    const when = document.createElement('span');
    when.textContent = new Date(e.at).toLocaleString([], { month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit' });
    b.append(t, when);
    b.onclick = () => showRevision(e);
    box.append(b);
  }
}

async function showRevision(entry) {
  revision = { ...entry, file: state.file };
  $('revLabel').textContent = `${state.file} — ${entry.subject}`;
  $('revHint').textContent = new Date(entry.at).toLocaleString();
  $('revDiff').textContent = 'Loading…';
  openModal('revision');
  try {
    const { diff } = await api('GET',
      `/api/history/file?rev=${entry.hash}&file=${encodeURIComponent(state.file)}`);
    const box = $('revDiff');
    box.textContent = '';
    for (const line of (diff || '(no changes to this file in that revision)').split('\n')) {
      const el = document.createElement('div');
      el.textContent = line;
      if (line.startsWith('+') && !line.startsWith('+++')) el.className = 'add';
      else if (line.startsWith('-') && !line.startsWith('---')) el.className = 'del';
      else if (line.startsWith('@@')) el.className = 'hunk';
      box.append(el);
    }
  } catch (e) { $('revDiff').textContent = e.message; }
}

$('revCancel').onclick = () => closeModal('revision');
$('revision').onclick = (e) => { if (e.target === $('revision')) closeModal('revision'); };
$('revRestore').onclick = async () => {
  if (!revision) return;
  $('revision').hidden = true;
  try {
    const { text } = await api('POST', '/api/history/restore',
      { rev: revision.hash, file: revision.file });
    if (revision.file === state.file) { cm.setValue(text); state.dirty = false; }
    setStatus(`restored to ${revision.hash.slice(0, 7)}`, 'ok');
    loadHistory(); compile();
  } catch (e) { setStatus(e.message, 'err'); }
};

for (const tab of document.querySelectorAll('.side-tab')) {
  tab.onclick = () => {
    document.querySelectorAll('.side-tab').forEach(t => t.classList.toggle('on', t === tab));
    $('tree').hidden = tab.dataset.tab !== 'files';
    $('outline').hidden = tab.dataset.tab !== 'outline';
    $('history').hidden = tab.dataset.tab !== 'history';
    if (tab.dataset.tab === 'history') loadHistory();
    if (tab.dataset.tab === 'outline') refreshMeta();
  };
}

const showRoot = (name) => {
  const tag = $('rootTag');
  tag.textContent = '';
  const label = document.createElement('span');
  label.className = 'label'; label.textContent = name;
  tag.append(icon('root'), label);
  tag.title = `Root document — this is what compiles`;
};

/* ══ dialogs ════════════════════════════════════════════════════ */
// Every dialog traps Tab while open and hands focus back to whatever opened it.
const FOCUSABLE = 'button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])';
let returnFocusTo = null;

function openModal(id) {
  returnFocusTo = document.activeElement;
  $(id).hidden = false;
  const first = $(id).querySelector(FOCUSABLE);
  if (first) first.focus();
}

function closeModal(id) {
  $(id).hidden = true;
  if (returnFocusTo && document.contains(returnFocusTo)) returnFocusTo.focus();
  returnFocusTo = null;
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab') return;
  const open = [...document.querySelectorAll('.modal:not([hidden])')].pop();
  if (!open) return;
  const items = [...open.querySelectorAll(FOCUSABLE)].filter(el => el.offsetParent !== null);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}, true);

/* ══ projects ═══════════════════════════════════════════════════ */
async function loadState() {
  const st = await api('GET', '/api/state');
  state.project = st.project; state.root = st.root;
  $('project').textContent = st.name;
  $('project').title = st.project;
  showRoot(st.root);
  document.title = `${st.name} — Aether`;

  $('recents').textContent = '';
  for (const path of st.recents) {
    const b = document.createElement('button');
    const name = document.createElement('b'); name.textContent = path.split('/').pop();
    const where = document.createElement('span');
    where.textContent = path.replace(/^\/Users\/[^/]+/, '~').replace(/\/[^/]*$/, '');
    b.append(name, where);
    b.title = path;
    b.onclick = () => switchProject(path);
    $('recents').append(b);
  }
  return st;
}

async function switchProject(path) {
  closeModal('projects');
  setStatus('Opening…', 'busy');
  try {
    const { root } = await api('POST', '/api/project', { path });
    state.pdf = null; state.open = []; state.bad = new Set(); collapsed.clear();
    $('pdfview').textContent = '';
    chatEmptyState();
    $('chat').textContent = '';        // the project's own conversation loads with it
    $('ctxReadout').textContent = '';
    await loadState();
    await restoreChat();
    await openFile(root);
    await Promise.all([loadBib(), compile()]);
  } catch (e) { setStatus(e.message, 'err'); }
}

$('project').onclick = async () => {
  await loadState();
  openModal('projects');
  $('projectPath').value = ''; $('projectPath').focus();
};
$('projectCancel').onclick = () => closeModal('projects');
$('projects').onclick = (e) => { if (e.target === $('projects')) closeModal('projects'); };
$('projectOpen').onclick = () => {
  const path = $('projectPath').value.trim();
  if (path) switchProject(path);
};
$('projectPath').onkeydown = (e) => {
  if (e.key === 'Enter' || e.key === 'Return') { e.preventDefault(); $('projectOpen').click(); }
};

$('setRoot').onclick = async () => {
  if (!state.file.endsWith('.tex')) return setStatus('root must be a .tex file', 'err');
  const { root } = await api('POST', '/api/root', { name: state.file });
  state.root = root; showRoot(root);
  setStatus(`root → ${root}`, 'ok');
  compile();
};

try {
  document.documentElement.dataset.theme = localStorage.getItem('theme') || 'dark';
  $('auto').checked = !!localStorage.getItem('auto');
  $('autoWrap').classList.toggle('on', $('auto').checked);
} catch {}

loadState()
  .then(st => { restoreChat(); return openFile(st.root); })
  .then(() => { const i = cm.getScrollInfo(); markAxis(scrollFraction(i.top, i.height, i.clientHeight)); })
  .then(() => Promise.all([loadBib(), compile()]));
