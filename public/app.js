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
  marks: [], bib: [], files: [], open: [], bad: new Set(), version: null, conflict: null,
  index: { labels: [], refs: [], cites: [], bib: [], nociteAll: false }, log: null, showUnused: false };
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

  // Labels from this buffer (current even before a save) and from the rest of the project.
  let m = upto.match(/\\[a-zA-Z]*ref\{(?:[^}{]*,)?([^}{,]*)$/);
  if (m) return build([...new Set([...scan(/\\label\{([^}]+)\}/g), ...state.index.labels.map(l => l.key)])], m[1]);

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

// Labels, references, citations and bibliography entries across the whole project.
// Feeds \cite completion, hover cards, label rename and the reference lints.
async function loadIndex() {
  try { state.index = await api('GET', '/api/index'); } catch { return; }
  state.bib = [...new Set(state.index.bib.map(b => b.key))].sort();
  if (state.log) showLog(state.log);          // the lints ride along with compile problems
}

// Problems the TeX log either misses or reports without a line to jump to.
function lints(ix = state.index) {
  const out = [], have = new Set(ix.bib.map(b => b.key)), cited = new Set(ix.cites.map(c => c.key));
  const defs = new Map();
  for (const l of ix.labels) defs.set(l.key, (defs.get(l.key) || 0) + 1);
  for (const c of ix.cites) {
    if (!have.has(c.key)) out.push({ ...c, msg: `Citation “${c.key}” is not in any bibliography` });
  }
  for (const r of ix.refs) {
    if (!defs.has(r.key)) out.push({ ...r, msg: `Reference to “${r.key}” has no \\label` });
  }
  for (const l of ix.labels) {
    if (defs.get(l.key) > 1) out.push({ ...l, msg: `Label “${l.key}” is defined ${defs.get(l.key)} times` });
  }
  // A shared .bib often holds far more than one document cites, so these fold into one row.
  const unused = ix.nociteAll ? [] : ix.bib.filter(b => !cited.has(b.key))
    .map(b => ({ ...b, msg: `“${b.key}” is never cited` }));
  return { out, unused };
}

/* ══ pdf.js viewer ══════════════════════════════════════════════ */
pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.js';
const view = { doc: null, scale: 1, fitWidth: true, pages: [], tasks: [], gen: 0, observer: null,
  back: [], marks: [], peeks: new Map() };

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
  view.peeks.clear();                         // previews were cut from the old document
  if (!$('pdfToc').hidden) loadToc();
  placePdfMarks();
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
    if (gen !== view.gen) return;
    await addLinks(page, wrap, css, gen);
    paintMarks(wrap);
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
  if (document.activeElement !== $('pageInput')) $('pageInput').value = n;
  $('pageTotal').textContent = `/ ${view.doc.numPages}`;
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
  if (!wrap || !state.pdf || e.target.closest('.pdflink, .pmark')) return;
  // Finishing a text selection is a click too; jumping would steal the selection.
  const sel = getSelection();
  if (sel && !sel.isCollapsed && $('pdfview').contains(sel.anchorNode)) return;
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

// Cursor → PDF position. `quiet` is the follow-cursor mode: no flash, no error
// noise, and no scroll at all while the spot is already on screen.
async function findInPdf(quiet = false) {
  if (!state.pdf) return;
  try {
    const { page, y } = await api('POST', '/api/synctex',
      { mode: 'view', pdf: state.pdf, tex: state.file, line: cm.getCursor().line + 1 });
    const wrap = view.pages[page - 1];
    if (!wrap) return;
    const box = $('pdfview'), top = wrap.offsetTop + y * view.scale;
    if (quiet && top > box.scrollTop + 40 && top < box.scrollTop + box.clientHeight - 40) return;
    if (!quiet) wrap.scrollIntoView({ block: 'nearest' });   // force the lazy renderer to paint it
    await new Promise(r => setTimeout(r, 60));
    box.scrollTo({ top: top - box.clientHeight / 3, behavior: quiet ? 'auto' : 'smooth' });
    if (quiet) return;
    const flash = document.createElement('div');
    flash.className = 'flash';
    flash.style.top = `${y * view.scale - 8}px`;
    wrap.append(flash);
    setTimeout(() => flash.remove(), 1600);
  } catch (err) { if (!quiet) setStatus(err.message, 'err'); }
}

/* ══ PDF links ══════════════════════════════════════════════════ */
// hyperref's links are PDF annotations. Drawing them ourselves from getAnnotations()
// avoids pdf.js's link service, which wants the whole viewer stack behind it.
async function addLinks(page, wrap, css, gen) {
  let annots;
  try { annots = await page.getAnnotations({ intent: 'display' }); } catch { return; }
  if (gen !== view.gen) return;
  for (const a of annots) {
    if (a.subtype !== 'Link' || (!a.url && !a.dest)) continue;
    const [x1, y1, x2, y2] = css.convertToViewportRectangle(a.rect);
    const link = document.createElement('a');
    link.className = 'pdflink';
    Object.assign(link.style, { left: `${Math.min(x1, x2)}px`, top: `${Math.min(y1, y2)}px`,
      width: `${Math.abs(x2 - x1)}px`, height: `${Math.abs(y2 - y1)}px` });
    if (a.url) {
      link.href = a.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
      link.title = a.url;
    } else {
      link.href = '#';
      link.onclick = (e) => { e.preventDefault(); e.stopPropagation(); peekHide(); jumpTo(a.dest, true); };
      link.onmouseenter = () => peekSoon(a.dest, link);
      link.onmouseleave = peekHide;
    }
    wrap.append(link);
  }
}

// A named or explicit destination → page number and a y in CSS pixels on that page.
async function resolveDest(dest) {
  const doc = view.doc;
  const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
  if (!Array.isArray(explicit)) return null;
  const index = typeof explicit[0] === 'object' ? await doc.getPageIndex(explicit[0]) : explicit[0];
  const page = await doc.getPage(index + 1);
  const kind = explicit[1]?.name;
  const top = kind === 'XYZ' ? explicit[3] : /^FitB?H$/.test(kind) ? explicit[2] : null;
  const y = top == null ? 0 : page.getViewport({ scale: view.scale }).convertToViewportPoint(0, top)[1];
  return { page, n: index + 1, y: Math.max(0, y) };
}

const showBack = () => { $('pdfBack').hidden = !view.back.length; };

async function jumpTo(dest, remember) {
  const d = await resolveDest(dest).catch(() => null);
  const wrap = d && view.pages[d.n - 1];
  if (!wrap) return;
  const box = $('pdfview');
  if (remember) { view.back.push(box.scrollTop); showBack(); }
  box.scrollTo({ top: wrap.offsetTop + d.y - 24 });
}

$('pdfBack').onclick = () => {
  if (!view.back.length) return;
  $('pdfview').scrollTo({ top: view.back.pop() });
  showBack();
};

/* ── hover preview: a strip of the page the link points at ── */
let peekTimer;
const peekHide = () => { clearTimeout(peekTimer); $('peek').hidden = true; };

function peekSoon(dest, link) {
  clearTimeout(peekTimer);
  peekTimer = setTimeout(async () => {
    const d = await resolveDest(dest).catch(() => null);
    if (!d || !link.isConnected) return;
    const key = `${d.n}`, gen = view.gen;
    let full = view.peeks.get(key);
    if (!full) {
      // Rendered once per page per document, at the on-screen scale, then cropped.
      const dpr = window.devicePixelRatio || 1;
      const vp = d.page.getViewport({ scale: view.scale * dpr });
      full = document.createElement('canvas');
      full.width = vp.width; full.height = vp.height;
      await d.page.render({ canvasContext: full.getContext('2d'), viewport: vp }).promise.catch(() => null);
      if (gen !== view.gen) return;
      view.peeks.set(key, full);
    }
    const dpr = window.devicePixelRatio || 1;
    const w = full.width / dpr, h = Math.min(220, full.height / dpr);
    const sy = Math.min(Math.max(0, d.y - 16), full.height / dpr - h);
    const c = document.createElement('canvas');
    c.width = w * dpr; c.height = h * dpr;
    c.style.width = `${w}px`; c.style.height = `${h}px`;
    c.getContext('2d').drawImage(full, 0, sy * dpr, w * dpr, h * dpr, 0, 0, w * dpr, h * dpr);
    const peek = $('peek');
    const cap = document.createElement('span');
    cap.textContent = `page ${d.n} · click to go, ⌥← to come back`;
    peek.replaceChildren(c, cap);
    peek.hidden = false;
    // Width-limited by CSS; place it under the link, or above when there is no room.
    const r = link.getBoundingClientRect(), pr = peek.getBoundingClientRect();
    peek.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pr.width - 8))}px`;
    peek.style.top = `${r.bottom + pr.height + 8 > innerHeight ? r.top - pr.height - 6 : r.bottom + 6}px`;
  }, 260);
}

/* ── contents ── */
async function loadToc() {
  const box = $('pdfToc');
  box.textContent = '';
  const outline = view.doc && await view.doc.getOutline().catch(() => null);
  if (!outline?.length) {
    const note = document.createElement('div');
    note.className = 'empty-note';
    note.textContent = 'No bookmarks in this PDF. \\usepackage{hyperref} adds them.';
    return box.append(note);
  }
  const walk = (items, depth) => {
    for (const it of items) {
      const b = document.createElement('button');
      b.className = 'node';
      b.style.paddingLeft = `${8 + depth * 13}px`;
      b.textContent = it.title; b.title = it.title;
      b.onclick = () => { if (it.dest) jumpTo(it.dest, true); else if (it.url) open(it.url, '_blank', 'noopener'); };
      box.append(b);
      if (it.items?.length) walk(it.items, depth + 1);
    }
  };
  walk(outline, 0);
}

$('pdfTocBtn').onclick = () => {
  const open = $('pdfToc').hidden;
  $('pdfToc').hidden = !open;
  $('pdfTocBtn').classList.toggle('on', open);
  $('pdfTocBtn').setAttribute('aria-expanded', String(open));
  if (open) loadToc();
};

/* ── page jump ── */
$('pageInput').onkeydown = (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const n = Math.round(Number($('pageInput').value));
    const wrap = view.pages[Math.min(Math.max(n, 1), view.pages.length) - 1];
    if (wrap) { view.back.push($('pdfview').scrollTop); showBack(); $('pdfview').scrollTo({ top: wrap.offsetTop - 12 }); }
    $('pageInput').blur();
  }
  if (e.key === 'Escape') { $('pageInput').blur(); updatePageLabel(); }
};
$('pageInput').onfocus = () => $('pageInput').select();
$('pageInput').onblur = updatePageLabel;

/* ── view options: dark pages, follow the cursor ── */
const pdfOpts = { invert: false, follow: false };
try { Object.assign(pdfOpts, JSON.parse(localStorage.getItem('pdfOpts') || '{}')); } catch {}
const applyPdfOpts = () => {
  $('pdfview').classList.toggle('invert', pdfOpts.invert);
  try { localStorage.setItem('pdfOpts', JSON.stringify(pdfOpts)); } catch {}
};
applyPdfOpts();
$('pdfOpts').onclick = () => {
  const r = $('pdfOpts').getBoundingClientRect();
  showMenu(r.left - 180, r.bottom + 4, [
    [`${pdfOpts.invert ? '✓ ' : ''}Dark pages (dark theme only)`, () => { pdfOpts.invert = !pdfOpts.invert; applyPdfOpts(); }],
    [`${pdfOpts.follow ? '✓ ' : ''}Follow the cursor`, () => { pdfOpts.follow = !pdfOpts.follow; applyPdfOpts(); if (pdfOpts.follow) findInPdf(true); }],
  ]);
};

let followTimer, followLine = -1;
cm.on('cursorActivity', () => {
  if (!pdfOpts.follow) return;
  const line = cm.getCursor().line;
  if (line === followLine) return;
  followLine = line;
  clearTimeout(followTimer);
  followTimer = setTimeout(() => findInPdf(true), 450);
});

/* ══ comments in the PDF ════════════════════════════════════════ */
// Comments belong to the source, so a PDF selection is mapped back through SyncTeX
// and the comment is written against the matching source text.

// Find PDF text in source, forgiving whitespace, line breaks, hyphenation and
// ligatures. Falls back to the first and last few words when macros sit between.
function findLoose(text, needle) {
  const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const words = needle.normalize('NFKC').replace(/-\s*\n\s*/g, '').split(/\s+/).filter(Boolean).map(esc);
  if (!words.length) return null;
  const re = (ws) => new RegExp(ws.join('\\s+'));
  const m = text.match(re(words));
  if (m) return [m.index, m.index + m[0].length];
  const head = text.match(re(words.slice(0, 3)));
  if (!head) return null;
  const tail = words.length > 3 && text.slice(head.index).match(re(words.slice(-3)));
  return tail && tail.index < 3000
    ? [head.index, head.index + tail.index + tail[0].length]
    : [head.index, head.index + head[0].length];
}

async function commentFromPdf() {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !$('pdfview').contains(sel.anchorNode)) return false;
  const quote = sel.toString().trim();
  const rect = sel.getRangeAt(0).getClientRects()[0];
  const wrap = sel.anchorNode.parentElement?.closest('.page');
  if (!quote || !rect || !wrap || !state.pdf) return false;
  const pr = wrap.getBoundingClientRect();
  try {
    const { file, line } = await api('POST', '/api/synctex', { mode: 'edit', pdf: state.pdf, tex: state.file,
      page: Number(wrap.dataset.page), x: (rect.left - pr.left + 1) / view.scale, y: (rect.top - pr.top + rect.height / 2) / view.scale });
    if (file !== state.file) await openFile(state.files.find(f => f === file || f.endsWith('/' + file)) || file);
    // Search a window around the line SyncTeX gave; it is close, not exact.
    const from = Math.max(0, line - 4), to = Math.min(cm.lastLine(), line + 6);
    const start = cm.indexFromPos({ line: from, ch: 0 });
    const hit = findLoose(cm.getRange({ line: from, ch: 0 }, { line: to, ch: cm.getLine(to).length }), quote);
    if (hit) cm.setSelection(cm.posFromIndex(start + hit[0]), cm.posFromIndex(start + hit[1]));
    else cm.setSelection({ line: line - 1, ch: 0 }, { line: line - 1, ch: cm.getLine(line - 1).length });
    sel.removeAllRanges();
    cm.scrollIntoView(cm.getCursor('from'), 120);
    startComment();
    if (!hit) setStatus('PDF text not found verbatim — commenting on the whole line', 'busy');
  } catch (err) { setStatus(err.message, 'err'); }
  return true;
}

$('pdfview').addEventListener('contextmenu', (e) => {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !$('pdfview').contains(sel.anchorNode)) return;
  e.preventDefault();
  showMenu(e.clientX, e.clientY, [['Comment on selection  ⌘⌥M', commentFromPdf]]);
});

// Margin markers: where each open comment lands in the PDF, via SyncTeX.
let marksGen = 0;
async function placePdfMarks() {
  const gen = ++marksGen;
  if (!state.pdf || !view.doc) return;
  const open = notes.list.filter(c => !c.resolved);
  const found = await Promise.all(open.map(c => api('POST', '/api/synctex',
    { mode: 'view', pdf: state.pdf, tex: c.file, line: c.line }).then(p => ({ c, ...p })).catch(() => null)));
  if (gen !== marksGen) return;
  view.marks = found.filter(Boolean);
  view.pages.forEach(paintMarks);
}

function paintMarks(wrap) {
  wrap.querySelectorAll('.pmark').forEach(m => m.remove());
  if (wrap.classList.contains('pending')) return;
  for (const m of view.marks) {
    if (m.page !== Number(wrap.dataset.page)) continue;
    const b = document.createElement('button');
    b.className = 'pmark';
    b.style.top = `${m.y * view.scale - 14}px`;
    b.setAttribute('aria-label', `Comment: ${m.c.text}`);
    b.title = m.c.text;
    b.onclick = (e) => { e.stopPropagation(); gotoComment(m.c); };
    wrap.append(b);
  }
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
    const x = document.createElement('span');     // a span: buttons cannot nest
    x.className = 'tab-x'; x.title = 'Close (⌥W)';
    x.innerHTML = '<svg class="ico"><use href="#i-x"/></svg>';
    x.onclick = (e) => { e.stopPropagation(); closeFile(name); };
    b.append(x);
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
      else openFile(path).catch(e => setStatus(e.message, 'err'));
    };
    b.oncontextmenu = (e) => {
      e.preventDefault();
      showMenu(e.clientX, e.clientY, [
        [isDir ? 'Rename or move folder…' : 'Rename or move…', () => moveFlow(path)],
        ...(!isDir && path.endsWith('.tex') && path !== state.root
          ? [['Make root document', () => makeRoot(path)]] : []),
        ...(isDir ? [] : [null, ['Delete…', () => deleteFlow(path), 'danger']]),
      ]);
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

// The editor always shows a file, so the last open tab stays.
async function closeFile(name = state.file) {
  const i = state.open.indexOf(name);
  if (i < 0 || state.open.length < 2) return;
  if (name === state.file && state.dirty) await save();
  state.open = state.open.filter(f => f !== name);
  if (name === state.file) await openFile(state.open[Math.min(i, state.open.length - 1)]);
  else loadFiles();
}

async function save(force = false) {
  const name = state.file, text = cm.getValue();
  try {
    const r = await api('PUT', '/api/file', { name, text, base: state.version, force });
    state.version = r.version;
    state.dirty = false; loadFiles();
    loadIndex();                            // keep completions, hovers and lints current
    if (!$('outline').hidden) loadWords();
    if (name === state.file) await syncAnchors();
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
    reloadFromDisk().then(() => setStatus('reloaded (changed on disk)', 'ok')).catch(() => {});
  });
  es.addEventListener('comments', () => loadComments());   // another window changed them
  es.onerror = () => { /* EventSource reconnects on its own */ };
}

// Swap in the disk copy of the open file without losing the author's place.
async function reloadFromDisk() {
  const { text, version } = await api('GET', `/api/file?name=${encodeURIComponent(state.file)}`);
  const cur = cm.getCursor(), { left, top } = cm.getScrollInfo();
  cm.setValue(text); cm.setCursor(cur); cm.scrollTo(left, top);
  state.version = version; state.dirty = false;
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
  if (state.words) box.prepend(wordsBlock(state.words));

  // Rough prose count: drop preamble, commands, math and comments.
  const bodyText = (text.split(/\\begin\{document\}/)[1] || text)
    .replace(/%.*$/gm, '').replace(/\$[^$]*\$/g, '').replace(/\\\[[\s\S]*?\\\]/g, '')
    .replace(/\\begin\{(equation|align|gather)\*?\}[\s\S]*?\\end\{\1\*?\}/g, '')
    .replace(/\\[a-zA-Z]+\*?(\[[^\]]*\])?(\{[^}]*\})?/g, ' ');
  const n = (bodyText.match(/\b[\w'’-]+\b/g) || []).length;
  $('words').textContent = `${n.toLocaleString()} words`;
  tile('Words', n.toLocaleString());
}

/* ══ project word count ═════════════════════════════════════════ */
// The whole document as it compiles, cut by chapter (or section), with a target.
async function loadWords() {
  try { state.words = await api('GET', '/api/words'); } catch { return; }
  if (!$('outline').hidden) refreshMeta();
}

function wordsBlock(w) {
  const wrap = document.createElement('div');
  wrap.className = 'wordsum';
  const head = document.createElement('div');
  head.className = 'wordsum-head';
  const total = document.createElement('b'); total.textContent = w.total.toLocaleString();
  const set = document.createElement('button');
  set.className = 'btn bare'; set.textContent = w.target ? 'target' : 'set target';
  set.onclick = async () => {
    const v = window.prompt('Word target for the whole document (empty to clear)', w.target || '');
    if (v === null) return;
    await api('POST', '/api/words/target', { target: v.replace(/[^\d]/g, '') });
    loadWords();
  };
  head.append(total, ' words in the document', set);
  wrap.append(head);
  if (w.target) {
    const pct = Math.min(100, Math.round((w.total / w.target) * 100));
    const bar = document.createElement('div');
    bar.className = 'wordbar';
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuenow', String(pct)); bar.setAttribute('aria-label', 'Progress to word target');
    const fill = document.createElement('i'); fill.style.width = `${pct}%`;
    bar.append(fill);
    const note = document.createElement('span');
    note.className = 'wordnote';
    note.textContent = `${pct}% of ${w.target.toLocaleString()}`;
    wrap.append(bar, note);
  }
  if (w.parts.length > 1) {
    for (const p of w.parts) {
      const b = document.createElement('button');
      b.className = 'node wordrow';
      const t = document.createElement('span'); t.textContent = p.title;
      const n = document.createElement('b'); n.textContent = p.words.toLocaleString();
      b.append(t, n);
      b.title = `${p.file}:${p.line}`;
      b.onclick = async () => {
        if (p.file !== state.file) await openFile(p.file);
        cm.setCursor({ line: p.line - 1, ch: 0 });
        cm.scrollIntoView({ line: p.line - 1, ch: 0 }, 200);
        cm.focus();
      };
      wrap.append(b);
    }
  }
  const label = document.createElement('div');
  label.className = 'side-label'; label.textContent = 'This file';
  wrap.append(label);
  return wrap;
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
  state.log = { errors, warnings };
  state.marks.forEach(m => cm.removeLineClass(m, 'background', 'cm-err-line'));
  state.marks = [];
  const { out, unused } = lints();
  const items = [...errors.map(e => ({ ...e, kind: 'error' })),
                 ...warnings.slice(0, 8).map(w => ({ ...w, kind: 'warn' })),
                 ...out.slice(0, 20).map(l => ({ ...l, kind: 'warn' })),
                 ...(unused.length && !state.showUnused
                   ? [{ kind: 'warn', msg: `${unused.length} bibliography entr${unused.length > 1 ? 'ies are' : 'y is'} never cited — show`,
                        toggle: true }]
                   : unused.map(l => ({ ...l, kind: 'warn' })))];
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
    tag.textContent = (it.file && it.file !== state.file ? it.file + ':' : '') + (it.line ? 'L' + it.line : it.toggle ? 'bib' : it.kind);
    const msg = document.createElement('span'); msg.textContent = it.msg;
    row.append(tag, msg);
    row.onclick = it.toggle ? () => { state.showUnused = true; showLog(state.log); } : () => goToError(it);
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
// Markdown, built as DOM nodes so nothing a reply contains is ever parsed as HTML.
// ponytail: flat lists, no nested blocks; swap in a real parser if replies outgrow it.
const el = (tag, cls, ...kids) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  n.append(...kids);
  return n;
};
// The lookarounds keep LaTeX's own stars (\section*{...}, a*b) from reading as emphasis.
const INLINE = /`([^`\n]+)`|(?<![\w\\*])\*\*(?!\s)(.+?)(?<!\s)\*\*(?![\w*])|(?<![\w\\*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\w*])|\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g;
function inline(text) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    if (m[1] !== undefined) out.push(el('code', '', m[1]));
    else if (m[2] !== undefined) out.push(el('strong', '', ...inline(m[2])));
    else if (m[3] !== undefined) out.push(el('em', '', ...inline(m[3])));
    else { const a = el('a', '', m[4]); a.href = m[5]; a.target = '_blank'; a.rel = 'noopener noreferrer'; out.push(a); }
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}
function markdown(text) {
  const frag = document.createDocumentFragment();
  const lines = text.replace(/\s+$/, '').split('\n');
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
  let i = 0;
  const run = (re) => { const got = []; while (i < lines.length && re.test(lines[i])) got.push(lines[i++]); return got; };
  while (i < lines.length) {
    const l = lines[i];
    let m;
    if (!l.trim()) i++;
    else if ((m = l.match(/^(#{1,6})\s+(.*)$/))) { frag.append(el('h4', `md-h${Math.min(m[1].length, 3)}`, ...inline(m[2]))); i++; }
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { frag.append(el('hr')); i++; }
    else if (/^\s*>/.test(l)) frag.append(el('blockquote', '', ...inline(run(/^\s*>/).map(x => x.replace(/^\s*>\s?/, '')).join('\n'))));
    else if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
      const rows = run(/^\s*\|.*\|\s*$/);
      frag.append(el('table', '', ...rows.filter((_, r) => r !== 1).map((row, r) =>
        el('tr', '', ...cells(row).map(c => el(r ? 'td' : 'th', '', ...inline(c)))))));
    } else if ((m = l.match(/^\s*([-*+]|\d+[.)])\s+/))) {
      const ordered = /\d/.test(m[1]), item = ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*+]\s+/;
      const list = el(ordered ? 'ol' : 'ul');
      while (i < lines.length && item.test(lines[i])) {
        let body = lines[i++].replace(item, '');
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) body += '\n' + lines[i++].trim();
        list.append(el('li', '', ...inline(body)));
      }
      frag.append(list);
    } else {
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*>|\s*([-*+]|\d+[.)])\s+|\s*\|.*\|\s*$)/.test(lines[i])) para.push(lines[i++]);
      if (!para.length) para.push(lines[i++]);      // a lone "|" line that is not a table
      frag.append(el('p', '', ...inline(para.join('\n'))));
    }
  }
  return frag;
}

const render = (text) => {
  const frag = document.createDocumentFragment();
  text.split(/```[\w-]*\n?/).forEach((part, i) => {
    if (i % 2) {
      const pre = document.createElement('pre'); pre.textContent = part.replace(/\n$/, '');
      const btn = document.createElement('button');
      btn.className = 'btn insert'; btn.textContent = 'Insert at cursor';
      btn.onclick = () => { cm.replaceSelection(pre.textContent); cm.focus(); };
      frag.append(pre, btn);
    } else if (part.trim()) {
      frag.append(markdown(part));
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
  note.textContent = 'Type / for Claude Code commands. Unless Agent is ticked it has no tools and cannot change files on its own.';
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
function showContext({ chars = 0, sent = [], unchanged = [], files = 0, cost, model }) {
  const kb = chars >= 1000 ? `${(chars / 1000).toFixed(1)}k` : `${chars}`;
  const bits = [`${files} file${files === 1 ? '' : 's'}`, `${kb} sent`];
  if (unchanged.length) bits.push(`${unchanged.length} unchanged`);
  if (cost) bits.push(`$${cost.toFixed(cost < 0.1 ? 3 : 2)}`);
  const el = $('ctxReadout');
  el.textContent = bits.join(' · ');
  el.title = [sent.length ? `Sent: ${sent.join(', ')}` : 'Nothing resent',
    unchanged.length ? `Unchanged, not resent: ${unchanged.join(', ')}` : '',
    model ? `Model: ${model}` : ''].filter(Boolean).join('\n');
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

/* ── Claude Code: sessions, commands, model, agent ── */
const pref = (k, v) => { try { return v === undefined ? localStorage.getItem(k) || '' : localStorage.setItem(k, v); } catch { return ''; } };
$('aiModel').value = pref('aiModel');
// Each alias is labelled with the exact version this machine's CLI resolves it to.
let modelsAsked = false;
async function loadModels() {
  if (modelsAsked) return;
  modelsAsked = true;
  const { models = [] } = await api('GET', '/api/claude/models').catch(() => ({}));
  if (!models.length) { modelsAsked = false; return; }
  const sel = $('aiModel'), keep = pref('aiModel');
  sel.textContent = '';
  for (const m of models) {
    const o = el('option', '', m.alias ? m.id : `default · ${m.id}`);
    o.value = m.alias;
    sel.append(o);
  }
  sel.value = models.some(m => m.alias === keep) ? keep : '';
}
$('aiAgent').checked = pref('aiAgent') === '1';
$('aiModel').onchange = (e) => pref('aiModel', e.target.value);
$('aiAgent').onchange = (e) => pref('aiAgent', e.target.checked ? '1' : '');

async function importSession(id) {
  try {
    const { turns } = await api('POST', '/api/claude/import', { id });
    resetChat = false; $('ctxReadout').textContent = '';
    await restoreChat();
    setStatus(`continuing a Claude Code conversation (${turns.length} messages)`, 'ok');
  } catch (e) { setStatus(e.message, 'err'); }
}

async function sessionMenu() {
  const r = $('chatHistory').getBoundingClientRect();
  showMenu(r.left, r.bottom + 4, [['Reading Claude Code sessions…', () => {}, 'muted']]);
  const { sessions } = await api('GET', '/api/claude/sessions').catch(() => ({ sessions: [] }));
  const day = (at) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  showMenu(r.left, r.bottom + 4, sessions.length
    ? sessions.slice(0, 15).map(s => [`${s.title.slice(0, 44) || 'Untitled'} · ${s.turns} msgs · ${day(s.at)}`, () => importSession(s.id)])
    : [['No Claude Code sessions for this folder', () => {}, 'muted']]);
}
$('chatHistory').onclick = (e) => { e.stopPropagation(); sessionMenu(); };

// Handled here; anything else starting with / goes to the CLI as a Claude Code command.
const LOCAL_CMDS = {
  clear: ['start a new conversation', () => $('clearChat').click()],
  resume: ['continue a Claude Code conversation from this folder', () => sessionMenu()],
  model: ['pick the model by alias or exact version', (arg) => {
    const m = arg === 'default' ? '' : arg;
    // Accepts the alias or the exact version: "/model opus" and "/model claude-opus-5" both work.
    const opt = [...$('aiModel').options].find(o => o.value === m || o.textContent === m);
    if (!opt) return bubble('bot', `Models: ${[...$('aiModel').options].map(o => o.value ? `${o.value} (${o.textContent})` : o.textContent).join(', ')}.`);
    $('aiModel').value = opt.value; pref('aiModel', opt.value); bubble('bot', `Model: ${opt.textContent}.`);
  }],
  agent: ['let Claude edit files itself: on · off', (arg) => {
    const on = arg ? arg === 'on' : !$('aiAgent').checked;
    $('aiAgent').checked = on; pref('aiAgent', on ? '1' : '');
    bubble('bot', on ? 'Agent on: Claude can read and edit project files. Each turn is snapshotted to History first.'
                     : 'Agent off: Claude has no tools.');
  }],
};

let cliCmds = null, slashAt = 0;
function slashMenu() {
  const box = $('slash'), m = $('prompt').value.match(/^\/([\w:-]*)$/);
  if (!m) { box.hidden = true; return; }
  if (!cliCmds) {                          // one CLI launch, then cached for the session
    cliCmds = [];
    api('GET', '/api/claude/commands').then(r => { cliCmds = r.commands || []; slashMenu(); }).catch(() => {});
  }
  const all = [...Object.entries(LOCAL_CMDS).map(([k, v]) => [k, v[0]]),
    ...cliCmds.filter(c => !LOCAL_CMDS[c]).map(c => [c, ''])];
  const q = m[1].toLowerCase();
  const hits = [...all.filter(([k]) => k.toLowerCase().startsWith(q)),
    ...all.filter(([k]) => !k.toLowerCase().startsWith(q) && k.toLowerCase().includes(q))].slice(0, 30);
  box.textContent = '';
  slashAt = Math.min(slashAt, Math.max(hits.length - 1, 0));
  hits.forEach(([k, hint], i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('role', 'option'); b.dataset.cmd = k;
    b.className = i === slashAt ? 'on' : '';
    b.textContent = `/${k}`;
    if (hint) { const s = document.createElement('span'); s.textContent = hint; b.append(s); }
    b.onclick = () => { $('prompt').value = `/${k} `; box.hidden = true; $('prompt').focus(); };
    box.append(b);
  });
  box.hidden = !hits.length;
  box.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
}
$('prompt').oninput = () => { slashAt = 0; slashMenu(); };

let aborter = null;      // set while a reply is streaming; Send becomes Stop

$('ask').onsubmit = async (e) => {
  e.preventDefault();
  if (aborter) return aborter.abort();
  const prompt = $('prompt').value.trim();
  if (!prompt) return;
  $('prompt').value = ''; $('slash').hidden = true;
  const local = prompt.match(/^\/(\w+)\s*(.*)$/);
  if (local && LOCAL_CMDS[local[1]]) return LOCAL_CMDS[local[1]][1](local[2].trim().toLowerCase());
  bubble('me', prompt);
  const out = bubble('bot streaming', '');
  const chatBox = $('chat');
  const agent = $('aiAgent').checked;
  aborter = new AbortController(); $('askSend').textContent = 'Stop';
  let text = '';

  try {
    if (state.dirty) await save();          // the server reads the project from disk
    const r = await fetch('/api/ai/stream', {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: aborter.signal,
      body: JSON.stringify({ prompt, file: state.file, selection: cm.getSelection(),
        mode: 'chat', reset: resetChat, agent, model: $('aiModel').value }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
    resetChat = false;

    // SSE frames are separated by a blank line; a chunk can split one in half.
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
        if (ev === 'delta') {
          text += payload;
          out.textContent = text;                    // cheap while streaming
          chatBox.scrollTop = 1e9;
        } else if (ev === 'tool') {
          const t = document.createElement('div');
          t.className = 'msg tool'; t.textContent = `${payload.name} ${payload.target}`.trim();
          out.before(t);
        } else if (ev === 'error') { failed = payload; }
        else if (ev === 'done') { text = payload.text || text; showContext(payload); }
      }
    }
    out.className = 'msg bot';
    if (failed) out.textContent = '⚠ ' + failed;
    else { out.textContent = ''; out.append(render(text)); }   // re-render with code blocks
  } catch (err) {
    out.className = 'msg bot';
    if (err.name === 'AbortError') { out.textContent = ''; out.append(render(text), el('p', 'note', '⏹ stopped')); }
    else out.textContent = '⚠ ' + err.message;
  }
  aborter = null; $('askSend').textContent = 'Send';
  if (agent) { loadFiles(); loadIndex(); }   // open files reload through the watcher
  chatBox.scrollTop = 1e9;
};

$('prompt').onkeydown = (e) => {
  const box = $('slash');
  if (!box.hidden) {
    const n = box.children.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); slashAt = (slashAt + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; return slashMenu();
    }
    const typed = $('prompt').value.trim() === `/${box.children[slashAt]?.dataset.cmd}`;
    if (e.key === 'Tab' || (e.key === 'Enter' && !typed)) { e.preventDefault(); return box.children[slashAt]?.click(); }
    if (e.key === 'Escape') { e.stopPropagation(); box.hidden = true; return; }
  }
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
    attempts: [], at: -1, streaming: false, done: null });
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

// kedit.done, when set, hears how the edit ended: true accepted, false discarded.
function closeKbar() {
  const done = kedit.done;
  kedit.done = null;
  kedit.open = false;
  kedit.streaming = false;
  clearGhost();
  $('kbar').hidden = true;
  cm.focus();
  done?.(false);
}

function acceptKedit() {
  const text = kedit.attempts[kedit.at];
  if (text == null) return;
  const { from, to } = kedit;
  const label = kedit.label || 'edit';
  const done = kedit.done;
  kedit.done = null;                      // reported after the edit lands, not before
  closeKbar();
  (async () => {
    await save();
    await api('POST', '/api/snapshot', { label: `before: ${label}` }).catch(() => {});
    cm.replaceRange(text, from, to);        // one undo step
    await save();
    await api('POST', '/api/snapshot', { label }).catch(() => {});
    setStatus('Applied — ⌘Z to undo', 'ok');
    done?.(true);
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
  if (e.key === 'Escape') {
    e.preventDefault();
    if (e.shiftKey) kedit.done = null;      // ⇧Esc also stops a run through comments
    closeKbar();
  }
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

/* ══ upload files ═══════════════════════════════════════════════ */
async function uploadFiles(files) {
  let done = 0;
  for (const file of files) {
    if (state.files.includes(file.name) && !window.confirm(`Replace ${file.name}?`)) continue;
    setStatus(`uploading ${file.name}…`, 'busy');
    try {
      const r = await fetch(`/api/upload?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      done++;
    } catch (err) { setStatus(`${file.name}: ${err.message}`, 'err'); return loadFiles(); }
  }
  if (done) setStatus(`uploaded ${done} file${done > 1 ? 's' : ''}`, 'ok');
  loadFiles(); loadIndex();
}
$('uploadBtn').onclick = () => $('uploadInput').click();
$('uploadInput').onchange = (e) => { uploadFiles([...e.target.files]); e.target.value = ''; };
$('tree').ondragover = (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); };
$('tree').ondrop = (e) => { e.preventDefault(); uploadFiles([...e.dataTransfer.files]); };

/* ══ wiring ═════════════════════════════════════════════════════ */
let saveTimer, autoTimer;
cm.on('scroll', () => {
  const i = cm.getScrollInfo();
  markAxis(scrollFraction(i.top, i.height, i.clientHeight));
});
const scrollFraction = (top, total, visible) => (total > visible ? top / (total - visible) : 0);

cm.on('change', (_, chg) => {
  // setValue drops every mark, so comments are re-anchored whenever a document loads.
  if (chg.origin === 'setValue') queueMicrotask(markComments);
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
  'Cmd-Alt-M': () => startComment(), 'Ctrl-Alt-M': () => startComment(),
  'Shift-Cmd-F': () => openSearch(), 'Shift-Ctrl-F': () => openSearch(),
  'Cmd-F': 'find', 'Cmd-Alt-F': 'replace', 'Cmd-G': 'findNext', 'Shift-Cmd-G': 'findPrev',
  'Cmd-L': 'jumpToLine', 'Ctrl-L': 'jumpToLine',
});

document.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); openSearch(); return; }
  // ⌘⌥M in the editor is CodeMirror's; anywhere else it comments on a PDF selection.
  if (mod && e.altKey && e.code === 'KeyM' && !cm.hasFocus()) { e.preventDefault(); commentFromPdf(); return; }
  const typing = cm.hasFocus() || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  if (e.altKey && e.key === 'ArrowLeft' && !typing && view.back.length) { e.preventDefault(); $('pdfBack').click(); }
  if (mod && !e.shiftKey && e.key === 'f') {
    e.preventDefault();
    // Focus decides which pane gets searched.
    if (cm.hasFocus()) cm.execCommand('find');
    else { $('pdfFind').focus(); $('pdfFind').select(); }
  }
  if (mod && e.altKey && e.key === 'f') { e.preventDefault(); cm.execCommand('replace'); }
  if (mod && e.key === 'g') { e.preventDefault(); cm.execCommand(e.shiftKey ? 'findPrev' : 'findNext'); }
  // ⌘W belongs to the browser; ⌥W types ∑ on a Mac, hence e.code.
  if (e.altKey && !mod && e.code === 'KeyW') { e.preventDefault(); closeFile(); }
  if (mod && e.key === 'b') { e.preventDefault(); $('toggleFiles').click(); }
  if (mod && e.key === 's') { e.preventDefault(); compile(); }
  if (mod && e.key === 'k') { e.preventDefault(); openKbar(); }
  if (mod && e.shiftKey && e.key === 'Enter') { e.preventDefault(); findInPdf(); }
  if (e.key === 'Escape') { $('ctxMenu').hidden = true; $('tip').hidden = true; }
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
  if (showing) loadModels();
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
    await openFile(r.name); loadIndex();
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

/* ══ context menus ══════════════════════════════════════════════ */
// items: [label, action, className?] rows; null draws a divider.
function showMenu(x, y, items) {
  const menu = $('ctxMenu');
  menu.textContent = '';
  for (const it of items) {
    if (!it) { if (menu.lastChild && menu.lastChild.tagName !== 'HR') menu.append(document.createElement('hr')); continue; }
    const [label, fn, cls] = it;
    const b = document.createElement('button');
    b.setAttribute('role', 'menuitem');
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = () => { menu.hidden = true; fn(); };
    menu.append(b);
  }
  if (menu.lastChild?.tagName === 'HR') menu.lastChild.remove();
  menu.hidden = false;
  // Keep it on screen near the right and bottom edges.
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, innerWidth - r.width - 6)}px`;
  menu.style.top = `${Math.min(y, innerHeight - r.height - 6)}px`;
  menu.querySelector('button')?.focus();
}
addEventListener('mousedown', (e) => { if (!$('ctxMenu').contains(e.target)) $('ctxMenu').hidden = true; });

// Right-click in the source: spelling fixes, label rename, comment. Anything else
// keeps the browser's own menu, so copy and paste still work as usual.
cm.getWrapperElement().addEventListener('contextmenu', async (e) => {
  const pos = cm.coordsChar({ left: e.clientX, top: e.clientY });
  const word = cm.findWordAt(pos);
  const text = cm.getRange(word.anchor, word.head).trim();
  const misspelt = text && state.bad.has(text.toLowerCase());
  const key = keyAt(pos);
  const label = key && key.kind !== 'cite' ? key.key : null;
  if (!misspelt && !label && !cm.somethingSelected()) return;
  e.preventDefault();

  const items = [];
  if (misspelt) {
    const { suggestions = [] } = await api('POST', '/api/spell/suggest', { word: text }).catch(() => ({}));
    for (const s of suggestions) items.push([s, () => cm.replaceRange(s, word.anchor, word.head), 'strong']);
    if (!suggestions.length) items.push(['No suggestions', () => {}, 'muted']);
    items.push([`Add “${text}” to dictionary`, async () => {
      await api('POST', '/api/spell/add', { word: text });
      const w = text.toLowerCase();
      spellBad.delete(w); spellGood.add(w);
      state.bad.delete(w);
      checkSpelling();
    }], null);
  }
  if (label) items.push([`Rename label “${label}”…`, () => renameLabelFlow(label)]);
  if (cm.somethingSelected()) items.push(['Comment on selection  ⌘⌥M', () => startComment()]);
  showMenu(e.clientX, e.clientY, items);
});

/* ══ hover cards: citations, references, comments ═══════════════ */
const KEY_RES = [
  ['cite', /\\[a-zA-Z]*cite[a-zA-Z]*\*?(?:\s*\[[^\]]*\]){0,2}\s*\{([^}]*)\}/g],
  ['ref', /\\[a-zA-Z]*ref\*?\{([^}]*)\}/g],
  ['label', /\\label\{([^}]*)\}/g],
];

// Which \cite / \ref / \label key, if any, sits under this position.
function keyAt(pos) {
  const line = cm.getLine(pos.line) || '';
  for (const [kind, re] of KEY_RES) {
    for (const m of line.matchAll(re)) {
      let at = m.index + m[0].length - 1 - m[1].length;       // first char inside the braces
      if (pos.ch < at || pos.ch > at + m[1].length) continue;
      for (const part of m[1].split(',')) {
        if (pos.ch <= at + part.length && part.trim()) return { kind, key: part.trim() };
        at += part.length + 1;
      }
    }
  }
  return null;
}

function tipFor(pos) {
  const note = cm.findMarksAt(pos).find(m => m.noteId);
  const c = note && notes.list.find(x => x.id === note.noteId);
  if (c) return [['b', 'Comment'], ['p', c.text]];
  const k = keyAt(pos);
  if (!k) return null;
  const ix = state.index, where = (x) => `${x.file}:${x.line}`;
  if (k.kind === 'cite') {
    const b = ix.bib.find(x => x.key === k.key);
    if (!b) return [['b', k.key], ['p.warn', 'Not in any bibliography']];
    return [['b', [b.author, b.year].filter(Boolean).join(' · ') || k.key],
            ['p', b.title || b.type], ['span', where(b)]];
  }
  const defs = ix.labels.filter(x => x.key === k.key);
  if (k.kind === 'label') {
    const n = ix.refs.filter(x => x.key === k.key).length;
    return [['b', k.key], [n ? 'p' : 'p.warn', n ? `Referenced ${n} time${n > 1 ? 's' : ''}` : 'Never referenced']];
  }
  if (!defs.length) return [['b', k.key], ['p.warn', 'No \\label with this name']];
  return [['b', k.key], ['p', defs[0].desc], ['span', defs.map(where).join(', ')],
          ...(defs.length > 1 ? [['p.warn', `Defined ${defs.length} times`]] : [])];
}

let tipTimer;
cm.getWrapperElement().addEventListener('mousemove', (e) => {
  clearTimeout(tipTimer);
  const { clientX: x, clientY: y } = e;
  tipTimer = setTimeout(() => {
    const pos = cm.coordsChar({ left: x, top: y });
    const rows = tipFor(pos);
    const tip = $('tip');
    if (!rows) { tip.hidden = true; return; }
    tip.textContent = '';
    for (const [tag, text] of rows) {
      const [name, cls] = tag.split('.');
      const el = document.createElement(name);
      if (cls) el.className = cls;
      el.textContent = text;
      tip.append(el);
    }
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    tip.style.left = `${Math.min(x + 12, innerWidth - r.width - 8)}px`;
    tip.style.top = `${y + 18 + r.height > innerHeight ? y - r.height - 10 : y + 18}px`;
  }, 280);
});
cm.getWrapperElement().addEventListener('mouseleave', () => { clearTimeout(tipTimer); $('tip').hidden = true; });
cm.on('keydown', () => { $('tip').hidden = true; });

/* ══ label rename ═══════════════════════════════════════════════ */
// Every file is rewritten on the server. A dry run first, so the author sees how far
// it reaches before anything changes, and snapshots on both sides make it undoable.
async function renameLabelFlow(from) {
  const to = window.prompt(`Rename label “${from}” to`, from)?.trim();
  if (!to || to === from) return;
  try {
    if (state.dirty) await save();
    const { changes } = await api('POST', '/api/labels/rename', { from, to, dry: true });
    const n = changes.reduce((s, c) => s + c.count, 0);
    if (!n) return setStatus(`no “${from}” found`, 'err');
    const list = changes.map(c => `  ${c.file} (${c.count})`).join('\n');
    if (!window.confirm(`Rename “${from}” → “${to}” in ${n} place${n > 1 ? 's' : ''}?\n\n${list}`)) return;
    await api('POST', '/api/labels/rename', { from, to });
    if (changes.some(c => c.file === state.file)) await reloadFromDisk();
    loadIndex();
    setStatus(`renamed ${from} → ${to} (${n})`, 'ok');
  } catch (err) { setStatus(err.message, 'err'); }
}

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
    const files = tab.dataset.tab === 'files', searching = files && !!$('projSearch').value;
    $('searchWrap').hidden = !files;
    $('tree').hidden = !files || searching;
    $('searchResults').hidden = !searching;
    $('outline').hidden = tab.dataset.tab !== 'outline';
    $('history').hidden = tab.dataset.tab !== 'history';
    $('notes').hidden = tab.dataset.tab !== 'notes';
    if (tab.dataset.tab === 'history') loadHistory();
    if (tab.dataset.tab === 'outline') { refreshMeta(); loadWords(); }
    if (tab.dataset.tab === 'notes') renderNotes();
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

/* ══ move, rename, delete ═══════════════════════════════════════ */
// The status line can carry one action, for undo.
function statusAction(text, label, fn) {
  setStatus(text, 'ok');
  const b = document.createElement('button');
  b.className = 'btn bare undo'; b.textContent = label;
  b.onclick = () => { b.remove(); fn(); };
  $('status').append(' ', b);
}

async function afterMove(from, to) {
  const moved = (p) => (p === from ? to : p.startsWith(from + '/') ? to + p.slice(from.length) : p);
  state.open = state.open.map(moved);
  const st = await api('GET', '/api/state');
  state.root = st.root; showRoot(st.root);
  state.dirty = false;                    // saved before the move; nothing is lost
  await openFile(moved(state.file));      // also picks up any \input the server rewrote
  loadIndex(); loadComments();
}

async function moveFlow(from) {
  const to = window.prompt('Rename or move — a folder in the path moves it', from)?.trim();
  if (!to || to === from) return;
  try {
    if (state.dirty) await save();
    const r = await api('POST', '/api/rename', { from, to });
    await afterMove(from, r.name);
    const n = r.changed.length;
    setStatus(`moved → ${r.name}${n ? ` · updated references in ${n} file${n > 1 ? 's' : ''}` : ''}`, 'ok');
  } catch (err) { setStatus(err.message, 'err'); }
}

async function deleteFlow(name) {
  try {
    if (state.dirty) await save();
    const { tracked } = await api('POST', '/api/delete', { name, dry: true });
    const warn = tracked ? 'It can be undone from the status bar, and stays in history.'
                         : 'It is not in version history, so this cannot be undone.';
    if (!window.confirm(`Delete ${name}?\n\n${warn}`)) return;
    const { rev } = await api('POST', '/api/delete', { name });
    state.open = state.open.filter(n => n !== name);
    if (state.file === name) { state.dirty = false; await openFile(state.root !== name ? state.root : state.files.find(f => f !== name && f.endsWith('.tex')) || state.root); }
    await loadFiles(); loadIndex(); loadComments();
    if (rev) {
      statusAction(`deleted ${name}`, 'Undo', async () => {
        await api('POST', '/api/history/restore', { rev, file: name });
        await openFile(name); loadIndex();
        setStatus(`restored ${name}`, 'ok');
      });
    } else setStatus(`deleted ${name}`, 'ok');
  } catch (err) { setStatus(err.message, 'err'); }
}

async function makeRoot(name) {
  const { root } = await api('POST', '/api/root', { name });
  state.root = root; showRoot(root); renderTree(state.files);
  setStatus(`root → ${root}`, 'ok');
  compile();
}

/* ══ search the whole project ═══════════════════════════════════ */
function openSearch() {
  if ($('side').hidden) $('toggleFiles').click();
  document.querySelector('.side-tab[data-tab="files"]').click();
  const q = cm.somethingSelected() && !cm.getSelection().includes('\n') ? cm.getSelection() : null;
  if (q) { $('projSearch').value = q; runSearch(); }
  $('projSearch').focus(); $('projSearch').select();
}

let searchTimer, searchGen = 0;
async function runSearch() {
  const q = $('projSearch').value, gen = ++searchGen;
  const box = $('searchResults');
  $('tree').hidden = !!q; box.hidden = !q;
  if (!q) { $('projSearchCount').textContent = ''; return; }
  if (state.dirty) await save();          // the server searches what is on disk
  const { hits } = await api('GET', `/api/search?q=${encodeURIComponent(q)}`);
  if (gen !== searchGen) return;          // a newer keystroke already won
  $('projSearchCount').textContent = hits.length >= 300 ? '300+' : String(hits.length);
  box.textContent = '';
  if (!hits.length) {
    const note = document.createElement('div');
    note.className = 'empty-note'; note.textContent = 'No matches.';
    return box.append(note);
  }
  let file = null;
  for (const h of hits) {
    if (h.file !== file) {
      file = h.file;
      const head = document.createElement('div');
      head.className = 'hit-file'; head.textContent = file;
      box.append(head);
    }
    const b = document.createElement('button');
    b.className = 'hit';
    const ln = document.createElement('b'); ln.textContent = h.line;
    const text = document.createElement('span');
    const lead = Math.max(0, h.col - 24);         // keep the match in view in a narrow pane
    const mark = document.createElement('mark'); mark.textContent = h.text.slice(h.col, h.col + q.length);
    text.append((lead ? '…' : '') + h.text.slice(lead, h.col).trimStart(), mark, h.text.slice(h.col + q.length));
    b.append(ln, text);
    b.title = `${h.file}:${h.line}`;
    b.onclick = () => goToHit(h, q.length);
    box.append(b);
  }
}

async function goToHit(h, len) {
  if (h.file !== state.file) await openFile(h.file);
  const from = { line: h.line - 1, ch: h.col }, to = { line: h.line - 1, ch: h.col + len };
  cm.setSelection(from, to);
  cm.scrollIntoView({ from, to }, 160);
  cm.focus();
}

$('projSearch').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 200); };
$('projSearch').onkeydown = (e) => {
  if (e.key === 'Enter') { e.preventDefault(); $('searchResults').querySelector('.hit')?.click(); }
  if (e.key === 'Escape') { e.preventDefault(); $('projSearch').value = ''; runSearch(); cm.focus(); }
};

/* ══ comments ═══════════════════════════════════════════════════ */
// Kept beside the source in .aether-comments.json, never in it: a comment must not
// change what compiles. Anchored by the quoted text, re-found near its last line.
const notes = { list: [], marks: [], showResolved: false };
let draft = null;

async function loadComments() {
  try { notes.list = (await api('GET', '/api/comments')).comments; } catch { notes.list = []; }
  markComments(); renderNotes(); placePdfMarks();
}

async function commentsApi(payload) {
  notes.list = (await api('POST', '/api/comments', payload)).comments;
  markComments(); renderNotes(); placePdfMarks();
}

// The occurrence of the quote nearest where the comment was last seen.
function locate(c) {
  if (!c.quote) return null;
  const text = cm.getValue();
  let best = null;
  for (let at = text.indexOf(c.quote); at >= 0; at = text.indexOf(c.quote, at + 1)) {
    const from = cm.posFromIndex(at);
    if (!best || Math.abs(from.line + 1 - c.line) < Math.abs(best.line + 1 - c.line)) best = from;
  }
  return best && { from: best, to: cm.posFromIndex(cm.indexFromPos(best) + c.quote.length) };
}

function markComments() {
  notes.marks.forEach(m => m.clear());
  notes.marks = [];
  for (const c of notes.list) {
    if (c.resolved || c.file !== state.file) continue;
    const r = locate(c);
    if (!r) continue;
    const m = cm.markText(r.from, r.to, { className: 'cm-annot' });
    m.noteId = c.id;
    notes.marks.push(m);
  }
  renderNotes();
}

// CodeMirror moves the marks as the author types; record where they ended up.
function syncAnchors() {
  const update = [];
  for (const m of notes.marks) {
    const r = m.find(), c = notes.list.find(x => x.id === m.noteId);
    if (!r || !c) continue;
    const quote = cm.getRange(r.from, r.to), line = r.from.line + 1;
    if (quote !== c.quote || line !== c.line) { update.push({ id: c.id, quote, line }); Object.assign(c, { quote, line }); }
  }
  return update.length ? api('POST', '/api/comments', { update }).catch(() => {}) : null;
}

function startComment() {
  if (!cm.somethingSelected()) return setStatus('select the text to comment on', 'err');
  draft?.close();
  const from = cm.getCursor('from'), to = cm.getCursor('to');
  const mark = cm.markText(from, to, { className: 'cm-annot pending' });

  const form = document.createElement('form');
  form.className = 'note-draft';
  const ta = document.createElement('textarea');
  ta.rows = 2; ta.placeholder = 'Comment…  ↵ save · ⇧↵ newline · Esc cancel';
  ta.setAttribute('aria-label', 'Comment');
  const row = document.createElement('div');
  row.className = 'row';
  const cancel = document.createElement('button');
  cancel.type = 'button'; cancel.className = 'btn'; cancel.textContent = 'Cancel';
  const ok = document.createElement('button');
  ok.type = 'submit'; ok.className = 'btn go'; ok.textContent = 'Comment';
  row.append(cancel, ok);
  form.append(ta, row);
  const widget = cm.addLineWidget(to.line, form, { coverGutter: false });

  const close = () => { widget.clear(); mark.clear(); draft = null; cm.focus(); };
  draft = { close };
  cancel.onclick = close;
  ta.onkeydown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const text = ta.value.trim();
    const r = mark.find();
    close();
    if (!text || !r) return;
    try {
      await commentsApi({ add: { file: state.file, line: r.from.line + 1, quote: cm.getRange(r.from, r.to), text } });
      setStatus('comment added', 'ok');
    } catch (err) { setStatus(err.message, 'err'); }
  };
  ta.focus();
}

async function gotoComment(c) {
  if (c.file !== state.file) await openFile(c.file);
  const m = notes.marks.find(x => x.noteId === c.id)?.find();
  const from = m ? m.from : { line: Math.min(c.line - 1, cm.lastLine()), ch: 0 };
  if (m) cm.setSelection(m.from, m.to); else cm.setCursor(from);
  cm.scrollIntoView(from, 160);
  cm.focus();
}

// Each comment becomes a ⌘K request over the lines it sits on. Nothing lands without
// the usual accept; accepting resolves the comment and moves on to the next.
function addressComments(list) {
  const queue = list.slice(), total = queue.length;
  const next = async () => {
    const c = queue.shift();
    if (!c) return total > 1 && setStatus('reached the last comment', 'ok');
    await gotoComment(c);
    const m = notes.marks.find(x => x.noteId === c.id)?.find();
    const first = m ? m.from.line : Math.min(c.line - 1, cm.lastLine());
    const last = m ? m.to.line : first;
    const from = { line: first, ch: 0 }, to = { line: last, ch: cm.getLine(last).length };
    cm.setSelection(from, to);
    openKbar({ from, to });
    kedit.done = (accepted) => {
      if (accepted) commentsApi({ update: { id: c.id, resolved: true } }).catch(() => {});
      next();
    };
    if (total > 1) setStatus(`comment ${total - queue.length} of ${total} · ↵ accepts · Esc skips · ⇧Esc stops`, 'busy');
    $('kprompt').value = `Address this review comment on “${c.quote}”: ${c.text}`;
    $('kform').requestSubmit();
  };
  next();
}

function noteCard(c) {
  const card = document.createElement('div');
  const detached = c.file === state.file && !c.resolved && !notes.marks.some(m => m.noteId === c.id);
  card.className = 'note' + (c.resolved ? ' resolved' : '') + (detached ? ' detached' : '');
  const loc = document.createElement('button');
  loc.className = 'note-loc';
  loc.textContent = `${c.file.split('/').pop()}:${c.line}${detached ? ' · text changed' : ''}`;
  loc.title = `${c.file}:${c.line}`;
  loc.onclick = () => gotoComment(c);
  const q = document.createElement('blockquote'); q.textContent = c.quote;
  const p = document.createElement('p'); p.textContent = c.text;
  const acts = document.createElement('div');
  acts.className = 'note-acts';
  const act = (label, fn) => {
    const b = document.createElement('button');
    b.className = 'btn bare'; b.textContent = label; b.onclick = fn;
    acts.append(b);
  };
  if (!c.resolved) act('Ask Claude', () => addressComments([c]));
  act(c.resolved ? 'Reopen' : 'Resolve', () => commentsApi({ update: { id: c.id, resolved: !c.resolved } }));
  act('Delete', () => window.confirm('Delete this comment?') && commentsApi({ remove: c.id }));
  card.append(loc, q, p, acts);
  return card;
}

function renderNotes() {
  const open = notes.list.filter(c => !c.resolved), done = notes.list.filter(c => c.resolved);
  $('notesCount').textContent = open.length || '';
  const box = $('notes');
  if (box.hidden) return;
  box.textContent = '';
  const byPlace = (a, b) => a.file.localeCompare(b.file) || a.line - b.line;
  if (open.length) {
    const all = document.createElement('button');
    all.className = 'btn note-all';
    all.append(icon('ai'), ` Address ${open.length > 1 ? `all ${open.length}` : 'it'} with Claude`);
    all.title = 'One ⌘K proposal per comment. Accepting resolves it; Esc skips; ⇧Esc stops.';
    all.onclick = () => addressComments(open.slice().sort(byPlace));
    box.append(all);
  }
  for (const c of open.sort(byPlace)) box.append(noteCard(c));
  if (!open.length) {
    const note = document.createElement('div');
    note.className = 'empty-note';
    note.textContent = 'No open comments. Select text and press ⌘⌥M.';
    box.append(note);
  }
  if (done.length) {
    const t = document.createElement('button');
    t.className = 'btn bare note-toggle';
    t.textContent = `${notes.showResolved ? 'Hide' : 'Show'} ${done.length} resolved`;
    t.onclick = () => { notes.showResolved = !notes.showResolved; renderNotes(); };
    box.append(t);
    if (notes.showResolved) for (const c of done.sort(byPlace)) box.append(noteCard(c));
  }
}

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

async function switchProject(path, create = false) {
  closeModal('projects');
  setStatus('Opening…', 'busy');
  try {
    const { root } = await api('POST', '/api/project', { path, create });
    state.pdf = null; state.open = []; state.bad = new Set(); state.log = null; state.words = null;
    view.back = []; showBack(); view.marks = []; collapsed.clear();
    $('projSearch').value = ''; runSearch();
    $('pdfview').textContent = '';
    chatEmptyState();
    $('chat').textContent = '';        // the project's own conversation loads with it
    $('ctxReadout').textContent = '';
    await loadState();
    await restoreChat();
    await openFile(root);
    await Promise.all([loadIndex(), loadComments(), compile()]);
  } catch (e) { setStatus(e.message, 'err'); }
}

$('project').onclick = async () => {
  await loadState();
  openModal('projects');
  $('projectPath').value = ''; $('projectPath').focus();
};
$('projectCancel').onclick = () => closeModal('projects');
const browseProject = async () => {
  try {
    const { path } = await api('POST', '/api/pick-folder');
    if (path) switchProject(path);
  } catch (e) { setStatus(e.message, 'err'); }
};
$('projectBrowse').onclick = browseProject;
$('projOpen').onclick = browseProject;
$('projNew').onclick = () => {
  const path = window.prompt('New project — folder to create', '~/Documents/new-paper')?.trim();
  if (path) switchProject(path, true);
};
$('projUpload').onclick = () => $('uploadInput').click();
$('projReveal').onclick = () => api('POST', '/api/reveal').catch(e => setStatus(e.message, 'err'));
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
  .then(() => Promise.all([loadIndex(), loadComments(), compile()]));
