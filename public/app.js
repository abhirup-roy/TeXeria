/* TeXeria — local LaTeX editor front-end. No build step, no framework. */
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
  marks: [], files: [], open: [], bad: new Set(), version: null, conflict: null, hints: [],
  index: { labels: [], refs: [], cites: [], bib: [], nociteAll: false, sections: [], macros: [] },
  log: null, showUnused: false, showBoxes: false, shellEscape: false, draft: false, pageTarget: null,
  git: { isRepo: false, branch: null, dirty: {} }, historyMode: 'history' };
const setStatus = (text, kind = '') => {
  $('status').textContent = text;
  $('status').style.color = kind === 'err' ? 'var(--warn)'
    : kind === 'ok' ? 'var(--ok)' : kind === 'busy' ? 'var(--live)' : '';
};

function showToast(text, kind = '', actionLabel = '', onAction = null) {
  const host = $('toasts');
  if (!host) return;
  const t = document.createElement('div');
  t.className = `toast ${kind}`.trim();
  const msg = document.createElement('span');
  msg.textContent = text;
  t.append(msg);
  const dismiss = () => {
    if (t.classList.contains('out')) return;
    t.classList.add('out');
    setTimeout(() => t.remove(), 200);
  };
  if (actionLabel && onAction) {
    const b = document.createElement('button');
    b.className = 'btn'; b.textContent = actionLabel;
    b.onclick = () => { dismiss(); onAction(); };
    t.append(b);
  }
  host.append(t);
  setTimeout(dismiss, actionLabel ? 5500 : 3400);
}

let dlgResolve = null;
function closeDialog(val) {
  if (!dlgResolve) return;
  const r = dlgResolve; dlgResolve = null;
  closeModal('dialog');
  r(val);
}
function openDialog({ title, message = '', input = false, value = '', placeholder = '', hint = '', okLabel = 'OK', danger = false }) {
  return new Promise((resolve) => {
    dlgResolve = resolve;
    $('dlgTitle').textContent = title;
    $('dlgMsg').textContent = message;
    $('dlgMsg').hidden = !message;
    $('dlgInput').hidden = !input;
    $('dlgInput').value = value;
    $('dlgInput').placeholder = placeholder;
    $('dlgHint').textContent = hint;
    $('dlgOk').textContent = okLabel;
    $('dlgOk').classList.toggle('danger', danger);
    openModal('dialog');
    if (input) { $('dlgInput').focus(); $('dlgInput').select(); }
    else $('dlgOk').focus();
  });
}
$('dlgForm').onsubmit = (e) => {
  e.preventDefault();
  closeDialog($('dlgInput').hidden ? true : $('dlgInput').value);
};
$('dlgCancel').onclick = () => closeDialog($('dlgInput').hidden ? false : null);
$('dialog').onclick = (e) => { if (e.target === $('dialog')) closeDialog($('dlgInput').hidden ? false : null); };

const isNativeFn = (fn) => typeof fn === 'function' && /\[native code\]/.test(String(fn));
const uiPrompt = (opts) => (!isNativeFn(window.prompt)
  ? Promise.resolve(window.prompt(opts.title, opts.value ?? ''))
  : openDialog({ ...opts, input: true }));
const uiConfirm = (opts) => (!isNativeFn(window.confirm)
  ? Promise.resolve(window.confirm(opts.message || opts.title))
  : openDialog({ ...opts, input: false }));

// The annunciator row: fixed cells that change state in place and never move.
const tile = (id, value, cls = '') => {
  $('t' + id).className = `tile ${cls}`;
  $('v' + id).textContent = value;
};

let buildTimer, buildStart, progressTimer;
function buildRunning(on) {
  clearInterval(buildTimer);
  clearTimeout(progressTimer);
  const bar = $('buildProgress');
  if (!on) {
    if (bar) {
      bar.classList.remove('active');
      bar.classList.add('done');
      progressTimer = setTimeout(() => bar.classList.remove('done'), 850);
    }
    return;
  }
  if (bar) { bar.classList.remove('done'); bar.classList.add('active'); }
  buildStart = performance.now();
  tile('Build', '0.0', 'lit');
  buildTimer = setInterval(() => {
    tile('Build', ((performance.now() - buildStart) / 1000).toFixed(1), 'lit');
  }, 100);
}

const cm = CodeMirror.fromTextArea($('code'), {
  mode: 'stex', lineNumbers: true, lineWrapping: true, autoCloseBrackets: true,
  styleActiveLine: true, indentUnit: 2, tabSize: 2, matchBrackets: true,
  foldGutter: true, gutters: ['CodeMirror-linenumbers', 'CodeMirror-foldgutter', 'diag'],
});

/* ══ math delimiters ════════════════════════════════════════════ */
// "$" writes its closing "$" and leaves the cursor between them; typed again at the
// closing one it steps over it; around a selection it wraps it. \( and \[ get \) and \].
// "\$" is a dollar sign and is left alone. Backspace in an empty pair takes both halves.
const around = (cm) => { const c = cm.getCursor(), l = cm.getLine(c.line); return [c, l.slice(0, c.ch), l.slice(c.ch)]; };
const escaped = (before) => /(^|[^\\])(\\\\)*\\$/.test(before);       // an odd run of backslashes
const mathKeys = {
  "'$'"(cm) {
    if (cm.somethingSelected()) return cm.replaceSelection(`$${cm.getSelection()}$`);
    const [c, before, after] = around(cm);
    if (escaped(before)) return CodeMirror.Pass;
    if (after[0] === '$') return cm.setCursor(c.line, c.ch + 1);
    if (/^[\w\\{]/.test(after)) return CodeMirror.Pass;                // opening math in front of text already there
    cm.replaceSelection('$$');
    cm.setCursor(c.line, c.ch + 1);
  },
  "'('": (cm) => mathKeys.open(cm, '(', ')'),
  "'['": (cm) => mathKeys.open(cm, '[', ']'),
  open(cm, open, close) {
    const [c, before] = around(cm);
    if (cm.somethingSelected() || !escaped(before)) return CodeMirror.Pass;   // plain brackets pair as before
    cm.replaceSelection(`${open}\\${close}`);
    cm.setCursor(c.line, c.ch + 1);
  },
  Backspace(cm) {
    const [c, before, after] = around(cm);
    if (cm.somethingSelected()) return CodeMirror.Pass;
    const n = before.endsWith('$') && after[0] === '$' && !escaped(before.slice(0, -1)) ? 1
      : (before.endsWith('\\(') && after.startsWith('\\)')) || (before.endsWith('\\[') && after.startsWith('\\]')) ? 2 : 0;
    if (!n) return CodeMirror.Pass;
    cm.replaceRange('', { line: c.line, ch: c.ch - n }, { line: c.line, ch: c.ch + n });
  },
};
cm.addKeyMap(mathKeys);                   // ahead of autoCloseBrackets, which would make \( into \()

/* ══ folding and \begin…\end matching ═══════════════════════════ */
const HEADS = ['part', 'chapter', 'section', 'subsection', 'subsubsection'];
const headLevel = (text) => {
  const m = text.match(/^\s*\\(part|chapter|section|subsection|subsubsection)\*?[[{]/);
  return m ? HEADS.indexOf(m[1]) : -1;
};

// From a \begin{name} at `pos`, the \end that closes it (dir 1); from an \end, the
// \begin it closes (dir -1). Nested environments of the same name are counted through.
function envPartner(pos, name, dir) {
  let depth = 0;
  for (let l = pos.line; l >= cm.firstLine() && l <= cm.lastLine(); l += dir) {
    const toks = [...cm.getLine(l).replace(/(^|[^\\])%.*$/, '$1').matchAll(/\\(begin|end)\{([^}]*)\}/g)]
      .filter(m => m[2] === name && (l !== pos.line || (dir > 0 ? m.index > pos.ch : m.index < pos.ch)));
    for (const m of dir > 0 ? toks : toks.reverse()) {
      depth += (m[1] === 'begin') === (dir > 0) ? 1 : -1;
      if (depth < 0) return { line: l, ch: m.index, len: m[0].length };
    }
  }
  return null;
}

// An environment folds to its \end; a heading folds to the next heading of its own
// rank or above, keeping the blank lines before it outside the fold.
CodeMirror.registerHelper('fold', 'stex', (cm, start) => {
  const text = cm.getLine(start.line), from = CodeMirror.Pos(start.line, text.length);
  const env = text.match(/\\begin\{([^}]*)\}/);
  if (env && env[1] !== 'document') {
    const end = envPartner({ line: start.line, ch: env.index }, env[1], 1);
    return end && end.line > start.line ? { from, to: CodeMirror.Pos(end.line, end.ch) } : undefined;
  }
  const level = headLevel(text);
  if (level < 0) return undefined;
  let last = start.line;
  for (let l = start.line + 1; l <= cm.lastLine(); l++) {
    const t = cm.getLine(l), h = headLevel(t);
    if ((h >= 0 && h <= level) || /\\end\{document\}|\\appendix\b|\\bibliography\{|\\printbibliography/.test(t)) break;
    if (t.trim()) last = l;
  }
  return last > start.line ? { from, to: CodeMirror.Pos(last, cm.getLine(last).length) } : undefined;
});

// With the cursor on a \begin or \end, light it and its partner.
let envMarks = [];
cm.on('cursorActivity', () => {
  envMarks.forEach(m => m.clear());
  envMarks = [];
  const cur = cm.getCursor();
  for (const m of cm.getLine(cur.line).matchAll(/\\(begin|end)\{([^}]*)\}/g)) {
    if (cur.ch < m.index || cur.ch > m.index + m[0].length) continue;
    const p = envPartner({ line: cur.line, ch: m.index }, m[2], m[1] === 'begin' ? 1 : -1);
    if (!p) return;
    for (const [line, ch, len] of [[cur.line, m.index, m[0].length], [p.line, p.ch, p.len]]) {
      envMarks.push(cm.markText({ line, ch }, { line, ch: ch + len }, { className: 'cm-env-match' }));
    }
    return;
  }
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
// Floats get the skeleton everyone types anyway; the cursor lands in its first empty {}.
const ENV_BODY = {
  figure: ['\\centering', '\\includegraphics[width=0.8\\linewidth]{}', '\\caption{}', '\\label{fig:}'],
  table: ['\\centering', '\\caption{}', '\\label{tab:}', '\\begin{tabular}{ll}', '  \\hline', '   &  \\\\',
    '  \\hline', '\\end{tabular}'],
};
const envCompletion = (name) => ({
  text: name, displayText: name,
  hint(cm, data, c) {
    const indent = cm.getLine(data.from.line).match(/^\s*/)[0];
    const body = ENV_BODY[c.text] || [''];
    // The closing brace autoCloseBrackets already typed is replaced, not doubled.
    const to = cm.getRange(data.to, { line: data.to.line, ch: data.to.ch + 1 }) === '}'
      ? { line: data.to.line, ch: data.to.ch + 1 } : data.to;
    cm.replaceRange(`${c.text}}\n${body.map(l => `${indent}  ${l}`).join('\n')}\n${indent}\\end{${c.text}}`, data.from, to);
    const slot = body.findIndex(l => l.includes('{}'));
    cm.setCursor(slot < 0 ? { line: data.from.line + 1, ch: indent.length + 2 }
      : { line: data.from.line + 1 + slot, ch: indent.length + 2 + body[slot].indexOf('{}') + 1 });
  },
});

const IMAGE = /\.(pdf|png|jpe?g|eps|svg)$/i;

function hints(cm) {
  const cur = cm.getCursor(), upto = cm.getLine(cur.line).slice(0, cur.ch);
  const prefix = (x, q) => x.toLowerCase().startsWith(q);
  const build = (pool, typed, wrap = (x) => x, test = prefix) => {
    const list = pool.filter(x => test(x, typed.toLowerCase())).slice(0, 40);
    return list.length ? { list: list.map(wrap), from: CodeMirror.Pos(cur.line, cur.ch - typed.length), to: cur } : null;
  };

  // Labels from this buffer (current even before a save) and from the rest of the project.
  let m = upto.match(/\\[a-zA-Z]*ref\{(?:[^}{]*,)?([^}{,]*)$/);
  if (m) return build([...new Set([...scan(/\\label\{([^}]+)\}/g), ...state.index.labels.map(l => l.key)])], m[1]);

  // By key, or by whatever you remember of it: an author, the year, a word of the title.
  m = upto.match(/\\cite[a-zA-Z]*(?:\s*\[[^\]]*\]){0,2}\s*\{(?:[^}{]*,)?([^}{,]*)$/);
  if (m) {
    const byKey = new Map(state.index.bib.map(b => [b.key, b]));
    const blurb = (b) => [b.key, [b.author.split(/ and |,/)[0], b.year].filter(Boolean).join(' '), b.title]
      .filter(Boolean).join(' · ');
    const pool = [...byKey.keys()].sort((a, b) => prefix(b, m[1].toLowerCase()) - prefix(a, m[1].toLowerCase()) || a.localeCompare(b));
    return build(pool, m[1], (k) => ({ text: k, displayText: blurb(byKey.get(k)) }),
      (k, q) => blurb(byKey.get(k)).toLowerCase().includes(q));
  }

  // Files, as LaTeX resolves them: relative to the root document's folder.
  m = upto.match(/\\(input|include|subfile|includegraphics|bibliography|addbibresource)(?:\s*\[[^\]]*\])?\s*\{(?:[^}{]*,)?([^}{,]*)$/);
  if (m) {
    const dir = state.root.replace(/[^/]*$/, '');
    const want = m[1] === 'includegraphics' ? IMAGE : m[1].includes('bib') ? /\.bib$/ : /\.tex$/;
    const bare = /^(input|include|subfile|bibliography)$/.test(m[1]);      // these drop the extension
    const pool = state.files.filter(f => want.test(f) && f.startsWith(dir) && f !== state.root)
      .map(f => f.slice(dir.length)).map(f => (bare ? f.replace(/\.[^.]+$/, '') : f));
    return build(pool, m[2], undefined, (x, q) => x.toLowerCase().includes(q));
  }

  m = upto.match(/\\begin\{([^}{]*)$/);
  if (m) return build(ENVS, m[1], envCompletion);

  m = upto.match(/\\end\{([^}{]*)$/);
  if (m) return build([...new Set([...scan(/\\begin\{([^}]+)\}/g), ...ENVS])], m[1]);

  m = upto.match(/\\([a-zA-Z]*)$/);
  // The author's own \newcommand names come before the stock list.
  // The backslash is already typed and stays where it is: only the name is completed.
  if (m) return build([...new Set([...state.index.macros.map(x => x.name), ...CMDS])], m[1],
    (x) => ({ text: x, displayText: '\\' + x }));
  return null;
}

cm.on('inputRead', (_, chg) => {
  if (/[\\{a-zA-Z]/.test(chg.text[0])) cm.showHint({ hint: hints, completeSingle: false });
});

// Labels, references, citations and bibliography entries across the whole project.
// Feeds completion, hover cards, the palette, label rename and the reference lints.
async function loadIndex() {
  try { state.index = await api('GET', '/api/index'); } catch { return; }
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

/* ══ inline diagnostics ═════════════════════════════════════════ */
// A compile's line numbers go stale as the author types, so each problem in the open
// file holds on to its line and reports where that line is now.
function lineNow(x) {
  const n = x.at ? cm.getLineNumber(x.at) : null;
  if (n != null) return n + 1;
  const line = Math.min(Math.max(x.line, 1), cm.lineCount());
  x.at = cm.getLineHandle(line - 1);
  return line;
}

// One gutter mark per line of the open file: compile errors and warnings, reference
// lints, chktex's style hints. The worst kind on a line decides its colour.
const RANK = { hint: 0, warn: 1, error: 2 };
function paintDiag() {
  cm.clearGutter('diag');
  const lines = new Map();
  const add = (x, kind) => {
    if (!x.line || (x.file && x.file !== state.file)) return;
    const n = lineNow(x), d = lines.get(n) || lines.set(n, { kind, msgs: [] }).get(n);
    if (RANK[kind] > RANK[d.kind]) d.kind = kind;
    if (!d.msgs.includes(x.msg)) d.msgs.push(x.msg);
  };
  for (const e of state.log?.errors || []) add(e, 'error');
  for (const w of state.log?.warnings || []) add(w, 'warn');
  for (const l of lints().out) add(l, 'warn');
  if (pref('hints') !== 'off') for (const h of state.hints) add(h, 'hint');
  for (const [n, d] of lines) {
    const bar = document.createElement('div');
    bar.className = `diag-bar ${d.kind}`;
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', `${d.kind}: ${d.msgs.join('; ')}`);
    bar.rows = d.msgs.map(m => [d.kind === 'error' ? 'p.warn' : 'p', m]);   // read by the hover card
    cm.setGutterMarker(n - 1, 'diag', bar);
  }
}

// chktex over the saved copy of the open file. Missing chktex just means no hints.
async function runLint(name = state.file) {
  let hints = [];
  if (name.endsWith('.tex')) {
    try { hints = (await api('POST', '/api/lint', { name })).hints; } catch { return; }
  }
  if (name !== state.file) return;              // the author moved on while it ran
  state.hints = hints;
  paintDiag();
  if (typeof renderCtxChips === 'function') renderCtxChips();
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
  updatePageBudget();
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

/* ── view options: dark pages, follow the cursor, two-page spread ── */
const pdfOpts = { invert: false, follow: false, spread: false };
try { Object.assign(pdfOpts, JSON.parse(localStorage.getItem('pdfOpts') || '{}')); } catch {}
const applyPdfOpts = () => {
  $('pdfview').classList.toggle('invert', pdfOpts.invert);
  $('pdfview').classList.toggle('spread', !!pdfOpts.spread);
  if ($('pdfSpread')) {
    $('pdfSpread').classList.toggle('on', !!pdfOpts.spread);
    $('pdfSpread').setAttribute('aria-pressed', String(!!pdfOpts.spread));
  }
  try { localStorage.setItem('pdfOpts', JSON.stringify(pdfOpts)); } catch {}
};
applyPdfOpts();
if ($('pdfSpread')) {
  $('pdfSpread').onclick = () => {
    pdfOpts.spread = !pdfOpts.spread;
    applyPdfOpts();
    if (state.pdf && view.fitWidth) renderPdf(`/out/${state.pdf}?t=${Date.now()}`);
  };
}
$('pdfOpts').onclick = () => {
  const r = $('pdfOpts').getBoundingClientRect();
  showMenu(r.left - 180, r.bottom + 4, [
    [`${pdfOpts.spread ? '✓ ' : ''}Two-page spread`, () => $('pdfSpread')?.click()],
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
  // Two words when three fail: a macro such as ~\ref{} often sits right after them.
  const head = text.match(re(words.slice(0, 3))) || text.match(re(words.slice(0, 2)));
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
    const gitSt = !isDir && state.git?.dirty?.[path];
    if (gitSt) {
      const gb = document.createElement('span');
      gb.className = 'git-badge';
      gb.textContent = gitSt === '??' ? 'U' : gitSt[0];
      gb.title = `Git: ${gitSt}`;
      b.append(gb);
    }
    b.title = path;
    if (!isDir) {
      b.draggable = true;
      b.ondragstart = (e) => {
        b.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/x-texeria-path', path);
      };
      b.ondragend = () => b.classList.remove('dragging');
    } else {
      b.ondragover = (e) => {
        if (!e.dataTransfer.types.includes('text/x-texeria-path')) return;
        e.preventDefault(); e.dataTransfer.dropEffect = 'move';
        b.classList.add('drop-over');
      };
      b.ondragleave = () => b.classList.remove('drop-over');
      b.ondrop = (e) => {
        const src = e.dataTransfer.getData('text/x-texeria-path');
        b.classList.remove('drop-over');
        if (!src) return;
        e.preventDefault(); e.stopPropagation();
        const dest = `${path}/${src.split('/').pop()}`;
        if (dest !== src) moveFlow(src, dest);
      };
    }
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

const ASSET_EXT = /\.(png|jpe?g|gif|webp|svg|pdf)$/i;
let activeAsset = null;
async function openAsset(name) {
  activeAsset = name;
  $('assetName').textContent = name;
  $('assetMeta').textContent = 'Loading…';
  $('assetStage').textContent = '';
  $('assetView').hidden = false;
  try {
    const info = await api('GET', `/api/asset/info?name=${encodeURIComponent(name)}`);
    const kb = info.size >= 1048576 ? `${(info.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(info.size / 1024))} KB`;
    $('assetMeta').textContent = [info.dims ? `${info.dims.width}×${info.dims.height}px` : null, kb].filter(Boolean).join(' · ');
    const src = `/api/asset?name=${encodeURIComponent(name)}&t=${Date.now()}`;
    if (info.ext === '.pdf') {
      const frame = document.createElement('iframe');
      frame.src = src; frame.className = 'asset-pdf'; frame.title = name;
      $('assetStage').append(frame);
    } else {
      const img = document.createElement('img');
      img.src = src; img.alt = name; img.className = 'asset-img';
      $('assetStage').append(img);
    }
  } catch (e) { $('assetMeta').textContent = e.message; }
}
$('assetClose').onclick = () => { $('assetView').hidden = true; activeAsset = null; cm.focus(); };
$('assetInsert').onclick = () => {
  if (!activeAsset) return;
  const f = activeAsset;
  $('assetView').hidden = true; activeAsset = null;
  cm.focus();
  cm.replaceSelection(`\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{${f}}\n  \\caption{}\n  \\label{fig:${f.split('/').pop().replace(/\.\w+$/, '')}}\n\\end{figure}\n`);
  setStatus(`inserted ${f}`, 'ok');
};

async function openFile(name) {
  if (ASSET_EXT.test(name)) return openAsset(name);
  $('assetView').hidden = true; activeAsset = null;
  if (state.dirty) await save();
  clearTimeout(saveTimer);                // a pending autosave belonged to the file being left
  const { text, version } = await api('GET', `/api/file?name=${encodeURIComponent(name)}`);
  state.file = name; state.dirty = false; state.version = version;
  if (!state.open.includes(name)) state.open = [...state.open, name].slice(-8);
  cm.setValue(text); cm.clearHistory(); cm.focus();
  state.hints = [];
  if (state.log) showLog(state.log); else paintDiag();   // problems belong to the file on screen
  loadFiles(); refreshMeta(); checkSpelling(); runLint();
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
    runLint(name);
    if (!$('outline').hidden) loadWords();
    if (name === state.file) await syncAnchors();
    if ($('projSearch').value && !$('searchResults').hidden) runSearch(true);   // results track the text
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
  let settle;
  es.addEventListener('change', (ev) => {
    const { file } = JSON.parse(ev.data);
    loadFiles();
    const source = /\.(tex|bib|sty|cls)$/.test(file);
    // Another program (Claude Code, an editor) changed the document. Completions, hovers
    // and lints follow at once; the PDF follows too when Auto is on. Edits tend to come
    // in bursts, so wait for them to stop.
    if (source) {
      clearTimeout(settle);
      settle = setTimeout(() => { loadIndex(); if ($('auto').checked) compile(); }, 500);
    }
    if (file !== state.file) {
      if (source) setStatus(`${file} changed on disk${$('auto').checked ? '' : ' — ⌘S to recompile'}`, 'busy');
      return;
    }
    if (state.dirty) {
      // Local edits pending: warn instead of clobbering either side.
      setStatus('changed on disk — saving will ask', 'err');
      return;
    }
    reloadFromDisk().then(() => setStatus(`reloaded ${file} (changed on disk)${$('auto').checked ? '' : ' — ⌘S to recompile'}`, 'ok'))
      .catch(e => setStatus(`could not reload ${file}: ${e.message}`, 'err'));
  });
  es.addEventListener('comments', () => loadComments());   // another window changed them
  es.onerror = () => { /* EventSource reconnects on its own */ };
}

// Swap in the disk copy of the open file without losing the author's place.
async function reloadFromDisk() {
  const { text, version } = await api('GET', `/api/file?name=${encodeURIComponent(state.file)}`);
  const cur = cm.getCursor(), { left, top } = cm.getScrollInfo();
  clearTimeout(saveTimer);                // nothing of ours is pending against the old text
  cm.setValue(text); cm.setCursor(cur); cm.scrollTo(left, top);
  state.version = version; state.dirty = false;
  document.querySelector('.tab.on')?.classList.remove('dirty');
  refreshMeta(); checkSpelling(); runLint();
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
    b.dataset.line = String(i);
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
  updateOutlineActive();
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

function updateOutlineActive() {
  const rows = $('outline').querySelectorAll('button.node[data-line]');
  if (!rows.length) return;
  const cur = cm.getCursor().line;
  let active = null;
  for (const r of rows) {
    if (Number(r.dataset.line) <= cur) active = r;
    r.classList.remove('on');
  }
  if (active) active.classList.add('on');
}
cm.on('cursorActivity', updateOutlineActive);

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
    const v = await uiPrompt({ title: 'Document word target', message: 'Set a word goal for the whole project (leave empty to clear).',
      value: String(w.target || ''), placeholder: 'e.g. 8000', okLabel: 'Save target' });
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
    if (state.dirty) await save();          // an untouched buffer is already what is on disk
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
    // Overfull and underfull boxes are listed, but a clean build still reads as clean.
    const n = r.errors.length, w = r.warnings.filter(x => !x.box).length;
    setStatus(n ? `${n} error${n > 1 ? 's' : ''}` : w ? `${w} warning${w > 1 ? 's' : ''}` : 'Compiled',
      n ? 'err' : 'ok');
    tile('Err', n || (w ? `${w}w` : '0'), n ? 'warn' : w ? 'caution' : 'ok');
    if (typeof ambientPulse === 'function') ambientPulse(n ? 'err' : 'ok');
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
  const warn = (w) => ({ ...w, kind: 'warn' });
  const boxes = warnings.filter(w => w.box);
  // Two kinds of noise fold into one row each until asked for: boxes TeX could not set
  // cleanly, and the entries of a shared .bib that this document never cites.
  const items = [...errors.map(e => ({ ...e, kind: 'error' })),
                 ...warnings.filter(w => !w.box).slice(0, 20).map(warn),
                 ...out.slice(0, 20).map(warn),
                 ...(boxes.length && !state.showBoxes
                   ? [{ kind: 'warn', msg: `${boxes.length} overfull or underfull box${boxes.length > 1 ? 'es' : ''} — show`,
                        toggle: 'showBoxes', tag: 'box' }]
                   : boxes.map(warn)),
                 ...(unused.length && !state.showUnused
                   ? [{ kind: 'warn', msg: `${unused.length} bibliography entr${unused.length > 1 ? 'ies are' : 'y is'} never cited — show`,
                        toggle: 'showUnused', tag: 'bib' }]
                   : unused.map(warn))];
  const bar = $('logbar');
  bar.hidden = items.length === 0;
  bar.textContent = '';
  for (const it of items) {
    // An error in an \\input-ed file must not highlight that line number here.
    if (it.kind === 'error' && it.line && (!it.file || it.file === state.file)) {
      const src = errors.find(e => e.line === it.line && e.msg === it.msg);     // the one that keeps its handle
      state.marks.push(cm.addLineClass(lineNow(src) - 1, 'background', 'cm-err-line'));
    }
    const row = document.createElement('div');
    row.className = 'item' + (it.kind === 'warn' ? ' warn' : '');
    const tag = document.createElement('b');
    tag.textContent = (it.file && it.file !== state.file ? it.file + ':' : '') + (it.line ? 'L' + it.line : it.tag || it.kind);
    const msg = document.createElement('span'); msg.textContent = it.msg;
    row.append(tag, msg);
    row.onclick = it.toggle ? () => { state[it.toggle] = true; showLog(state.log); } : () => goToError(it);
    if (it.kind === 'error' && it.line) {
      const fix = document.createElement('button');
      fix.className = 'fix'; fix.textContent = 'Fix';
      fix.onclick = (e) => { e.stopPropagation(); fixError(it); };
      row.append(fix);
    }
    bar.append(row);
  }
  paintDiag();
  if (typeof renderCtxChips === 'function') renderCtxChips();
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
const katexMacros = () => Object.fromEntries((state.index?.macros || []).map(m => ['\\' + m.name, m.body]));
function renderMathNode(tex, display) {
  const node = el(display ? 'div' : 'span', display ? 'md-math' : 'md-imath');
  if (window.katex) {
    try {
      katex.render(tex.trim(), node, { displayMode: display, throwOnError: false, strict: 'ignore', macros: katexMacros() });
      return node;
    } catch {}
  }
  node.textContent = display ? `$$${tex}$$` : `$${tex}$`;
  return node;
}

function resolveProjectFile(ref) {
  const clean = String(ref || '').replace(/^\.\//, '');
  if (!clean || !state.files?.length) return null;
  return state.files.find(f => f === clean || f.endsWith('/' + clean)) || null;
}

async function openFileRef(file, line) {
  const target = resolveProjectFile(file);
  if (!target) return;
  if (target !== state.file) await openFile(target);
  if (line > 0) {
    const ln = Math.min(Math.max(0, line - 1), cm.lastLine());
    cm.setCursor({ line: ln, ch: 0 });
    cm.scrollIntoView({ line: ln, ch: 0 }, 120);
  }
  cm.focus();
}

function fileRefOrCode(text) {
  const m = text.match(/^([\w./-]+\.(?:tex|bib|sty|cls|md|txt|json|js|ts|py|rs|css|html))(?::(\d+))?$/);
  if (m && resolveProjectFile(m[1])) {
    const b = el('button', 'file-ref', text);
    b.type = 'button';
    b.title = m[2] ? `Open ${m[1]} at line ${m[2]}` : `Open ${m[1]}`;
    b.onclick = () => openFileRef(m[1], m[2] ? Number(m[2]) : 0);
    return b;
  }
  return el('code', '', text);
}

// The lookarounds keep LaTeX's own stars (\section*{...}, a*b) from reading as emphasis.
// Also renders inline KaTeX math ($...$ and \(...\)) and clickable project file refs.
const INLINE = /`([^`\n]+)`|\\\((.+?)\\\)|(?<!\\)\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)|(?<![\w\\*])\*\*(?!\s)(.+?)(?<!\s)\*\*(?![\w*])|(?<![\w\\*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\w*])|\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g;
function inline(text) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    if (m[1] !== undefined) out.push(fileRefOrCode(m[1]));
    else if (m[2] !== undefined) out.push(renderMathNode(m[2], false));
    else if (m[3] !== undefined) out.push(renderMathNode(m[3], false));
    else if (m[4] !== undefined) out.push(el('strong', '', ...inline(m[4])));
    else if (m[5] !== undefined) out.push(el('em', '', ...inline(m[5])));
    else { const a = el('a', '', m[6]); a.href = m[7]; a.target = '_blank'; a.rel = 'noopener noreferrer'; out.push(a); }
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
    else if ((m = l.match(/^\s*\$\$(.+)\$\$\s*$/))) { frag.append(renderMathNode(m[1], true)); i++; }
    else if ((m = l.match(/^\s*\\\[(.+)\\\]\s*$/))) { frag.append(renderMathNode(m[1], true)); i++; }
    else if (/^\s*(\$\$|\\\[)\s*$/.test(l)) {
      const close = l.includes('\\[') ? /^\s*\\\]\s*$/ : /^\s*\$\$\s*$/;
      i++;
      const mathLines = [];
      while (i < lines.length && !close.test(lines[i])) mathLines.push(lines[i++]);
      if (i < lines.length) i++;
      if (mathLines.length) frag.append(renderMathNode(mathLines.join('\n'), true));
    }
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
      while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*>|\s*([-*+]|\d+[.)])\s+|\s*\|.*\|\s*$|\s*(\$\$|\\\[))/.test(lines[i])) para.push(lines[i++]);
      if (!para.length) para.push(lines[i++]);      // a lone "|" line that is not a table
      frag.append(el('p', '', ...inline(para.join('\n'))));
    }
  }
  return frag;
}

const copyText = (text, btn) => navigator.clipboard.writeText(text).then(() => {
  const was = btn.textContent;
  btn.textContent = 'Copied';
  setTimeout(() => { btn.textContent = was; }, 1200);
}).catch(() => setStatus('could not reach the clipboard', 'err'));

// A fenced block becomes a bordered code block carrying Copy, Insert, and Replace actions.
function codeBlock(lang, code) {
  const pre = el('pre', '', code.replace(/\n$/, ''));
  const act = (label, title, fn) => {
    const b = el('button', 'btn bare', label);
    b.type = 'button'; b.title = title; b.onclick = () => fn(b);
    return b;
  };
  return el('div', 'code', el('div', 'code-bar', el('span', '', lang || 'code'),
    act('Copy', 'Copy this block', (b) => copyText(pre.textContent, b)),
    act('Insert', 'Insert at the cursor in the editor', () => { cm.replaceSelection(pre.textContent); cm.focus(); }),
    act('Replace', 'Replace the current selection in the editor', () => {
      if (cm.somethingSelected()) { cm.replaceSelection(pre.textContent, 'around'); }
      else { cm.replaceSelection(pre.textContent); }
      cm.focus();
    })), pre);
}

const render = (text) => {
  const frag = document.createDocumentFragment();
  // Split on fences, keeping each one's language: prose, lang, code, '', prose, …
  const parts = text.split(/```([\w-]*)\n?/);
  for (let i = 0; i < parts.length; i += 2) {
    if ((i / 2) % 2) frag.append(codeBlock(parts[i - 1], parts[i]));
    else if (parts[i].trim()) frag.append(markdown(parts[i]));
  }
  return frag;
};

// The assistant panel says what it is for, and offers a first move, rather than sitting blank.
const STARTERS = ['Why won’t this build?', 'Proofread this file for typos and grammar',
  'What here is unclear or unsupported?', 'Suggest a tighter abstract'];
function chatEmptyState() {
  const box = $('chat');
  if (box.children.length) return;
  const wrap = el('div', 'chat-empty',
    el('p', '', 'Reads the root document, every \\input file, @mentioned files, and the last compile log.'));
  const errCount = state.log?.errors?.length || 0;
  if (errCount > 0) {
    const label = `Fix ${errCount} compile error${errCount > 1 ? 's' : ''} in this project`;
    const b = el('button', 'starter urgent', label);
    b.type = 'button';
    b.onclick = () => sendChat(label);
    wrap.append(b);
  }
  for (const text of STARTERS) {
    const b = el('button', 'starter', text);
    b.type = 'button';
    b.onclick = () => sendChat(text);
    wrap.append(b);
  }
  wrap.append(el('p', 'note', '⌘K rewrites a selection in place. Type @ to attach any project file, or / for commands. '
    + 'Unless Agent is on, the assistant cannot change files.'));
  box.append(wrap);
}

// One turn of the transcript: who spoke, what they said, and per-turn quick actions.
const WHO = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };
function turn(role, content, who = role === 'me' ? 'You' : 'Claude', opts = {}) {
  $('chat').querySelector('.chat-empty')?.remove();
  const body = el('div', 'body');
  if (typeof content === 'string') body.textContent = content; else body.append(content);
  const acts = el('span', 'msg-acts');
  const d = el('div', `msg ${role}`, el('div', 'who', who, el('span', 'state'), acts), body);
  d.body = body;
  d.state = d.querySelector('.state');
  d.acts = acts;
  if (role === 'me') {
    const editBtn = el('button', 'btn bare', 'Edit');
    editBtn.type = 'button'; editBtn.title = 'Load into composer to edit and resend';
    editBtn.onclick = () => {
      $('prompt').value = body.textContent;
      growPrompt();
      $('prompt').focus();
    };
    const copy = el('button', 'btn bare copy', 'Copy');
    copy.type = 'button'; copy.title = 'Copy this prompt';
    copy.onclick = () => copyText(body.textContent, copy);
    acts.append(editBtn, copy);
  } else {
    if (opts.prompt) {
      const regen = el('button', 'btn bare', 'Regenerate');
      regen.type = 'button'; regen.title = 'Generate a fresh reply to this prompt';
      regen.onclick = () => {
        if (aborter) return;
        d.remove();
        sendChat(opts.prompt, { reuseUserTurn: opts.userTurn });
      };
      acts.append(regen);
    }
    const copy = el('button', 'btn bare copy', 'Copy');
    copy.type = 'button'; copy.title = 'Copy this reply';
    copy.onclick = () => copyText(d.raw ?? body.textContent, copy);
    acts.append(copy);
  }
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
    let lastUser = null, lastPrompt = '';
    for (const t of turns) {
      if (t.role === 'user') { lastPrompt = t.text; lastUser = turn('me', t.text); }
      else turn('bot', render(t.text), WHO[t.by], { prompt: lastPrompt, userTurn: lastUser }).raw = t.text;
    }
    $('chat').scrollTop = 1e9;
    syncJumpBtn();
  } catch { chatEmptyState(); }
}

/* ── Claude Code: sessions, commands, model, agent ── */
const pref = (k, v) => { try { return v === undefined ? localStorage.getItem(k) || '' : localStorage.setItem(k, v); } catch { return ''; } };
const FALLBACK_MODELS = {
  claude: [
    { alias: '', id: 'default' }, { alias: 'fable', id: 'fable' },
    { alias: 'opus', id: 'opus' }, { alias: 'sonnet', id: 'sonnet' }, { alias: 'haiku', id: 'haiku' },
  ],
  antigravity: [{ alias: '', id: 'default' }],
};
const modelPrefKey = (p) => p === 'claude' ? 'aiModel' : `aiModel:${p}`;
const modelCache = {};
const modelsAsked = {};

function renderModels(p, models) {
  const sel = $('aiModel'), keep = pref(modelPrefKey(p));
  sel.textContent = '';
  for (const m of models) {
    const label = p === 'claude'
      ? (m.alias ? m.id : (m.id === 'default' ? 'default' : `default · ${m.id}`))
      : m.id;
    const o = el('option', '', label);
    o.value = m.alias;
    sel.append(o);
  }
  sel.value = models.some(m => m.alias === keep) ? keep : '';
}

// Each CLI exposes its own model list; Codex runs on its own defaults so the picker hides.
async function loadModels(p = provider()) {
  if (p === 'codex' || modelsAsked[p]) return;
  modelsAsked[p] = true;
  const { models = [] } = await api('GET', `/api/${p}/models`).catch(() => ({}));
  if (!models.length) { modelsAsked[p] = false; return; }
  modelCache[p] = models;
  if (provider() === p) renderModels(p, models);
}
// Which CLI answers: chat, ⌘K and Fix all follow it.
const provider = () => $('aiProvider').value;
function setProvider(p) {
  const next = WHO[p] ? p : 'claude';
  $('aiProvider').value = next;
  pref('aiProvider', next);
  $('aiModelWrap').hidden = next === 'codex';
  if ($('aiEffortWrap')) $('aiEffortWrap').hidden = next !== 'antigravity';
  if (next !== 'codex') {
    renderModels(next, modelCache[next] || FALLBACK_MODELS[next]);
    if (!$('ai').hidden) loadModels(next);
  }
}
setProvider(pref('aiProvider'));
$('aiProvider').onchange = (e) => {
  setProvider(e.target.value);
  setStatus(`assistant: ${WHO[provider()]} — the next message starts a new conversation with it`, 'ok');
};
$('aiAgent').checked = pref('aiAgent') === '1';
$('aiModel').onchange = (e) => pref(modelPrefKey(provider()), e.target.value);
if ($('aiEffort')) {
  $('aiEffort').value = pref('aiEffort');
  $('aiEffort').onchange = (e) => pref('aiEffort', e.target.value);
}
function setAgent(on) {
  $('aiAgent').checked = on;
  $('agentWrap').classList.toggle('on', on);
  pref('aiAgent', on ? '1' : '');
}
setAgent($('aiAgent').checked);
$('aiAgent').onchange = (e) => setAgent(e.target.checked);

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
    if (!opt) return turn('bot', `Models: ${[...$('aiModel').options].map(o => o.value ? `${o.value} (${o.textContent})` : o.textContent).join(', ')}.`, 'TeXeria');
    $('aiModel').value = opt.value; pref(modelPrefKey(provider()), opt.value); turn('bot', `Model: ${opt.textContent}.`, 'TeXeria');
  }],
  effort: ['set Antigravity reasoning effort: auto · low · medium · high · xhigh · max', (arg) => {
    const val = arg === 'auto' || arg === 'default' ? '' : arg;
    const opt = [...($('aiEffort')?.options || [])].find(o => o.value === val);
    if (!opt) return turn('bot', 'Effort levels: auto, low, medium, high, xhigh, max.', 'TeXeria');
    $('aiEffort').value = opt.value; pref('aiEffort', opt.value);
    turn('bot', `Reasoning effort: ${opt.textContent}.`, 'TeXeria');
  }],
  agent: ['let the assistant edit files itself: on · off', (arg) => {
    const on = arg ? arg === 'on' : !$('aiAgent').checked;
    setAgent(on);
    turn('bot', on ? 'Agent on: the assistant can read and edit project files. Each turn is snapshotted to History first.'
                   : 'Agent off: the assistant cannot change files.', 'TeXeria');
  }],
  context: ['show what files and context will be sent next', () => {
    const bits = [
      `Root: \`${state.root || state.file}\``,
      `Open: \`${state.file}\``,
      attachedFiles.size ? `Attached: ${[...attachedFiles].map(f => `\`${f}\``).join(', ')}` : '',
      cm.somethingSelected() && !skipSelection ? 'Selection: included' : 'Selection: none',
      `Compile log: ${includeLog ? 'included' : 'excluded'}`,
    ].filter(Boolean);
    turn('bot', render(bits.join('  \n')), 'TeXeria');
  }],
  export: ['copy the conversation as Markdown', () => {
    const msgs = [...$('chat').querySelectorAll('.msg')];
    if (!msgs.length) return setStatus('nothing to export', 'ok');
    const md = msgs.map(m => {
      const who = m.querySelector('.who')?.firstChild?.textContent || '';
      const text = m.raw ?? m.body?.textContent ?? '';
      return `### ${who}\n\n${text.trim()}`;
    }).join('\n\n---\n\n');
    navigator.clipboard.writeText(md).then(
      () => setStatus(`copied ${msgs.length} messages as Markdown`, 'ok'),
      () => setStatus('could not reach the clipboard', 'err'),
    );
  }],
};

const attachedFiles = new Set();
let skipSelection = false, includeLog = true, lastSelKey = '';
const promptHistory = [];
let historyAt = -1;

function renderCtxChips() {
  const wrap = $('ctxChips');
  if (!wrap || $('ai').hidden) return;
  const selChip = $('selChip');
  const hasSel = cm.somethingSelected() && !skipSelection;
  if (hasSel) {
    const from = cm.getCursor('from'), to = cm.getCursor('to'), n = to.line - from.line + 1;
    const label = `Selection: ${n > 1 ? `lines ${from.line + 1}–${to.line + 1}` : `line ${from.line + 1}`} of ${state.file.split('/').pop()}`;
    const x = el('button', 'chip-x', '×');
    x.type = 'button'; x.title = 'Exclude selection from next message'; x.setAttribute('aria-label', 'Exclude selection');
    x.onclick = () => { skipSelection = true; renderCtxChips(); };
    selChip.replaceChildren(el('span', '', label), x);
    selChip.hidden = false;
  } else {
    selChip.hidden = true;
    selChip.textContent = '';
  }
  wrap.querySelectorAll('.ctx-chip').forEach(n => n.remove());
  for (const f of attachedFiles) {
    const x = el('button', 'chip-x', '×');
    x.type = 'button'; x.title = `Remove ${f}`; x.setAttribute('aria-label', `Remove ${f}`);
    x.onclick = () => { attachedFiles.delete(f); renderCtxChips(); };
    const chip = el('span', 'ctx-chip', el('span', '', `@${f}`), x);
    wrap.append(chip);
  }
  const errCount = state.log?.errors?.length || 0;
  if (errCount > 0) {
    const chip = el('button', `ctx-chip err${includeLog ? '' : ' off'}`,
      el('span', '', `Compile log · ${errCount} error${errCount > 1 ? 's' : ''}`));
    chip.type = 'button';
    chip.title = includeLog ? 'Click to exclude compile log from next message' : 'Click to include compile log';
    chip.onclick = () => { includeLog = !includeLog; renderCtxChips(); };
    wrap.append(chip);
  }
  wrap.hidden = !hasSel && !attachedFiles.size && errCount === 0;
}

let cliCmds = null, slashAt = 0;
function slashMenu() {
  const box = $('slash'), val = $('prompt').value;
  // `@file` mention autocomplete anywhere in the prompt (at start or after whitespace).
  const at = val.match(/(?:^|\s)@([\w./-]*)$/);
  if (at) {
    const q = at[1].toLowerCase();
    const files = (state.files || []).filter(f => !q || f.toLowerCase().includes(q))
      .sort((a, b) => (a.toLowerCase().startsWith(q) ? 0 : 1) - (b.toLowerCase().startsWith(q) ? 0 : 1))
      .slice(0, 20);
    box.textContent = '';
    box.dataset.mode = 'mention';
    slashAt = Math.min(slashAt, Math.max(files.length - 1, 0));
    files.forEach((f, i) => {
      const b = document.createElement('button');
      b.type = 'button'; b.setAttribute('role', 'option'); b.dataset.file = f;
      b.className = i === slashAt ? 'on' : '';
      b.textContent = `@${f}`;
      if (f === state.root) { const s = document.createElement('span'); s.textContent = 'root'; b.append(s); }
      b.onclick = () => {
        attachedFiles.add(f);
        $('prompt').value = val.replace(/@[\w./-]*$/, `@${f} `);
        box.hidden = true;
        renderCtxChips();
        growPrompt();
        $('prompt').focus();
      };
      box.append(b);
    });
    box.hidden = !files.length;
    box.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
    return;
  }

  const m = val.match(/^\/([\w:-]*)$/);
  if (!m) { box.hidden = true; return; }
  box.dataset.mode = 'command';
  if (!cliCmds) {                          // one CLI launch, then cached for the session
    cliCmds = [];
    api('GET', '/api/claude/commands').then(r => { cliCmds = r.commands || []; slashMenu(); }).catch(() => {});
  }
  const all = [...Object.entries(LOCAL_CMDS).map(([k, v]) => [k, v[0]]),
    ...(provider() === 'claude' ? cliCmds.filter(c => !LOCAL_CMDS[c]).map(c => [c, '']) : [])];   // Claude Code's own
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
$('prompt').oninput = () => { slashAt = 0; historyAt = -1; slashMenu(); growPrompt(); };

let aborter = null;      // set while a reply is streaming; Send becomes Stop
const setSending = (on) => {
  $('askSend').replaceChildren(...(on ? ['Stop'] : ['Send ', el('kbd', '', '↵')]));
  $('askSend').classList.toggle('stopping', on);
};
// The field grows with what is typed, up to about eight lines (JS fallback alongside field-sizing: content).
const growPrompt = () => { const t = $('prompt'); t.style.height = 'auto'; t.style.height = `${Math.min(t.scrollHeight, 180)}px`; };
// Scrolling up to reread must not be undone by the next token.
const nearBottom = (box) => box.scrollHeight - box.scrollTop - box.clientHeight < 60;
const syncJumpBtn = () => {
  const box = $('chat'), btn = $('chatJump');
  if (!btn) return;
  btn.hidden = nearBottom(box) || box.scrollHeight <= box.clientHeight + 80;
};
$('chat').addEventListener('scroll', syncJumpBtn, { passive: true });
$('chatJump')?.addEventListener('click', () => {
  $('chat').scrollTop = 1e9;
  syncJumpBtn();
});

function createToolTray(out) {
  const details = el('details', 'tool-group');
  details.dataset.active = 'true';
  const label = el('span', 'tool-label', 'Working…');
  const chev = el('span', 'tool-chev', '▸');
  const summary = el('summary', '', label, chev);
  const list = el('div', 'tool-list');
  details.append(summary, list);
  out.body.before(details);
  const steps = [];
  const shortVerb = (name) => {
    const n = String(name || 'Tool').toLowerCase();
    if (n.includes('read') || n.includes('view')) return 'Read';
    if (n.includes('edit') || n.includes('replace') || n.includes('sed')) return 'Edit';
    if (n.includes('write')) return 'Write';
    if (n.includes('grep') || n.includes('find') || n.includes('glob') || n.includes('list')) return 'Search';
    if (n.includes('shell') || n.includes('command')) return 'Shell';
    return name || 'Tool';
  };
  return {
    add(name, target) {
      const verb = shortVerb(name);
      const clean = String(target || '').trim();
      steps.push({ verb, target: clean });
      const row = el('div', 'tool-row', el('span', 'tool-badge', verb));
      if (clean && resolveProjectFile(clean)) {
        const link = el('button', 'tool-target link', clean);
        link.type = 'button'; link.title = `Open ${clean}`;
        link.onclick = () => openFileRef(clean, 0);
        row.append(link);
      } else if (clean) {
        row.append(el('span', 'tool-target', clean));
      }
      list.append(row);
      const tail = clean ? ` · ${verb} ${clean.split('/').pop()}` : ` · ${verb}`;
      label.textContent = `${steps.length} step${steps.length > 1 ? 's' : ''}${tail}`;
    },
    finish() {
      details.dataset.active = 'false';
      const files = [...new Set(steps.map(s => s.target.split('/').pop()).filter(Boolean))].slice(0, 3);
      label.textContent = `${steps.length} step${steps.length > 1 ? 's' : ''}${files.length ? ` · ${files.join(', ')}` : ''}`;
    },
  };
}

$('ask').onsubmit = (e) => {
  e.preventDefault();
  if (aborter) return aborter.abort();
  const prompt = $('prompt').value.trim();
  if (!prompt) return;
  $('prompt').value = ''; $('slash').hidden = true; growPrompt();
  const local = prompt.match(/^\/(\w+)\s*(.*)$/);
  if (local && LOCAL_CMDS[local[1]]) return LOCAL_CMDS[local[1]][1](local[2].trim().toLowerCase());
  sendChat(prompt);
};

async function sendChat(prompt, opts = {}) {
  if (aborter) return;
  if (promptHistory[promptHistory.length - 1] !== prompt) promptHistory.push(prompt);
  historyAt = -1;
  // Collect explicitly attached @files plus any @path typed inline that matches a project file.
  const files = new Set(attachedFiles);
  for (const m of prompt.matchAll(/(?:^|\s)@([\w./-]+)/g)) {
    const resolved = resolveProjectFile(m[1]);
    if (resolved) files.add(resolved);
  }
  const useSelection = !skipSelection && cm.somethingSelected();
  const selection = useSelection ? cm.getSelection() : '';
  const sendLog = includeLog;
  attachedFiles.clear(); skipSelection = false; renderCtxChips();

  const mine = opts.reuseUserTurn || turn('me', prompt);
  const out = turn('bot streaming', '', WHO[provider()], { prompt, userTurn: mine });
  const chatBox = $('chat'), agent = $('aiAgent').checked, began = performance.now();
  aborter = new AbortController(); setSending(true);
  if (typeof ambientPulse === 'function') ambientPulse('ai-start');
  let text = '', frame = 0, failed = null, stopped = false, tray = null, toolPhase = '';
  // Codex answers in whole messages, so say that something is happening while it thinks.
  const clock = () => {
    const phase = text ? 'writing' : toolPhase || (agent ? 'working' : 'thinking');
    out.state.textContent = `${phase} · ${Math.round((performance.now() - began) / 1000)}s`;
  };
  clock();
  const ticking = setInterval(clock, 500);
  const paint = () => {
    frame = 0;
    const stick = nearBottom(chatBox);
    out.body.replaceChildren(render(text));         // Markdown as it arrives, not raw then redrawn
    if (stick) chatBox.scrollTop = 1e9;
    syncJumpBtn();
  };

  try {
    if (state.dirty) await save();          // the server reads the project from disk
    const r = await fetch('/api/ai/stream', {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: aborter.signal,
      body: JSON.stringify({ prompt, file: state.file, files: [...files], selection, includeLog: sendLog,
        mode: 'chat', reset: resetChat, agent, model: $('aiModel').value,
        effort: provider() === 'antigravity' ? $('aiEffort')?.value || '' : '', provider: provider() }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
    resetChat = false;

    // SSE frames are separated by a blank line; a chunk can split one in half.
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      const frames = buf.split('\n\n');
      buf = frames.pop();
      for (const f of frames) {
        const ev = f.match(/^event: (.+)$/m)?.[1];
        const data = f.match(/^data: ([\s\S]+)$/m)?.[1];
        if (!ev || data === undefined) continue;
        const payload = JSON.parse(data);
        if (ev === 'delta') { text += payload; frame ||= requestAnimationFrame(paint); }
        else if (ev === 'tool') {
          tray ||= createToolTray(out);
          tray.add(payload.name, payload.target);
          toolPhase = `${payload.name || 'tool'}${payload.target ? ` ${String(payload.target).split('/').pop()}` : ''}`;
          clock();
        }
        else if (ev === 'error') failed = payload;
        else if (ev === 'done') { text = payload.text || text; showContext(payload); if (payload.agentBaseRev) out.agentBaseRev = payload.agentBaseRev; }
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') stopped = true; else failed = err.message;
  }
  clearInterval(ticking); cancelAnimationFrame(frame);
  tray?.finish();
  out.className = 'msg bot';
  out.raw = text;
  out.state.textContent = stopped ? 'stopped' : '';
  out.body.replaceChildren(render(text));
  if (out.agentBaseRev) {
    const baseRev = out.agentBaseRev;
    api('GET', `/api/history/diff?base=${encodeURIComponent(baseRev)}`).then(({ files }) => {
      if (!files.length) return;
      const btn = el('button', 'btn review-agent-btn', `Review ${files.length} changed file${files.length > 1 ? 's' : ''}…`);
      btn.type = 'button';
      btn.onclick = () => openAgentDiff(baseRev);
      out.body.append(btn);
      showToast(`Agent modified ${files.length} file${files.length > 1 ? 's' : ''}`, 'ok', 'Review diff', () => openAgentDiff(baseRev));
      loadGitStatus();
    }).catch(() => {});
  }
  if (failed) {
    const retry = el('button', 'btn', 'Retry');
    retry.type = 'button';
    retry.onclick = () => { out.remove(); sendChat(prompt, { reuseUserTurn: mine }); };
    out.body.append(el('p', 'warn', `⚠ ${failed}`), retry);
  }
  aborter = null; setSending(false);
  if (typeof ambientPulse === 'function') ambientPulse('ai-end');
  if (agent) { loadFiles(); loadIndex(); }   // open files reload through the watcher
  if (nearBottom(chatBox) || failed) chatBox.scrollTop = 1e9;
  syncJumpBtn();
}

// The selection travels with the question; say so before it is sent.
function showSelChip() {
  const key = cm.somethingSelected()
    ? `${state.file}:${cm.getCursor('from').line}:${cm.getCursor('from').ch}:${cm.getCursor('to').line}:${cm.getCursor('to').ch}`
    : '';
  if (key !== lastSelKey) { lastSelKey = key; skipSelection = false; }
  renderCtxChips();
}
cm.on('cursorActivity', showSelChip);

$('prompt').onkeydown = (e) => {
  const box = $('slash');
  if (!box.hidden) {
    const n = box.children.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); slashAt = (slashAt + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; return slashMenu();
    }
    const typed = box.dataset.mode === 'command' && $('prompt').value.trim() === `/${box.children[slashAt]?.dataset.cmd}`;
    if (e.key === 'Tab' || (e.key === 'Enter' && !typed)) { e.preventDefault(); return box.children[slashAt]?.click(); }
    if (e.key === 'Escape') { e.stopPropagation(); box.hidden = true; return; }
  }
  // Cycle previous prompts with ↑ / ↓ when the composer is empty or already browsing history.
  if (e.key === 'ArrowUp' && promptHistory.length && (!$('prompt').value || historyAt >= 0)) {
    e.preventDefault();
    historyAt = historyAt < 0 ? promptHistory.length - 1 : Math.max(0, historyAt - 1);
    $('prompt').value = promptHistory[historyAt];
    growPrompt();
    return;
  }
  if (e.key === 'ArrowDown' && historyAt >= 0) {
    e.preventDefault();
    historyAt++;
    if (historyAt >= promptHistory.length) { historyAt = -1; $('prompt').value = ''; }
    else $('prompt').value = promptHistory[historyAt];
    growPrompt();
    return;
  }
  if ((e.key === 'Enter' || e.key === 'Return') && !e.shiftKey) { e.preventDefault(); $('ask').requestSubmit(); }
};
$('clearChat').onclick = () => {
  $('chat').textContent = ''; $('ctxReadout').textContent = '';
  attachedFiles.clear(); skipSelection = false;
  resetChat = true; chatEmptyState(); renderCtxChips(); syncJumpBtn();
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
  const head = document.createElement('div');
  head.className = 'ghost-head';
  const tag = document.createElement('span');
  tag.className = 'ghost-tag';
  tag.textContent = 'proposed';
  const acts = document.createElement('div');
  acts.className = 'ghost-acts';
  const discard = document.createElement('button');
  discard.className = 'btn bare'; discard.type = 'button'; discard.textContent = 'Discard';
  discard.onclick = () => closeKbar();
  const accept = document.createElement('button');
  accept.className = 'btn go'; accept.type = 'button'; accept.textContent = 'Accept ↵';
  accept.onclick = () => acceptKedit();
  acts.append(discard, accept);
  head.append(tag, acts);
  const body = document.createElement('div');
  body.className = 'ghost-body';
  el.append(head, body);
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
    showToast('Applied edit', 'ok', 'Undo', () => { cm.undo(); save(); });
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
        file: state.file, reset: first, provider: provider(),
        model: provider() === 'codex' ? '' : $('aiModel').value,
        effort: provider() === 'antigravity' ? $('aiEffort')?.value || '' : '' }),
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

/* ══ paste an image, OCR, or spreadsheet table ══════════════════ */
async function ocrImageBlob(blob) {
  setStatus('transcribing image to LaTeX…', 'busy');
  try {
    const r = await fetch(`/api/ai/ocr?provider=${encodeURIComponent(provider())}&model=${encodeURIComponent($('aiModel').value || '')}`,
      { method: 'POST', body: blob });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.statusText);
    if (!j.text) throw new Error('OCR returned empty result');
    cm.replaceSelection(j.text + '\n');
    setStatus('inserted LaTeX from image', 'ok');
    showToast('Transcribed image to LaTeX', 'ok');
  } catch (err) { setStatus(err.message, 'err'); }
}

cm.getWrapperElement().addEventListener('paste', async (e) => {
  const file = [...(e.clipboardData?.files || [])][0];
  if (file && file.type.startsWith('image/')) {
    e.preventDefault();
    const ext = (file.name.match(/\.\w+$/) || ['.png'])[0];
    const name = `img-${Date.now()}${ext}`;
    setStatus('uploading image…', 'busy');
    try {
      const r = await fetch(`/api/upload?name=${encodeURIComponent(name)}`, { method: 'POST', body: file });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      const snippet = `\\begin{figure}[h]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{${j.name}}\n  \\caption{}\n  \\label{fig:${j.name.replace(/\.\w+$/, '')}}\n\\end{figure}\n`;
      const startPos = cm.getCursor('from');
      cm.replaceSelection(snippet);
      const endPos = cm.getCursor('to');
      setStatus(`inserted ${j.name}`, 'ok');
      showToast(`Inserted ${j.name}`, 'ok', 'Transcribe as LaTeX (OCR)', () => {
        cm.setSelection(startPos, endPos);
        ocrImageBlob(file);
      });
      loadFiles();
    } catch (err) { setStatus(err.message, 'err'); }
    return;
  }
  // Tab-separated spreadsheet paste (2+ rows, 2+ columns) → offer booktabs conversion.
  const plain = e.clipboardData?.getData('text/plain') || '';
  const rows = plain.trim().split(/\r?\n/).filter(Boolean);
  if (rows.length >= 2 && rows.every(r => r.includes('\t'))) {
    const colCount = rows[0].split('\t').length;
    if (colCount >= 2 && rows.every(r => r.split('\t').length === colCount)) {
      e.preventDefault();
      try {
        const { text } = await api('POST', '/api/format/table', { text: plain, mode: 'csv' });
        cm.replaceSelection(text + '\n');
        setStatus(`converted ${rows.length}×${colCount} table to booktabs`, 'ok');
      } catch { cm.replaceSelection(plain); }
    }
  }
});

/* ══ upload files ═══════════════════════════════════════════════ */
async function uploadFiles(files) {
  let done = 0;
  for (const file of files) {
    if (state.files.includes(file.name) && !(await uiConfirm({ title: 'Replace file?', message: `${file.name} already exists in this project.`, okLabel: 'Replace', danger: true }))) continue;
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
  // A document being loaded is not an edit. Treating it as one wrote every file back
  // to disk 1.2s after it was opened or reloaded, which made it look modified to
  // whatever else was editing it, and could overwrite that program's next change.
  // setValue also drops every mark, so comments are re-anchored here.
  if (chg.origin === 'setValue') { queueMicrotask(markComments); return; }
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
  'Cmd-L': 'jumpToLine', 'Ctrl-L': 'jumpToLine',
  'Cmd-Alt-[': (cm) => cm.foldCode(cm.getCursor(), null, 'fold'), 'Ctrl-Alt-[': (cm) => cm.foldCode(cm.getCursor(), null, 'fold'),
  'Cmd-Alt-]': (cm) => cm.foldCode(cm.getCursor(), null, 'unfold'), 'Ctrl-Alt-]': (cm) => cm.foldCode(cm.getCursor(), null, 'unfold'),
  'Cmd-Alt-/': () => toggleTexComment(), 'Ctrl-Alt-/': () => toggleTexComment(),
});

document.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); openSearch(); return; }
  // ⌘P would print; here it goes to a file, and with ⇧ to a command.
  if (mod && !e.altKey && e.key.toLowerCase() === 'p') { e.preventDefault(); openPalette(e.shiftKey ? '>' : ''); return; }
  // ⌘⌥M in the editor is CodeMirror's; anywhere else it comments on a PDF selection.
  if (mod && e.altKey && e.code === 'KeyM' && !cm.hasFocus()) { e.preventDefault(); commentFromPdf(); return; }
  const typing = cm.hasFocus() || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  if (e.altKey && e.key === 'ArrowLeft' && !typing && view.back.length) { e.preventDefault(); $('pdfBack').click(); }
  // ⌥ turns F into ƒ on a Mac, hence e.code. Focus decides which pane gets searched.
  if (mod && !e.shiftKey && e.code === 'KeyF') {
    e.preventDefault();
    if ($('code').closest('.pane').contains(document.activeElement)) openFind(e.altKey);
    else { $('pdfFind').focus(); $('pdfFind').select(); }
  }
  if (mod && e.key.toLowerCase() === 'g') { e.preventDefault(); findGo(e.shiftKey ? -1 : 1); }
  // ⌘W belongs to the browser; ⌥W types ∑ on a Mac, hence e.code.
  if (e.altKey && !mod && e.code === 'KeyW') { e.preventDefault(); closeFile(); }
  if (mod && e.key === 'b') { e.preventDefault(); $('toggleFiles').click(); }
  if (mod && e.shiftKey && e.code === 'Period') { e.preventDefault(); $('toggleFocus').click(); }
  if (mod && (e.key === ',' || e.key === '<' || (e.shiftKey && e.code === 'Comma'))) { e.preventDefault(); openPrefs(); }
  if (mod && !e.altKey && e.key === '/') { e.preventDefault(); openModal('shortcuts'); }
  if (mod && e.key === 's') { e.preventDefault(); compile(); }
  if (mod && e.key === 'k') { e.preventDefault(); openKbar(); }
  if (mod && e.shiftKey && e.key === 'Enter') { e.preventDefault(); findInPdf(); }
  if (e.key === 'Escape') { $('ctxMenu').hidden = true; $('tip').hidden = true; }
  if (e.key === 'Escape' && !$('dialog').hidden) closeDialog($('dlgInput').hidden ? false : null);
  if (e.key === 'Escape' && !$('prefs').hidden) closeModal('prefs');
  if (e.key === 'Escape' && !$('shortcuts').hidden) closeModal('shortcuts');
  if (e.key === 'Escape' && !$('palette').hidden) closeModal('palette');
  if (e.key === 'Escape' && !$('projects').hidden) closeModal('projects');
  if (e.key === 'Escape' && !$('revision').hidden) closeModal('revision');
  if (e.key === 'Escape' && !$('conflict').hidden) closeModal('conflict');
});

$('compile').onclick = compile;
if ($('emptyCompile')) $('emptyCompile').onclick = compile;
const toggleProblems = () => {
  const bar = $('logbar');
  if (!bar.children.length) return;
  bar.hidden = !bar.hidden;
  if (!bar.hidden) bar.scrollIntoView({ block: 'nearest' });
};
$('tErr').onclick = toggleProblems;
$('tErr').onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleProblems(); } };
$('toggleFocus').onclick = () => {
  const on = document.body.classList.toggle('focus-mode');
  $('toggleFocus').classList.toggle('on', on);
  $('toggleFocus').setAttribute('aria-pressed', String(on));
  if (on) ambient.stop?.(); else ambient.start?.();
  cm.refresh();
  if (state.pdf && view.fitWidth) setTimeout(() => renderPdf(`/out/${state.pdf}?t=${Date.now()}`), 220);
};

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
  if (showing) { $('prompt').focus(); showSelChip(); }
  if (state.pdf && view.fitWidth) setTimeout(() => renderPdf(`/out/${state.pdf}?t=${Date.now()}`), 220);
};
$('newFolderFile').onclick = async () => {
  const name = await uiPrompt({ title: 'New file', message: 'Include a folder path to create subdirectories automatically.',
    value: 'chapters/intro.tex', placeholder: 'chapters/intro.tex', okLabel: 'Create' });
  if (!name?.trim()) return;
  try {
    const r = await api('POST', '/api/file', { name: name.trim() });
    await openFile(r.name); loadIndex();
  } catch (e) { setStatus(e.message, 'err'); }
};

$('toggleFiles').onclick = () => {
  const on = $('side').hidden;
  $('side').hidden = !on;
  $('toggleFiles').classList.toggle('on', on);
  $('grid').classList.toggle('with-files', on);
  if (state.pdf && view.fitWidth) setTimeout(() => renderPdf(`/out/${state.pdf}?t=${Date.now()}`), 220);
};
const THEMES = ['glass', 'dark', 'light'];
const THEME_LABELS = { glass: 'Liquid Glass', dark: 'Obsidian Dark', light: 'Archival Paper' };
function setTheme(name) {
  const next = THEMES.includes(name) ? name : 'glass';
  document.documentElement.dataset.theme = next;
  if ($('prefTheme')) $('prefTheme').value = next;
  try { localStorage.setItem('theme', next); } catch {}
  window.ipc?.postMessage(`theme:${next}`);
  return next;
}
$('theme').onclick = () => {
  const cur = document.documentElement.dataset.theme || 'glass';
  const next = setTheme(THEMES[(THEMES.indexOf(cur) + 1) % THEMES.length]);
  setStatus(`Theme: ${THEME_LABELS[next]}`, 'ok');
};

let fitTimer;
addEventListener('resize', () => {
  if (!state.pdf || !view.fitWidth) return;
  clearTimeout(fitTimer);
  fitTimer = setTimeout(() => renderPdf(`/out/${state.pdf}?t=${Date.now()}`), 250);
});

/* ══ panel widths ═══════════════════════════════════════════════ */
// Both side panels and the source/PDF split are dragged from their edges and come back
// as they were left. Widths are CSS variables, so the grid never needs rewriting.
const PANELS = { side: [216, 180, 520], ai: [352, 300, 760] };        // default, least, most
const rootStyle = document.documentElement.style;
const refit = () => { if (state.pdf && view.fitWidth) renderPdf(`/out/${state.pdf}?t=${Date.now()}`); };

function setPanel(name, px) {
  const [normal, least, most] = PANELS[name];
  // Never so wide that the document itself is squeezed out.
  const w = Math.round(Math.max(least, Math.min(px || normal, most, innerWidth * 0.45)));
  rootStyle.setProperty(`--${name}`, `${w}px`);
  $(`${name}Grip`).setAttribute('aria-valuenow', String(w));
  pref(`w-${name}`, String(w));
  return w;
}

function setSplit(pct) {
  const p = Math.min(85, Math.max(15, pct || 50));
  rootStyle.setProperty('--ed', `${p}fr`);
  rootStyle.setProperty('--pv', `${100 - p}fr`);
  pref('split', String(Math.round(p)));
}

function dragEdge(grip, toValue, apply, reset) {
  grip.onmousedown = (e) => {
    e.preventDefault();
    grip.classList.add('dragging');
    const move = (ev) => apply(toValue(ev.clientX));
    const up = () => {
      grip.classList.remove('dragging');
      removeEventListener('mousemove', move); removeEventListener('mouseup', up);
      refit();
    };
    addEventListener('mousemove', move); addEventListener('mouseup', up);
  };
  grip.ondblclick = () => { apply(reset); refit(); };
}
const shown = (id) => ($(id).hidden ? 0 : $(id).offsetWidth);
dragEdge($('sideGrip'), (x) => x, (w) => setPanel('side', w), PANELS.side[0]);
dragEdge($('aiGrip'), (x) => innerWidth - x, (w) => setPanel('ai', w), PANELS.ai[0]);
dragEdge($('handle'), (x) => ((x - shown('side')) / (innerWidth - shown('side') - shown('ai'))) * 100, setSplit, 50);
// Arrow keys do what the drag does, a step at a time.
for (const [name, dir] of [['side', 1], ['ai', -1]]) {
  $(`${name}Grip`).onkeydown = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    setPanel(name, shown(name) + (e.key === 'ArrowRight' ? 16 : -16) * dir);
    refit();
  };
}
setPanel('side', Number(pref('w-side'))); setPanel('ai', Number(pref('w-ai'))); setSplit(Number(pref('split')));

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
      const { unknown, available } = window.__texeriaDesktop?.spellCheck
        ? await window.__texeriaDesktop.spellCheck(unasked)
        : await api('POST', '/api/spell', { words: unasked });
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
function showMenu(x, y, items, above = false) {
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
  menu.style.top = `${above ? Math.max(6, y - r.height) : Math.min(y, innerHeight - r.height - 6)}px`;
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
    const { suggestions = [] } = await (window.__texeriaDesktop?.spellSuggest
      ? window.__texeriaDesktop.spellSuggest(text)
      : api('POST', '/api/spell/suggest', { word: text })).catch(() => ({}));
    for (const s of suggestions) items.push([s, () => cm.replaceRange(s, word.anchor, word.head), 'strong']);
    if (!suggestions.length) items.push(['No suggestions', () => {}, 'muted']);
    items.push([`Add “${text}” to dictionary`, async () => {
      if (window.__texeriaDesktop?.spellLearn) window.__texeriaDesktop.spellLearn(text);
      else await api('POST', '/api/spell/add', { word: text });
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
  if (!k) { const math = mathAt(pos); return math && [['math', math]]; }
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

// The math under this position, if any, ready for KaTeX.
// ponytail: looks 40 lines either way and pairs $ signs from there, so a window that
// opens inside a $$ block or after a "$" in a comment can pair them wrongly.
const MATH_RE = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|(\\begin\{(equation|align|alignat|gather|multline|flalign|eqnarray)\*?\}[\s\S]+?\\end\{\4\*?\})|\\\(([\s\S]+?)\\\)|(?<!\\)\$((?:\\.|[^$\\])+?)\$/g;
function mathAt(pos) {
  const first = Math.max(cm.firstLine(), pos.line - 40), last = Math.min(cm.lastLine(), pos.line + 40);
  const text = cm.getRange({ line: first, ch: 0 }, { line: last, ch: cm.getLine(last).length });
  const at = cm.indexFromPos(pos) - cm.indexFromPos({ line: first, ch: 0 });
  for (const m of text.matchAll(MATH_RE)) {
    if (at < m.index || at > m.index + m[0].length) continue;
    const tex = (m[1] ?? m[2] ?? m[3] ?? m[5] ?? m[6]).replace(/\\label\{[^}]*\}/g, '')
      // KaTeX has no multline, flalign or eqnarray; their nearest relatives read the same.
      // Starred, because an equation number means nothing in a preview.
      .replace(/\\(begin|end)\{(equation|align|alignat|gather|multline|flalign|eqnarray)\*?\}/g,
        (_, be, n) => `\\${be}{${n === 'multline' ? 'gather' : /flalign|eqnarray/.test(n) ? 'align' : n}*}`);
    return { tex, display: m[5] === undefined && m[6] === undefined };
  }
  return null;
}

// Rows are [tag(.class), text]; a "math" row is typeset, with the project's own
// \newcommand definitions expanded as TeX would.
function showTip(rows, x, y) {
  const tip = $('tip');
  tip.textContent = '';
  for (const [tag, text] of rows) {
    const [name, cls] = tag.split('.');
    const el = document.createElement(name === 'math' ? 'div' : name);
    if (cls) el.className = cls;
    if (name === 'math') {
      katex.render(text.tex, el, { displayMode: text.display, throwOnError: false, strict: 'ignore',
        macros: Object.fromEntries(state.index.macros.map(m => ['\\' + m.name, m.body])) });
    } else el.textContent = text;
    tip.append(el);
  }
  tip.classList.toggle('wide', rows.some(r => r[0] === 'math'));
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tip.style.left = `${Math.max(8, Math.min(x + 12, innerWidth - r.width - 8))}px`;
  tip.style.top = `${y + 18 + r.height > innerHeight ? y - r.height - 10 : y + 18}px`;
}

let tipTimer;
cm.getWrapperElement().addEventListener('mousemove', (e) => {
  clearTimeout(tipTimer);
  const { clientX: x, clientY: y } = e;
  const bar = e.target.closest?.('.diag-bar');
  tipTimer = setTimeout(() => {
    const rows = bar ? bar.rows : tipFor(cm.coordsChar({ left: x, top: y }));
    if (rows) showTip(rows, x, y); else $('tip').hidden = true;
  }, 280);
});
cm.getWrapperElement().addEventListener('mouseleave', () => { clearTimeout(tipTimer); $('tip').hidden = true; });
cm.on('keydown', () => { $('tip').hidden = true; });

/* ══ button tooltips ════════════════════════════════════════════ */
{
  const uiTip = $('uiTip');
  const TIP_SEL = 'button, a.btn, label.btn, [role="button"]';
  let uiTipTimer = null, uiTipTarget = null;

  const restoreTitle = (el) => {
    if (el?.dataset.tip != null) {
      el.setAttribute('title', el.dataset.tip);
      delete el.dataset.tip;
    }
  };
  const hideUiTip = () => {
    clearTimeout(uiTipTimer);
    uiTipTimer = null;
    if (uiTip) uiTip.hidden = true;
    restoreTitle(uiTipTarget);
    uiTipTarget = null;
  };
  const showUiTip = (el, text) => {
    if (!uiTip || !el.isConnected || !text) return;
    uiTip.textContent = '';
    const m = text.match(/^(.*?)\s+\(([⌘⇧⌥⌃↵←→↑↓.\w,/]+)\)$/);
    if (m) {
      uiTip.append(document.createTextNode(m[1]));
      const k = document.createElement('kbd');
      k.textContent = m[2];
      uiTip.append(k);
    } else {
      uiTip.textContent = text;
    }
    uiTip.hidden = false;
    const rect = el.getBoundingClientRect();
    const tr = uiTip.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left + rect.width / 2 - tr.width / 2, innerWidth - tr.width - 8));
    const below = rect.bottom + 8 + tr.height <= innerHeight - 8;
    const top = below ? rect.bottom + 8 : Math.max(8, rect.top - tr.height - 8);
    uiTip.style.left = `${left}px`;
    uiTip.style.top = `${top}px`;
  };
  const armUiTip = (el, delay) => {
    const text = el.getAttribute('title') || el.dataset.tip;
    if (!text) return;
    if (uiTipTarget && uiTipTarget !== el) hideUiTip();
    uiTipTarget = el;
    if (el.hasAttribute('title')) {
      el.dataset.tip = text;
      el.removeAttribute('title');
    }
    clearTimeout(uiTipTimer);
    uiTipTimer = setTimeout(() => showUiTip(el, text), delay);
  };

  document.addEventListener('pointerover', (e) => {
    const el = e.target.closest?.(TIP_SEL);
    if (!el || el === uiTipTarget) return;
    if (el.hasAttribute('title') || el.dataset.tip) armUiTip(el, 240);
  });
  document.addEventListener('pointerout', (e) => {
    if (!uiTipTarget) return;
    if (!e.relatedTarget || !uiTipTarget.contains(e.relatedTarget)) hideUiTip();
  });
  document.addEventListener('focusin', (e) => {
    const el = e.target.closest?.(TIP_SEL);
    if (el && el.matches(':focus-visible') && (el.hasAttribute('title') || el.dataset.tip)) armUiTip(el, 80);
  });
  document.addEventListener('focusout', hideUiTip);
  document.addEventListener('pointerdown', hideUiTip, true);
  document.addEventListener('keydown', hideUiTip, true);
  window.addEventListener('scroll', hideUiTip, true);
}

/* ══ label rename ═══════════════════════════════════════════════ */
// Every file is rewritten on the server. A dry run first, so the author sees how far
// it reaches before anything changes, and snapshots on both sides make it undoable.
async function renameLabelFlow(from) {
  const to = (await uiPrompt({ title: `Rename label “${from}”`, message: 'Updates the definition and every \\ref / \\eqref / \\autoref across the project.',
    value: from, okLabel: 'Continue' }))?.trim();
  if (!to || to === from) return;
  try {
    if (state.dirty) await save();
    const { changes } = await api('POST', '/api/labels/rename', { from, to, dry: true });
    const n = changes.reduce((s, c) => s + c.count, 0);
    if (!n) return setStatus(`no “${from}” found`, 'err');
    const list = changes.map(c => `  ${c.file} (${c.count})`).join('\n');
    if (!(await uiConfirm({ title: `Rename “${from}” → “${to}”?`, message: `This will update ${n} place${n > 1 ? 's' : ''}:\n\n${list}`,
      hint: 'Snapshotted to History before rewriting.', okLabel: 'Rename' }))) return;
    await api('POST', '/api/labels/rename', { from, to });
    if (changes.some(c => c.file === state.file)) await reloadFromDisk();
    loadIndex();
    setStatus(`renamed ${from} → ${to} (${n})`, 'ok');
    showToast(`Renamed ${from} → ${to} (${n})`, 'ok');
  } catch (err) { setStatus(err.message, 'err'); }
}

/* ══ history ════════════════════════════════════════════════════ */
let revision = null;

async function loadHistory() {
  const box = $('history');
  box.textContent = '';
  if (state.git?.isRepo) {
    const bar = el('div', 'hist-mode');
    const bHist = el('button', state.historyMode === 'history' ? 'on' : '', 'TeXeria');
    const bGit = el('button', state.historyMode === 'git' ? 'on' : '', `Git (${state.git.branch || 'HEAD'})`);
    bHist.type = bGit.type = 'button';
    bHist.onclick = () => { state.historyMode = 'history'; loadHistory(); };
    bGit.onclick = () => { state.historyMode = 'git'; loadHistory(); };
    bar.append(bHist, bGit);
    box.append(bar);
  } else {
    state.historyMode = 'history';
  }
  const url = state.historyMode === 'git'
    ? `/api/git/log?file=${encodeURIComponent(state.file)}`
    : `/api/history?file=${encodeURIComponent(state.file)}`;
  const { entries } = await api('GET', url);
  if (!entries.length) { box.append(el('div', 'empty-note', 'No history yet.')); return; }
  for (const e of entries) {
    const b = document.createElement('button');
    b.className = 'rev';
    const t = document.createElement('b'); t.textContent = e.subject;
    const when = document.createElement('span');
    when.textContent = new Date(e.at).toLocaleString([], { month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit' }) + (e.refs ? ` · ${e.refs}` : '');
    b.append(t, when);
    b.onclick = () => showRevision({ ...e, source: state.historyMode });
    box.append(b);
  }
}

async function runLatexdiff(fromRev, source = 'history') {
  closeModal('revision');
  setStatus('compiling latexdiff redline PDF…', 'busy');
  buildRunning(true);
  try {
    if (state.dirty) await save();
    const r = await api('POST', '/api/latexdiff', { fromRev, toRev: 'WORKTREE', source });
    if (!r.pdf) throw new Error(r.errors?.[0]?.msg || 'latexdiff did not produce a PDF');
    await renderPdf(`/out/${r.pdf}?t=${Date.now()}`, false);
    setStatus(`showing latexdiff vs ${String(fromRev).slice(0, 7)}`, 'ok');
    showToast(`Redline PDF vs ${String(fromRev).slice(0, 7)}`, 'ok', 'Back to main PDF', () => {
      if (state.pdf) renderPdf(`/out/${state.pdf}?t=${Date.now()}`, false);
    });
  } catch (e) { setStatus(e.message, 'err'); }
  finally { buildRunning(false); }
}

$('revLatexdiff').onclick = () => {
  if (!revision) return;
  runLatexdiff(revision.hash, revision.source || 'history');
};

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

async function moveFlow(from, target = null) {
  const to = (target ?? await uiPrompt({ title: 'Rename or move', message: 'Include a folder in the path to move it. \\input and \\includegraphics references update automatically.',
    value: from, okLabel: 'Move' }))?.trim();
  if (!to || to === from) return;
  try {
    if (state.dirty) await save();
    const r = await api('POST', '/api/rename', { from, to });
    await afterMove(from, r.name);
    const n = r.changed.length;
    const msg = `Moved → ${r.name}${n ? ` · updated ${n} file${n > 1 ? 's' : ''}` : ''}`;
    setStatus(msg, 'ok');
    showToast(msg, 'ok');
  } catch (err) { setStatus(err.message, 'err'); showToast(err.message, 'err'); }
}

async function deleteFlow(name) {
  try {
    if (state.dirty) await save();
    const { tracked } = await api('POST', '/api/delete', { name, dry: true });
    const warn = tracked ? 'It can be undone immediately, and remains in History.'
                         : 'It is not in version history, so this cannot be undone.';
    if (!(await uiConfirm({ title: `Delete ${name}?`, message: warn, okLabel: 'Delete', danger: true }))) return;
    const { rev } = await api('POST', '/api/delete', { name });
    state.open = state.open.filter(n => n !== name);
    if (state.file === name) { state.dirty = false; await openFile(state.root !== name ? state.root : state.files.find(f => f !== name && f.endsWith('.tex')) || state.root); }
    await loadFiles(); loadIndex(); loadComments();
    if (rev) {
      const undo = async () => {
        await api('POST', '/api/history/restore', { rev, file: name });
        await openFile(name); loadIndex();
        setStatus(`restored ${name}`, 'ok');
        showToast(`Restored ${name}`, 'ok');
      };
      statusAction(`deleted ${name}`, 'Undo', undo);
      showToast(`Deleted ${name}`, '', 'Undo', undo);
    } else { setStatus(`deleted ${name}`, 'ok'); showToast(`Deleted ${name}`, 'ok'); }
  } catch (err) { setStatus(err.message, 'err'); showToast(err.message, 'err'); }
}

async function makeRoot(name) {
  const { root } = await api('POST', '/api/root', { name });
  state.root = root; showRoot(root); renderTree(state.files);
  setStatus(`root → ${root}`, 'ok');
  compile();
}

/* ══ find: in this file, and across the project ═════════════════ */
// One pattern builder for both, so they agree on what a match is; the project search
// sends the built pattern to the server instead of rebuilding it there.
// Returns null for no query and undefined for a pattern that does not parse.
function searchPattern(q, { cs, word, re }) {
  if (!q) return null;
  let src = re ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A whole word is one with no letter, digit or _ either side, in any alphabet.
  // \b would not do: it never matches before the backslash of \alpha.
  if (word) src = `(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])`;
  try { return new RegExp(src, `gmu${cs ? '' : 'i'}`); } catch { return undefined; }
}

// Three toggles, wired the same way for both searches.
function searchToggles(ids, opts, changed) {
  for (const [id, key] of Object.entries(ids)) {
    $(id).onclick = () => {
      opts[key] = !opts[key];
      $(id).setAttribute('aria-pressed', String(opts[key]));
      changed();
    };
  }
}

/* ── in this file ── */
const find = { opts: { cs: false, word: false, re: false }, re: null, hits: [], overlay: null, anchor: 0 };
const FIND_CAP = 20000;

// Every match in the buffer as [start, end) offsets: one pass of the pattern over the
// text. Only the visible lines are ever painted, by the overlay below.
function findScan() {
  if (find.overlay) { cm.removeOverlay(find.overlay); find.overlay = null; }
  const re = searchPattern($('findInput').value, find.opts);
  $('findInput').classList.toggle('bad', re === undefined);
  find.re = re || null;
  find.hits = [];
  if (!re) return;
  const text = cm.getValue();
  for (let m; find.hits.length < FIND_CAP && (m = re.exec(text));) {
    if (!m[0]) { re.lastIndex++; continue; }        // an empty match would never advance
    find.hits.push([m.index, m.index + m[0].length]);
  }
  if ($('findbar').hidden) return;
  const line = new RegExp(re.source, re.flags);
  find.overlay = { token(stream) {
    line.lastIndex = stream.pos;
    const m = line.exec(stream.string);
    if (!m) { stream.skipToEnd(); return null; }
    if (m.index > stream.pos) { stream.pos = m.index; return null; }
    if (!m[0]) { stream.next(); return null; }
    stream.pos += m[0].length;
    return 'find';
  } };
  cm.addOverlay(find.overlay);
}

// The first match starting at or after an offset (binary search; matches are in order).
function findFrom(pos) {
  let lo = 0, hi = find.hits.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (find.hits[mid][0] < pos) lo = mid + 1; else hi = mid; }
  return lo;
}

const selOffsets = () => [cm.indexFromPos(cm.getCursor('from')), cm.indexFromPos(cm.getCursor('to'))];
// Which match the selection is exactly on, or -1.
function findCurrent() {
  const [from, to] = selOffsets(), i = findFrom(from);
  return find.hits[i] && find.hits[i][0] === from && find.hits[i][1] === to ? i : -1;
}

function findCount() {
  const n = find.hits.length, i = findCurrent(), total = n >= FIND_CAP ? `${FIND_CAP}+` : String(n);
  $('findCount').textContent = !$('findInput').value ? '' : find.re === null ? 'bad pattern'
    : !n ? 'no matches' : i < 0 ? total : `${i + 1}/${total}`;
}

function findShow(i) {
  const [s, e] = find.hits[i], from = cm.posFromIndex(s), to = cm.posFromIndex(e);
  cm.setSelection(from, to);
  cm.scrollIntoView({ from, to }, 120);
  findCount();
}

// Next or previous from where the selection is, wrapping at the ends.
function findGo(dir = 1) {
  if ($('findbar').hidden) findScan();            // ⌘G with the bar closed: the text may have changed
  const n = find.hits.length;
  if (!n) return findCount();
  const [from, to] = selOffsets();
  findShow(dir > 0 ? findFrom(to) % n : (findFrom(from) - 1 + n) % n);
  find.anchor = find.hits[findCurrent()][0];
}

// As the query is typed: the first match at or after where the search began, so the
// view does not hop forward a match with every keystroke.
function findLive() {
  findScan();
  if (find.hits.length) findShow(findFrom(find.anchor) % find.hits.length); else findCount();
}

function showReplace(on) {
  $('replaceRow').hidden = !on;
  $('findMore').setAttribute('aria-expanded', String(on));
  cm.refresh();
}

function openFind(withReplace = false) {
  const sel = cm.getSelection();
  $('findbar').hidden = false;
  if (withReplace) showReplace(true);
  if (sel && !sel.includes('\n')) $('findInput').value = sel;
  find.anchor = selOffsets()[0];
  findScan(); findCount();
  cm.refresh();                                   // the editor just lost a row of height
  (withReplace && $('findInput').value ? $('replaceInput') : $('findInput')).focus();
  $('findInput').select();
}

function closeFind() {
  $('findbar').hidden = true;
  if (find.overlay) { cm.removeOverlay(find.overlay); find.overlay = null; }
  cm.refresh();
  cm.focus();
}

// What a match becomes. In regex mode $1…$99, $& and $$ are expanded from the match as
// it was found in the document, so lookarounds and whole-word matching still hold.
const replacement = (m) => (find.opts.re
  ? $('replaceInput').value.replace(/\$(\$|&|\d{1,2})/g, (_, k) => (k === '$' ? '$' : k === '&' ? m[0] : m[k] ?? ''))
  : $('replaceInput').value);

function replaceOne() {
  const i = findCurrent();
  if (i < 0) return findGo(1);                    // not on a match yet: go to one first
  const [s, e] = find.hits[i];
  find.re.lastIndex = s;
  const text = replacement(find.re.exec(cm.getValue()));
  cm.replaceRange(text, cm.posFromIndex(s), cm.posFromIndex(e));
  cm.setCursor(cm.posFromIndex(s + text.length));
  findScan();
  findGo(1);
}

// Back to front, so earlier offsets stay true, and in one operation: one ⌘Z undoes it all.
function replaceAll() {
  findScan();
  const re = find.re;
  if (!re || !find.hits.length) return findCount();
  const text = cm.getValue(), edits = [];
  re.lastIndex = 0;
  for (let m; edits.length < FIND_CAP && (m = re.exec(text));) {
    if (!m[0]) { re.lastIndex++; continue; }
    edits.push([m.index, m.index + m[0].length, replacement(m)]);
  }
  cm.operation(() => {
    for (let i = edits.length - 1; i >= 0; i--) {
      cm.replaceRange(edits[i][2], cm.posFromIndex(edits[i][0]), cm.posFromIndex(edits[i][1]), '+replaceAll');
    }
  });
  findScan(); findCount();
  setStatus(`replaced ${edits.length} match${edits.length > 1 ? 'es' : ''} — ⌘Z to undo`, 'ok');
}

let findTimer2;
$('findInput').oninput = findLive;
searchToggles({ findCase: 'cs', findWord: 'word', findRegex: 're' }, find.opts, findLive);
$('findNext').onclick = () => findGo(1);
$('findPrev').onclick = () => findGo(-1);
$('findClose').onclick = closeFind;
$('findMore').onclick = () => showReplace($('replaceRow').hidden);
$('replaceOne').onclick = replaceOne;
$('replaceAll').onclick = replaceAll;
$('findInput').onkeydown = (e) => {
  if (e.key === 'Enter') { e.preventDefault(); findGo(e.shiftKey ? -1 : 1); }
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFind(); }
};
$('replaceInput').onkeydown = (e) => {
  if (e.key === 'Enter') { e.preventDefault(); (e.metaKey || e.ctrlKey) ? replaceAll() : replaceOne(); }
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFind(); }
};
// While the bar is open the matches follow the text: edits, and a different file.
cm.on('change', () => {
  if ($('findbar').hidden) return;
  clearTimeout(findTimer2);
  findTimer2 = setTimeout(() => { findScan(); findCount(); }, 150);
});
cm.on('cursorActivity', () => { if (!$('findbar').hidden) findCount(); });

/* ── across the project ── */
const psearch = { opts: { cs: false, word: false, re: false }, hits: [], at: -1 };

function openSearch() {
  if ($('side').hidden) $('toggleFiles').click();
  document.querySelector('.side-tab[data-tab="files"]').click();
  const q = cm.somethingSelected() && !cm.getSelection().includes('\n') ? cm.getSelection() : null;
  if (q) { $('projSearch').value = q; runSearch(); }
  $('projSearch').focus(); $('projSearch').select();
}

let searchTimer, searchGen = 0;
async function runSearch(keepPlace = false) {
  const q = $('projSearch').value, gen = ++searchGen;
  const box = $('searchResults');
  $('tree').hidden = !!q; box.hidden = !q; $('searchOpts').hidden = !q;
  $('projSearchCount').textContent = ''; $('projSearchSum').textContent = '';
  if (!q) { psearch.hits = []; return; }
  const note = (text) => { const n = el('div', 'empty-note', text); box.replaceChildren(n); psearch.hits = []; };
  const re = searchPattern(q, psearch.opts);
  if (!re) return note('That pattern is not a valid regular expression.');
  if (state.dirty) await save();          // the server searches what is on disk
  const { hits, capped } = await api('POST', '/api/search', { source: re.source, flags: re.flags });
  if (gen !== searchGen) return;          // a newer keystroke already won
  if (!hits.length) return note('No matches.');
  const keep = box.scrollTop;             // a re-run after a save must not lose the place
  psearch.hits = hits; psearch.at = keepPlace ? Math.min(psearch.at, hits.length - 1) : -1;
  const perFile = new Map();
  for (const h of hits) perFile.set(h.file, (perFile.get(h.file) || 0) + 1);
  $('projSearchCount').textContent = `${hits.length}${capped ? '+' : ''}`;
  $('projSearchSum').textContent = `${hits.length}${capped ? '+' : ''} in ${perFile.size} file${perFile.size > 1 ? 's' : ''}`;
  const frag = document.createDocumentFragment();
  let file = null;
  hits.forEach((h, i) => {
    if (h.file !== file) {
      file = h.file;
      frag.append(el('div', 'hit-file', el('b', '', String(perFile.get(file))), file));
    }
    const b = el('button', i === psearch.at ? 'hit on' : 'hit', el('b', '', String(h.line)),
      el('span', '', (h.at && h.col > h.at ? '…' : '') + h.text.slice(0, h.at).trimStart(),
        el('mark', '', h.text.slice(h.at, h.at + h.len)), h.text.slice(h.at + h.len)));
    b.title = `${h.file}:${h.line}`;
    b.onclick = () => goToHit(i);
    frag.append(b);
  });
  box.replaceChildren(frag);
  box.scrollTop = keep;
}

// Opens the file and selects exactly what matched, however many lines it spans.
async function goToHit(i) {
  const h = psearch.hits[i];
  if (!h) return;
  psearch.at = i;
  const rows = $('searchResults').querySelectorAll('.hit');
  rows.forEach((r, j) => r.classList.toggle('on', j === i));
  rows[i]?.scrollIntoView({ block: 'nearest' });
  if (h.file !== state.file) await openFile(h.file);
  const from = { line: h.line - 1, ch: h.col }, to = cm.posFromIndex(cm.indexFromPos(from) + h.len);
  cm.setSelection(from, to);
  cm.scrollIntoView({ from, to }, 160);
}

$('projSearch').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => runSearch(), 150); };
searchToggles({ psCase: 'cs', psWord: 'word', psRegex: 're' }, psearch.opts, () => runSearch());
// ↵ walks the results without leaving the field; ⇧↵ walks back.
$('projSearch').onkeydown = (e) => {
  const n = psearch.hits.length;
  if (e.key === 'Enter' && n) { e.preventDefault(); goToHit((psearch.at + (e.shiftKey ? n - 1 : 1) + (psearch.at < 0 && e.shiftKey ? 1 : 0)) % n); }
  if (e.key === 'Escape') { e.preventDefault(); $('projSearch').value = ''; runSearch(); cm.focus(); }
};

/* ══ comments ═══════════════════════════════════════════════════ */
// Kept beside the source in .texeria-comments.json, never in it: a comment must not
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
  act('Delete', async () => (await uiConfirm({ title: 'Delete comment?', message: 'This removes the comment from .texeria-comments.json.', okLabel: 'Delete', danger: true })) && commentsApi({ remove: c.id }));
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

/* ══ how this project compiles ══════════════════════════════════ */
const ENGINE_NAMES = { pdflatex: 'pdfLaTeX', xelatex: 'XeLaTeX', lualatex: 'LuaLaTeX' };
const syncEngineUi = (engine) => {
  $('engine').value = engine;
  if ($('engineLabel')) $('engineLabel').textContent = ENGINE_NAMES[engine] || engine;
};
async function setEngine(engine, thenCompile = false) {
  syncEngineUi(engine);
  await api('POST', '/api/config', { engine }).catch(e => setStatus(e.message, 'err'));
  if (thenCompile) compile();
}
$('engine').onchange = (e) => setEngine(e.target.value);
if ($('engineBtn')) {
  $('engineBtn').onclick = () => {
    const cur = $('engine').value;
    const r = $('engineBtn').getBoundingClientRect();
    showMenu(r.left, r.bottom + 5, [
      ['TeX engine', () => {}, 'muted'],
      ...Object.entries(ENGINE_NAMES).map(([id, label]) => [
        `${cur === id ? '✓ ' : '   '}${label}`,
        () => setEngine(id, true),
        cur === id ? 'strong' : '',
      ]),
    ]);
  };
}

async function toggleShellEscape() {
  const on = !state.shellEscape;
  if (on && !(await uiConfirm({ title: 'Enable shell-escape for this project?',
    message: 'Shell-escape lets this document run programs on your machine while it compiles (needed by minted and a few other packages).',
    hint: 'Applies to this project only.', okLabel: 'Enable', danger: true }))) return;
  try {
    state.shellEscape = (await api('POST', '/api/config', { shellEscape: on })).shellEscape;
    setStatus(`shell-escape ${state.shellEscape ? 'on' : 'off'} for this project`, 'ok');
    showToast(`Shell-escape ${state.shellEscape ? 'enabled' : 'disabled'}`, 'ok');
    if ($('prefShell')) $('prefShell').textContent = state.shellEscape ? 'On' : 'Off';
  } catch (e) { setStatus(e.message, 'err'); }
}

/* ══ command palette ════════════════════════════════════════════ */
// One box, three lists: files as typed, ">" for commands, "@" for sections and labels.
const COMMANDS = () => [
  ['Compile', '⌘S', compile],
  ['Compile with pdfLaTeX', '', () => setEngine('pdflatex', true)],
  ['Compile with XeLaTeX', '', () => setEngine('xelatex', true)],
  ['Compile with LuaLaTeX', '', () => setEngine('lualatex', true)],
  [`Draft compile mode: turn ${state.draft ? 'off' : 'on'}`, '', toggleDraftMode],
  ['Add citation (DOI / arXiv / title)…', '⌘⇧B', openBibModal],
  ['Audit citations (Crossref / arXiv)…', '', () => { openBibModal(); runBibAudit(); }],
  ['Sync Zotero bibliography…', '', () => { openBibModal(); runZoteroSync(); }],
  ['Format document (indent & align tables)', '⌘⇧I', formatDocument],
  ['Comment / uncomment lines', '⌘⌥/', toggleTexComment],
  ['Align table / align columns', '', alignTableSelection],
  ['Convert CSV/TSV selection to booktabs table', '', convertSelectionToTable],
  ['Pre-flight academic check…', '', openPreflightModal],
  ['Export submission bundle (arXiv / camera-ready)…', '', openExportModal],
  ['Compare PDF with last revision (latexdiff)', '', () => quickLatexdiff()],
  ['Select next occurrence (multi-cursor)', '⌘D', () => selectNextOccurrence(cm)],
  [`Live display-math preview: turn ${pref('liveMath') === 'on' ? 'off' : 'on'}`, '', () => setLiveMath(pref('liveMath') !== 'on')],
  [`Vim keymap: turn ${pref('vim') === 'on' ? 'off' : 'on'}`, '', () => setVimMode(pref('vim') !== 'on')],
  ['Save current project as template…', '', saveAsTemplate],
  ['Go to line…', '⌘L', () => cm.execCommand('jumpToLine')],
  ['Find in this file', '⌘F', () => openFind()],
  ['Find and replace in this file', '⌘⌥F', () => openFind(true)],
  ['Search the project', '⌘⇧F', openSearch],
  ['Find in the PDF', '', () => { $('pdfFind').focus(); $('pdfFind').select(); }],
  ['Show the cursor in the PDF', '⌘⇧↵', () => findInPdf()],
  ['Ask Claude about the selection', '⌘K', () => openKbar()],
  ['Comment on the selection', '⌘⌥M', startComment],
  ['Fold here', '⌘⌥[', () => cm.foldCode(cm.getCursor(), null, 'fold')],
  ['Fold every section', '', () => cm.execCommand('foldAll')],
  ['Unfold everything', '', () => cm.execCommand('unfoldAll')],
  ['Toggle files and outline', '⌘B', () => $('toggleFiles').click()],
  ['Toggle focus mode', '⌘⇧.', () => $('toggleFocus').click()],
  ['Toggle two-page PDF spread', '', () => $('pdfSpread')?.click()],
  ['Settings / Preferences…', '⌘⇧,', openPrefs],
  ['Keyboard shortcuts', '⌘/', () => openModal('shortcuts')],
  ['Toggle the assistant', '', () => $('toggleAi').click()],
  ...Object.entries(WHO).filter(([k]) => k !== provider()).map(([k, name]) =>
    [`Assistant: use ${name}`, '', () => $('aiProvider').onchange({ target: { value: k } })]),
  ...THEMES.filter(t => t !== (document.documentElement.dataset.theme || 'glass')).map(t =>
    [`Theme: ${THEME_LABELS[t]}`, '', () => { setTheme(t); setStatus(`Theme: ${THEME_LABELS[t]}`, 'ok'); }]),
  [`Ambient motion: turn ${document.body.classList.contains('no-ambient') ? 'on' : 'off'}`, '', () => setAmbient(document.body.classList.contains('no-ambient'))],
  [`Auto-compile: turn ${$('auto').checked ? 'off' : 'on'}`, '', () => $('auto').click()],
  [`Style hints: turn ${pref('hints') === 'off' ? 'on' : 'off'}`, 'chktex', () => { pref('hints', pref('hints') === 'off' ? 'on' : 'off'); paintDiag(); }],
  [`Shell-escape: turn ${state.shellEscape ? 'off' : 'on'} for this project`, '', toggleShellEscape],
  ['New file…', '', () => $('newFolderFile').click()],
  ['Open a project…', '', () => $('project').click()],
  ['Make this file the root document', '', () => $('setRoot').click()],
  ['Close this file', '⌥W', () => closeFile()],
  ['Download the PDF', '', () => $('download').click()],
  ['New project…', '', newProject],
  ['Home / Landing page', '', () => { location.href = '/'; }],
  ['Show the project in Finder', '', revealProject],
];

// Higher is better, -1 is no match. A run of letters beats scattered ones, and a hit in
// the file name itself beats one in a folder above it.
function fuzzy(q, text) {
  if (!q) return 0;
  const t = text.toLowerCase(), base = t.lastIndexOf('/') + 1;
  let at = t.indexOf(q, base);
  if (at >= 0) return 3000 - (at - base);
  if ((at = t.indexOf(q)) >= 0) return 2000 - at;
  let from = 0, first = -1;
  for (const c of q) {
    from = t.indexOf(c, from);
    if (from < 0) return -1;
    if (first < 0) first = from;
    from++;
  }
  return 1000 - (from - first);
}

function paletteRows(value) {
  const mode = '>@'.includes(value[0]) ? value[0] : '';
  const q = value.slice(mode.length).trim().toLowerCase();
  const at = (x) => `${x.file}:${x.line}`;
  const rows = mode === '>' ? COMMANDS().map(([text, hint, run]) => ({ text, hint, run }))
    : mode === '@' ? [
        ...state.index.sections.map(x => ({ text: x.title, hint: `${x.level} · ${at(x)}`, run: () => goToError(x) })),
        ...state.index.labels.map(x => ({ text: x.key, hint: `${x.desc} · ${at(x)}`, run: () => goToError(x) }))]
    : state.files.map(f => ({ text: f, hint: f === state.root ? 'root document' : '',
        run: () => openFile(f).catch(e => setStatus(e.message, 'err')) }));
  return rows.map((r, i) => ({ ...r, score: fuzzy(q, r.text), i }))
    .filter(r => r.score >= 0).sort((a, b) => b.score - a.score || a.i - b.i).slice(0, 60);
}

const palette = { rows: [], at: 0 };
function renderPalette() {
  palette.rows = paletteRows($('palInput').value);
  palette.at = Math.min(palette.at, Math.max(palette.rows.length - 1, 0));
  const box = $('palList');
  box.textContent = '';
  palette.rows.forEach((r, i) => {
    const b = el('button', i === palette.at ? 'on' : '', r.text);
    b.type = 'button'; b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(i === palette.at));
    if (r.hint) b.append(el('span', '', r.hint));
    b.onclick = () => { closeModal('palette'); r.run(); };
    box.append(b);
  });
  if (!palette.rows.length) box.append(el('div', 'empty-note', 'Nothing matches.'));
  box.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
}

function openPalette(prefix = '') {
  if (state.dirty) save();                 // the index it lists is read from disk
  if ($('palette').hidden) openModal('palette');
  $('palInput').value = prefix;
  $('palInput').focus();
  palette.at = 0;
  renderPalette();
}
$('palInput').oninput = () => { palette.at = 0; renderPalette(); };
$('palInput').onkeydown = (e) => {
  const n = palette.rows.length;
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && n) {
    e.preventDefault();
    palette.at = (palette.at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
    renderPalette();
  }
  if (e.key === 'Enter') { e.preventDefault(); $('palList').children[palette.at]?.click(); }
};
$('palette').onclick = (e) => { if (e.target === $('palette')) closeModal('palette'); };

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
  state.project = st.project; state.root = st.root; state.shellEscape = st.shellEscape;
  state.draft = !!st.draft; state.pageTarget = st.pageTarget ?? null;
  syncEngineUi(st.engine);
  $('project').textContent = st.name;
  $('project').title = st.project;
  $('projBarName').textContent = st.name;
  $('projBarPath').textContent = homePath(st.project);
  $('projBar').title = st.project;
  showRoot(st.root);
  document.title = `${st.name} — TeXeria`;
  loadGitStatus();

  $('recents').textContent = '';
  for (const path of st.recents) {
    const b = document.createElement('button');
    const name = document.createElement('b'); name.textContent = path.split('/').pop();
    const where = document.createElement('span');
    where.textContent = homePath(path).replace(/\/[^/]*$/, '');
    b.append(name, where);
    b.title = path;
    b.onclick = () => switchProject(path);
    $('recents').append(b);
  }
  return st;
}

async function switchProject(path, create = false, template = 'article') {
  closeModal('projects');
  setStatus('Opening…', 'busy');
  try {
    const { root } = await api('POST', '/api/project', { path, create, template });
    state.pdf = null; state.open = []; state.bad = new Set(); state.log = null; state.words = null;
    view.back = []; showBack(); view.marks = []; collapsed.clear();
    $('projSearch').value = ''; runSearch();
    $('pdfview').textContent = '';
    chatEmptyState();
    $('chat').textContent = '';        // the project's own conversation loads with it
    $('ctxReadout').textContent = '';
    await loadState();
    window.ipc?.postMessage('recents-changed');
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
    const path = window.__texeriaDesktop?.pickFolder
      ? await window.__texeriaDesktop.pickFolder()
      : (await api('POST', '/api/pick-folder')).path;
    if (path) switchProject(path);
  } catch (e) { setStatus(e.message, 'err'); }
};
$('projectBrowse').onclick = browseProject;
const newProject = async () => {
  const { templates = [] } = await api('GET', '/api/templates').catch(() => ({ templates: [] }));
  const hint = templates.length ? `Templates: ${templates.map(t => t.id).join(', ')}` : '';
  const path = (await uiPrompt({ title: 'New project', message: 'Folder path to create for the new LaTeX project.',
    value: '~/Documents/new-paper', placeholder: '~/Documents/new-paper', hint, okLabel: 'Next' }))?.trim();
  if (!path) return;
  const tpl = (await uiPrompt({ title: 'Choose template', message: templates.map(t => `${t.id} — ${t.desc}`).join('\n'),
    value: 'article', placeholder: 'article', okLabel: 'Create' }))?.trim() || 'article';
  switchProject(path, true, tpl);
};
const revealProject = () => api('POST', '/api/reveal').catch(e => setStatus(e.message, 'err'));
const homePath = (p) => p.replace(/^\/Users\/[^/]+/, '~');

// The bar at the foot of the sidebar names the open project; pressing it lists the
// others and everything that can be done to this one, in words.
$('projBar').onclick = async () => {
  const st = await loadState();
  const others = st.recents.filter(p => p !== st.project).slice(0, 5);
  const r = $('projBar').getBoundingClientRect();
  showMenu(r.left + 4, r.top - 4, [
    ...(others.length ? [['Switch to', () => {}, 'muted']] : []),
    ...others.map(p => [`${p.split('/').pop()}  ·  ${homePath(p).replace(/\/[^/]*$/, '')}`, () => switchProject(p)]),
    null,
    ['Open a folder…', browseProject], ['New project…', newProject],
    null,
    ['Upload files to this project…', () => $('uploadInput').click()], ['Show in Finder', revealProject],
    null,
    ['TeXeria home / landing page', () => { location.href = '/'; }],
  ], true);
};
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

/* ══ preferences, shortcuts & tree root drop ════════════════════ */
function applyTypography() {
  const fs = pref('fontSize') || '14.5';
  const lh = pref('lineHeight') || '1.78';
  document.documentElement.style.setProperty('--content', `${fs}px`);
  document.documentElement.style.setProperty('--content-lh', lh);
  cm.refresh();
}

function openPrefs() {
  $('prefTheme').value = document.documentElement.dataset.theme || 'glass';
  $('prefFontSize').value = pref('fontSize') || '14.5';
  $('prefLineHeight').value = pref('lineHeight') || '1.78';
  $('prefEngine').value = $('engine').value;
  $('prefSpread').checked = !!pdfOpts.spread;
  $('prefInvert').checked = !!pdfOpts.invert;
  $('prefAmbient').checked = !document.body.classList.contains('no-ambient');
  if ($('prefDraft')) $('prefDraft').checked = !!state.draft;
  if ($('prefLiveMath')) $('prefLiveMath').checked = pref('liveMath') === 'on';
  if ($('prefVim')) $('prefVim').checked = pref('vim') === 'on';
  if ($('prefPageTarget')) $('prefPageTarget').value = state.pageTarget || '';
  $('prefShell').textContent = state.shellEscape ? 'On' : 'Off';
  openModal('prefs');
}

$('openPrefs').onclick = openPrefs;
$('prefsClose').onclick = $('prefsDone').onclick = () => closeModal('prefs');
$('prefs').onclick = (e) => { if (e.target === $('prefs')) closeModal('prefs'); };
$('scClose').onclick = () => closeModal('shortcuts');
$('shortcuts').onclick = (e) => { if (e.target === $('shortcuts')) closeModal('shortcuts'); };
$('prefTheme').onchange = (e) => setTheme(e.target.value);
$('prefFontSize').onchange = (e) => { pref('fontSize', e.target.value); applyTypography(); };
$('prefLineHeight').onchange = (e) => { pref('lineHeight', e.target.value); applyTypography(); };
$('prefEngine').onchange = (e) => setEngine(e.target.value);
$('prefSpread').onchange = (e) => {
  pdfOpts.spread = e.target.checked; applyPdfOpts();
  if (state.pdf && view.fitWidth) renderPdf(`/out/${state.pdf}?t=${Date.now()}`);
};
$('prefInvert').onchange = (e) => { pdfOpts.invert = e.target.checked; applyPdfOpts(); };
$('prefAmbient').onchange = (e) => setAmbient(e.target.checked);
$('prefShell').onclick = toggleShellEscape;

/* ══ reactive ambient floating dots & specular glass highlight ══ */
const ambient = {
  on: true, raf: 0, w: 0, h: 0, dpr: 1, dots: [],
  ptr: { x: -9999, y: -9999, active: false },
  ai: false, pulse: null, pulseUntil: 0,
};

function ambientPulse(kind) {
  if (kind === 'ai-start') { ambient.ai = true; return; }
  if (kind === 'ai-end') { ambient.ai = false; return; }
  ambient.pulse = kind;
  ambient.pulseUntil = performance.now() + 1400;
}

function initAmbient() {
  const canvas = $('ambient');
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) return;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const palettes = {
    glass: [[122, 162, 255], [167, 139, 250], [56, 189, 248], [232, 121, 249]],
    dark: [[123, 140, 255], [157, 123, 255], [100, 116, 180]],
    light: [[84, 96, 230], [124, 92, 230], [56, 130, 190]],
  };
  const resize = () => {
    ambient.dpr = Math.min(window.devicePixelRatio || 1, 2);
    ambient.w = window.innerWidth;
    ambient.h = window.innerHeight;
    canvas.width = Math.round(ambient.w * ambient.dpr);
    canvas.height = Math.round(ambient.h * ambient.dpr);
    ctx.setTransform(ambient.dpr, 0, 0, ambient.dpr, 0, 0);
    const targetCount = Math.max(28, Math.min(54, Math.round((ambient.w * ambient.h) / 28000)));
    while (ambient.dots.length < targetCount) {
      const a = Math.random() * Math.PI * 2, spd = 0.14 + Math.random() * 0.28;
      ambient.dots.push({
        x: Math.random() * ambient.w, y: Math.random() * ambient.h,
        vx: Math.cos(a) * spd, vy: Math.sin(a) * spd,
        bvx: Math.cos(a) * spd, bvy: Math.sin(a) * spd,
        r: 1.3 + Math.random() * 2.2,
        phase: Math.random() * Math.PI * 2,
        ci: Math.floor(Math.random() * 4),
      });
    }
    if (ambient.dots.length > targetCount) ambient.dots.length = targetCount;
  };
  resize();
  window.addEventListener('resize', resize, { passive: true });

  // Track pointer for both dot repulsion and specular glass highlight on hovered panes.
  let paneRaf = 0, lastEvt = null;
  window.addEventListener('pointermove', (e) => {
    ambient.ptr.x = e.clientX; ambient.ptr.y = e.clientY; ambient.ptr.active = true;
    lastEvt = e;
    if (!paneRaf && ambient.on) {
      paneRaf = requestAnimationFrame(() => {
        paneRaf = 0;
        const pane = lastEvt?.target?.closest?.('.pane');
        if (!pane) return;
        const rect = pane.getBoundingClientRect();
        pane.style.setProperty('--gx', `${lastEvt.clientX - rect.left}px`);
        pane.style.setProperty('--gy', `${lastEvt.clientY - rect.top}px`);
      });
    }
  }, { passive: true });
  window.addEventListener('pointerleave', () => { ambient.ptr.active = false; });

  const step = (now) => {
    ambient.raf = 0;
    if (!ambient.on || document.hidden || reduced?.matches || document.body.classList.contains('focus-mode')) return;
    ctx.clearRect(0, 0, ambient.w, ambient.h);
    const theme = document.documentElement.dataset.theme || 'glass';
    const pal = palettes[theme] || palettes.glass;
    const isLight = theme === 'light';
    const boost = ambient.ai ? 1.45 : 1;
    const alphaScale = theme === 'glass' ? 1 : theme === 'dark' ? 0.55 : 0.42;
    const pulseT = ambient.pulse && now < ambient.pulseUntil ? (ambient.pulseUntil - now) / 1400 : 0;
    const pulseColor = ambient.pulse === 'err' ? [251, 113, 133] : [74, 222, 128];
    const dots = ambient.dots, px = ambient.ptr.x, py = ambient.ptr.y, ptrOn = ambient.ptr.active;

    // Update positions with gentle pointer repulsion and damped return to base drift.
    for (const d of dots) {
      if (ptrOn) {
        const dx = d.x - px, dy = d.y - py, dist2 = dx * dx + dy * dy;
        if (dist2 > 1 && dist2 < 24000) {
          const dist = Math.sqrt(dist2), f = (1 - dist / 155) * 0.24;
          d.vx += (dx / dist) * f;
          d.vy += (dy / dist) * f;
        }
      }
      const ty = ambient.ai ? d.bvy - 0.18 : d.bvy;
      d.vx += (d.bvx * boost - d.vx) * 0.035;
      d.vy += (ty * boost - d.vy) * 0.035;
      d.x += d.vx; d.y += d.vy;
      if (d.x < -20) d.x = ambient.w + 20; else if (d.x > ambient.w + 20) d.x = -20;
      if (d.y < -20) d.y = ambient.h + 20; else if (d.y > ambient.h + 20) d.y = -20;
    }

    // Subtle constellation filaments between nearby dots.
    ctx.lineWidth = 1;
    for (let i = 0; i < dots.length; i++) {
      const a = dots[i];
      for (let j = i + 1; j < dots.length; j++) {
        const b = dots[j];
        const dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy;
        if (d2 < 14400) {
          const k = (1 - Math.sqrt(d2) / 120) * 0.11 * alphaScale;
          ctx.strokeStyle = isLight ? `rgba(84,96,230,${k})` : `rgba(155,180,255,${k})`;
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
      }
    }

    // Luminous floating dots with soft bokeh halos.
    for (const d of dots) {
      const base = pal[d.ci % pal.length];
      const rgb = pulseT > 0
        ? [Math.round(base[0] * (1 - pulseT * 0.7) + pulseColor[0] * pulseT * 0.7),
           Math.round(base[1] * (1 - pulseT * 0.7) + pulseColor[1] * pulseT * 0.7),
           Math.round(base[2] * (1 - pulseT * 0.7) + pulseColor[2] * pulseT * 0.7)]
        : base;
      const breathe = 0.72 + 0.28 * Math.sin(now * 0.0014 + d.phase);
      const near = ptrOn ? Math.max(0, 1 - Math.hypot(d.x - px, d.y - py) / 180) : 0;
      const a = Math.min(0.85, (0.34 + near * 0.42 + (ambient.ai ? 0.14 : 0)) * breathe * alphaScale);
      const halo = d.r * (4.4 + near * 2.2);
      const g = ctx.createRadialGradient(d.x, d.y, 0, d.x, d.y, halo);
      g.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a * 0.55})`);
      g.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0)`);
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(d.x, d.y, halo, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
      ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2); ctx.fill();
    }
    ambient.raf = requestAnimationFrame(step);
  };

  ambient.start = () => {
    if (!ambient.raf && ambient.on && !document.hidden && !reduced?.matches) {
      ambient.raf = requestAnimationFrame(step);
    }
  };
  ambient.stop = () => {
    if (ambient.raf) { cancelAnimationFrame(ambient.raf); ambient.raf = 0; }
    ctx.clearRect(0, 0, ambient.w, ambient.h);
  };
  document.addEventListener('visibilitychange', () => document.hidden ? ambient.stop() : ambient.start());
  reduced?.addEventListener?.('change', () => reduced.matches ? ambient.stop() : ambient.start());
}

function setAmbient(on) {
  ambient.on = !!on;
  document.body.classList.toggle('no-ambient', !ambient.on);
  if ($('prefAmbient')) $('prefAmbient').checked = ambient.on;
  pref('ambient', ambient.on ? 'on' : 'off');
  if (ambient.on) ambient.start?.(); else ambient.stop?.();
}
initAmbient();

$('tree').ondragover = (e) => {
  if (!e.dataTransfer.types.includes('text/x-texeria-path')) return;
  e.preventDefault(); e.dataTransfer.dropEffect = 'move';
};
$('tree').ondrop = (e) => {
  const src = e.dataTransfer.getData('text/x-texeria-path');
  if (!src || !src.includes('/')) return;
  e.preventDefault();
  moveFlow(src, src.split('/').pop());
};

if (navigator.userAgent.includes('TeXeriaDesktop')) {
  document.body.classList.add('desktop-mac');

  // Sync every state.dirty mutation to the native macOS unsaved dot in the close button.
  let _dirty = !!state.dirty;
  Object.defineProperty(state, 'dirty', {
    get: () => _dirty,
    set: (v) => {
      const next = !!v;
      if (next !== _dirty) {
        _dirty = next;
        window.ipc?.postMessage(`dirty:${next ? '1' : '0'}`);
      }
    },
    enumerable: true,
    configurable: true,
  });

  // Native macOS titlebar drag and double-click zoom/minimize on the top strip.
  const strip = document.querySelector('.strip');
  if (strip) {
    const isInteractive = (el) => !!el?.closest('button, a, input, select, textarea, label, .tile, [role="button"]');
    strip.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.detail > 1 || isInteractive(e.target)) return;
      window.ipc?.postMessage('drag');
    });
    strip.addEventListener('dblclick', (e) => {
      if (isInteractive(e.target)) return;
      window.ipc?.postMessage('titlebar-dblclick');
    });
  }

  let ipcSeq = 0;
  const ipcPending = new Map();
  const ipcCall = (msgBuilder) => new Promise((resolve) => {
    const id = `r${++ipcSeq}`;
    ipcPending.set(id, resolve);
    window.ipc?.postMessage(msgBuilder(id));
  });

  window.__texeriaDesktop = {
    _resolve(id, value) {
      const fn = ipcPending.get(id);
      if (fn) { ipcPending.delete(id); fn(value); }
    },
    pickFolder: () => ipcCall((id) => `pick-folder:${id}`),
    savePdfAs: (suggestedName, urlPath) => ipcCall((id) => `save-pdf:${id}\t${suggestedName}\t${urlPath}`),
    copyAsset: (projectDir, srcPath) => ipcCall((id) => `copy-asset:${id}\t${projectDir}\t${srcPath}`),
    spellCheck: (words) => ipcCall((id) => `spell-check:${id}\t${words.join('\t')}`),
    spellSuggest: (word) => ipcCall((id) => `spell-suggest:${id}\t${word}`),
    spellLearn: (word) => window.ipc?.postMessage(`spell-learn:${word}`),
    async flushBeforeQuit() {
      try {
        clearTimeout(saveTimer);
        if (state.dirty) await save(true);
      } catch {}
      window.ipc?.postMessage('quit-ready');
    },
    onDragHover(active) {
      document.body.classList.toggle('os-drag-hover', !!active);
    },
    async onAssetDrop(paths) {
      if (!state.project || !Array.isArray(paths) || !paths.length) return;
      const inserted = [];
      for (const srcPath of paths) {
        const res = await this.copyAsset(state.project, srcPath);
        if (res?.ok && res.rel) inserted.push(res.rel);
      }
      if (!inserted.length) return;
      await loadFiles();
      const snippet = inserted
        .map(rel => `\\includegraphics[width=\\linewidth]{${rel}}`)
        .join('\n');
      cm.replaceSelection(snippet);
      cm.focus();
      showToast(`Inserted ${inserted.length === 1 ? inserted[0] : `${inserted.length} figures`}`, 'ok');
    },
    async onMenu(action) {
      const ae = document.activeElement;
      const inInput = ae && /^(INPUT|TEXTAREA)$/.test(ae.tagName) && !cm.hasFocus();
      switch (action) {
        case 'prefs': return openPrefs();
        case 'new-project': return newProject();
        case 'new-file': return $('newFolderFile')?.click();
        case 'open-project': return $('project')?.click();
        case 'go-to-file': return openPalette('');
        case 'compile': return compile();
        case 'save-pdf-as': {
          if (!state.pdf) { setStatus('Compile first to generate a PDF', 'err'); return; }
          const res = await this.savePdfAs(state.pdf, `/out/${state.pdf}`);
          if (res?.cancelled) return;
          if (res?.ok) {
            const name = res.path.split('/').pop();
            setStatus(`Saved ${name}`, 'ok');
            showToast(`Saved ${name}`, 'ok', 'Show in Finder', () => {
              window.ipc?.postMessage(`reveal-file:${res.path}`);
            });
          } else if (res?.error) {
            setStatus(`Save failed: ${res.error}`, 'err');
          }
          return;
        }
        case 'download-pdf': return $('download')?.click();
        case 'export-bundle': return openExportModal();
        case 'reveal-finder': return revealProject();
        case 'undo':
          if (cm.hasFocus()) cm.undo();
          else document.execCommand('undo');
          return;
        case 'redo':
          if (cm.hasFocus()) cm.redo();
          else document.execCommand('redo');
          return;
        case 'select-all':
          if (cm.hasFocus()) cm.execCommand('selectAll');
          else if (inInput && typeof ae.select === 'function') ae.select();
          else document.execCommand('selectAll');
          return;
        case 'find':
          if ($('code').closest('.pane').contains(document.activeElement)) openFind(false);
          else { $('pdfFind')?.focus(); $('pdfFind')?.select(); }
          return;
        case 'find-replace': return openFind(true);
        case 'find-project': return openSearch();
        case 'palette': return openPalette('>');
        case 'toggle-sidebar': return $('toggleFiles')?.click();
        case 'toggle-focus': return $('toggleFocus')?.click();
        case 'toggle-ai': return $('toggleAi')?.click();
        case 'shortcuts': return openModal('shortcuts');
      }
    },
    async openPath(projectDir, fileName) {
      if (!projectDir) return;
      await switchProject(projectDir);
      if (fileName) {
        try { await openFile(fileName); } catch {}
      }
    },
    onDownloadDone(filename, fullPath, ok) {
      if (!ok) { setStatus(`Download failed: ${filename}`, 'err'); return; }
      setStatus(`Saved ${filename} to Downloads`, 'ok');
      showToast(`Saved ${filename}`, 'ok', 'Show in Finder', () => {
        if (fullPath) window.ipc?.postMessage(`reveal-file:${fullPath}`);
      });
    },
  };

  window.ipc?.postMessage('ready');
}

try {
  setTheme(localStorage.getItem('theme') || 'glass');
  setAmbient(pref('ambient') !== 'off');
  $('auto').checked = !!localStorage.getItem('auto');
  $('autoWrap').classList.toggle('on', $('auto').checked);
  applyTypography();
} catch {}

/* ══ SOTA editorial tools: citations, latexdiff, Git, Agent diff, Go-to-Def, formatter, live math, Vim, export, preflight ══ */

function updatePageBudget() {
  const n = view.doc?.numPages || 0;
  const elTotal = $('pageTotal');
  if (!elTotal || !n) return;
  if (state.pageTarget) {
    const over = n > state.pageTarget;
    elTotal.textContent = `/ ${n} (limit ${state.pageTarget})`;
    elTotal.style.color = over ? 'var(--warn)' : 'var(--ok)';
    elTotal.title = over ? `${n - state.pageTarget} page(s) over target limit` : `Within ${state.pageTarget}-page limit`;
  } else {
    elTotal.textContent = `/ ${n}`;
    elTotal.style.color = '';
    elTotal.title = '';
  }
}

async function loadGitStatus() {
  try {
    state.git = await api('GET', '/api/git/status');
    if (state.git.isRepo && state.git.branch) {
      $('projBarPath').textContent = `${state.git.branch} · ${homePath(state.project)}`;
    }
    if (state.files.length) renderTree(state.files);
  } catch {}
}

async function toggleDraftMode() {
  try {
    const r = await api('POST', '/api/config', { draft: !state.draft });
    state.draft = r.draft;
    if ($('prefDraft')) $('prefDraft').checked = state.draft;
    setStatus(`draft compile mode ${state.draft ? 'on' : 'off'}`, 'ok');
    showToast(`Draft mode ${state.draft ? 'enabled (fast compiles)' : 'disabled (full figures)'}`, 'ok');
    compile();
  } catch (e) { setStatus(e.message, 'err'); }
}

async function setPageTarget(val) {
  try {
    const n = Number(val) > 0 ? Math.round(Number(val)) : null;
    const r = await api('POST', '/api/config', { pageTarget: n });
    state.pageTarget = r.pageTarget;
    updatePageBudget();
    setStatus(n ? `page limit set to ${n}` : 'page limit cleared', 'ok');
  } catch (e) { setStatus(e.message, 'err'); }
}

if ($('prefDraft')) $('prefDraft').onchange = () => toggleDraftMode();
if ($('prefPageTarget')) $('prefPageTarget').onchange = (e) => setPageTarget(e.target.value);

/* ── Format document & tables ── */
async function formatDocument() {
  const btn = $('lintBtn');
  if (btn?.disabled) return;
  if (btn) btn.disabled = true;
  const cur = cm.getCursor();
  const scroll = cm.getScrollInfo();
  setStatus('linting…', 'busy');
  try {
    const prev = cm.getValue();
    const { text, engine } = await api('POST', '/api/format', { text: prev });
    const changed = text !== prev;
    if (changed) {
      cm.operation(() => {
        cm.replaceRange(text, { line: 0, ch: 0 }, { line: cm.lastLine(), ch: cm.getLine(cm.lastLine()).length });
        cm.setCursor({ line: Math.min(cur.line, cm.lastLine()), ch: cur.ch });
        cm.scrollTo(scroll.left, scroll.top);
      });
    } else if (!state.dirty) {
      runLint();
    }
    setStatus(changed ? `linted & formatted (${engine})` : `already clean (${engine})`, 'ok');
  } catch (e) { setStatus(e.message, 'err'); }
  finally { if (btn) btn.disabled = false; }
}
if ($('lintBtn')) $('lintBtn').onclick = formatDocument;

function toggleTexComment() {
  const lineSet = new Set();
  for (const sel of cm.listSelections()) {
    const from = sel.from(), to = sel.to();
    const endLine = (to.line > from.line && to.ch === 0) ? to.line - 1 : to.line;
    for (let ln = from.line; ln <= endLine; ln++) lineSet.add(ln);
  }
  const lines = [...lineSet].sort((a, b) => a - b);
  if (!lines.length) return;
  const nonEmpty = lines.filter(ln => cm.getLine(ln).trim() !== '');
  const targets = nonEmpty.length ? nonEmpty : lines;
  const uncommenting = targets.every(ln => /^\s*%/.test(cm.getLine(ln)));

  cm.operation(() => {
    if (uncommenting) {
      for (const ln of targets) {
        const text = cm.getLine(ln);
        const m = text.match(/^(\s*)(% ?)/);
        if (m) cm.replaceRange('', { line: ln, ch: m[1].length }, { line: ln, ch: m[1].length + m[2].length });
      }
    } else {
      const minIndent = nonEmpty.length
        ? Math.min(...nonEmpty.map(ln => cm.getLine(ln).match(/^\s*/)[0].length))
        : 0;
      for (const ln of targets) {
        const text = cm.getLine(ln);
        const ch = text.trim() === '' ? 0 : Math.min(minIndent, text.length);
        cm.replaceRange('% ', { line: ln, ch });
      }
    }
  });
  cm.focus();
  const n = targets.length;
  setStatus(`${uncommenting ? 'uncommented' : 'commented'} ${n} line${n === 1 ? '' : 's'}`, 'ok');
}
if ($('commentBtn')) $('commentBtn').onclick = toggleTexComment;

async function alignTableSelection() {
  let from = cm.getCursor('from'), to = cm.getCursor('to');
  if (from.line === to.line && from.ch === to.ch) {
    // Expand to enclosing tabular/align environment.
    let s = from.line, e = from.line;
    while (s > 0 && !/\\begin\{(tabular|tabularx|array|align|aligned|bmatrix|pmatrix|cases)/.test(cm.getLine(s))) s--;
    while (e < cm.lastLine() && !/\\end\{(tabular|tabularx|array|align|aligned|bmatrix|pmatrix|cases)/.test(cm.getLine(e))) e++;
    from = { line: s, ch: 0 };
    to = { line: e, ch: cm.getLine(e).length };
  }
  const block = cm.getRange({ line: from.line, ch: 0 }, { line: to.line, ch: cm.getLine(to.line).length });
  try {
    const { text } = await api('POST', '/api/format/table', { text: block, mode: 'align' });
    cm.replaceRange(text, { line: from.line, ch: 0 }, { line: to.line, ch: cm.getLine(to.line).length });
    setStatus('aligned table columns', 'ok');
  } catch (e) { setStatus(e.message, 'err'); }
}

async function convertSelectionToTable() {
  const sel = cm.getSelection();
  if (!sel.trim()) return setStatus('select CSV or TSV rows first', 'err');
  try {
    const { text } = await api('POST', '/api/format/table', { text: sel, mode: 'csv' });
    cm.replaceSelection(text);
    setStatus('converted selection to booktabs table', 'ok');
  } catch (e) { setStatus(e.message, 'err'); }
}

/* ── Save project as template ── */
async function saveAsTemplate() {
  const name = (await uiPrompt({ title: 'Save project as template', message: 'Template name (saved in ~/.texeria-templates/):',
    value: $('project').textContent.trim(), placeholder: 'my-template', okLabel: 'Save' }))?.trim();
  if (!name) return;
  try {
    await api('POST', '/api/templates/save', { name });
    setStatus(`saved template "${name}"`, 'ok');
    showToast(`Saved template "${name}"`, 'ok');
  } catch (e) { setStatus(e.message, 'err'); }
}

/* ── Quick latexdiff from palette ── */
async function quickLatexdiff() {
  const { entries } = await api('GET', `/api/history?file=${encodeURIComponent(state.root)}`);
  if (entries.length < 2) return setStatus('need at least 2 revisions to compare', 'err');
  runLatexdiff(entries[1].hash, 'history');
}

/* ── Citations modal (DOI/arXiv resolve, audit, Zotero sync) ── */
function openBibModal() {
  $('bibResults').textContent = '';
  $('bibQuery').value = '';
  openModal('bibModal');
  $('bibQuery').focus();
}
$('bibClose').onclick = () => closeModal('bibModal');
$('bibModal').onclick = (e) => { if (e.target === $('bibModal')) closeModal('bibModal'); };

$('bibForm').onsubmit = async (e) => {
  e.preventDefault();
  const q = $('bibQuery').value.trim();
  if (!q) return;
  $('bibResolveBtn').disabled = true;
  $('bibHint').textContent = 'Resolving via Crossref / arXiv…';
  try {
    const r = await api('POST', '/api/bib/resolve', { query: q, add: true });
    $('bibHint').textContent = r.existing
      ? `Already in ${r.bibFile} as "${r.key}" — inserted \\cite{${r.key}}.`
      : `Added "${r.key}" to ${r.bibFile} and inserted \\cite{${r.key}}.`;
    const pre = el('pre', 'bib-preview', r.bibtex);
    $('bibResults').replaceChildren(pre);
    if (!state.file.endsWith('.bib')) cm.replaceSelection(`\\cite{${r.key}}`);
    await loadIndex();
    loadFiles();
    showToast(`${r.existing ? 'Cited existing' : 'Added'} ${r.key}`, 'ok');
  } catch (err) {
    $('bibHint').textContent = err.message;
  } finally {
    $('bibResolveBtn').disabled = false;
  }
};

async function runBibAudit() {
  $('bibAuditBtn').disabled = true;
  $('bibHint').textContent = 'Auditing .bib entries against Crossref…';
  $('bibResults').textContent = '';
  try {
    const { results } = await api('POST', '/api/bib/audit', {});
    if (!results.length) { $('bibHint').textContent = 'No .bib entries found in this project.'; return; }
    const bad = results.filter(r => r.status !== 'verified').length;
    $('bibHint').textContent = `Checked ${results.length} entries: ${results.length - bad} verified, ${bad} need attention.`;
    for (const r of results) {
      const row = el('button', `audit-row st-${r.status}`);
      row.type = 'button';
      const badge = el('span', 'audit-badge', r.status.replace('_', ' '));
      const key = el('b', '', r.key);
      const det = el('span', 'audit-detail', r.detail);
      row.append(badge, key, det);
      row.onclick = () => { closeModal('bibModal'); goToError({ file: r.file, line: r.line }); };
      $('bibResults').append(row);
    }
  } catch (err) { $('bibHint').textContent = err.message; }
  finally { $('bibAuditBtn').disabled = false; }
}
$('bibAuditBtn').onclick = runBibAudit;

async function runZoteroSync() {
  const sourcePath = (await uiPrompt({
    title: 'Sync Zotero Bibliography',
    message: 'Enter path to your Better BibTeX .bib export, or leave blank to pull from local Zotero Better BibTeX (localhost:23119).',
    placeholder: '~/Zotero/library.bib',
    okLabel: 'Sync',
  }));
  if (sourcePath === null) return;
  $('bibHint').textContent = 'Syncing Zotero library…';
  try {
    const r = await api('POST', '/api/bib/zotero', { sourcePath: sourcePath.trim() || undefined });
    $('bibHint').textContent = `Merged ${r.added} new entries into ${r.bibFile}.`;
    await loadIndex();
    loadFiles();
    showToast(`Zotero sync: +${r.added} entries`, 'ok');
  } catch (err) { $('bibHint').textContent = err.message; }
}
$('bibZoteroBtn').onclick = runZoteroSync;

/* ── Submission export bundle modal ── */
function openExportModal() {
  $('exportResult').textContent = '';
  $('exportHint').textContent = 'Produces a clean .zip ready for arXiv or journal upload.';
  openModal('exportModal');
}
$('exportClose').onclick = $('exportCancel').onclick = () => closeModal('exportModal');
$('exportModal').onclick = (e) => { if (e.target === $('exportModal')) closeModal('exportModal'); };
$('exportRun').onclick = async () => {
  $('exportRun').disabled = true;
  $('exportHint').textContent = 'Staging files and building submission archive…';
  $('exportResult').textContent = '';
  try {
    if (state.dirty) await save();
    const r = await api('POST', '/api/export/bundle', {
      stripComments: $('expStrip').checked,
      pruneBib: $('expPruneBib').checked,
      pruneFigures: $('expPruneFig').checked,
      verify: $('expVerify').checked,
    });
    const box = $('exportResult');
    const summary = el('div', 'exp-summary');
    summary.append(
      el('div', '', `Included: ${r.includedFiles.length} files · Pruned unused figures: ${r.prunedFiles.length}`),
      el('div', r.verified === false ? 'warn' : 'ok',
        r.verified === null ? 'Verification skipped'
          : r.verified ? 'Standalone compile verified ✓'
          : `Standalone compile had ${r.verifyErrors.length} error(s)`),
    );
    const dl = document.createElement('a');
    dl.className = 'btn go';
    dl.href = `${r.zip}?t=${Date.now()}`;
    dl.download = r.filename;
    dl.textContent = `Download ${r.filename}`;
    box.append(summary, dl);
    $('exportHint').textContent = 'Bundle ready.';
  } catch (err) { $('exportHint').textContent = err.message; }
  finally { $('exportRun').disabled = false; }
};

/* ── Academic pre-flight check modal ── */
async function openPreflightModal() {
  openModal('preflightModal');
  await runPreflight();
}
async function runPreflight() {
  $('preflightList').textContent = 'Scanning project…';
  try {
    if (state.dirty) await save();
    const { issues } = await api('GET', '/api/preflight');
    const box = $('preflightList');
    box.textContent = '';
    if (!issues.length) {
      box.append(el('div', 'empty-note', 'All pre-flight academic checks passed!'));
      return;
    }
    for (const it of issues) {
      const row = el('button', `audit-row st-${it.severity === 'warn' ? 'mismatch' : 'published_available'}`);
      row.type = 'button';
      row.append(
        el('span', 'audit-badge', it.kind.replace('_', ' ')),
        el('b', '', it.file ? `${it.file}${it.line ? `:${it.line}` : ''}` : 'project'),
        el('span', 'audit-detail', it.msg),
      );
      if (it.file) row.onclick = () => { closeModal('preflightModal'); goToError({ file: it.file, line: it.line || 1 }); };
      box.append(row);
    }
  } catch (err) { $('preflightList').textContent = err.message; }
}
$('preflightClose').onclick = $('preflightDone').onclick = () => closeModal('preflightModal');
$('preflightRefresh').onclick = runPreflight;
$('preflightModal').onclick = (e) => { if (e.target === $('preflightModal')) closeModal('preflightModal'); };

/* ── Post-turn multi-file Agent diff review modal ── */
let currentAgentDiffBase = null;
async function openAgentDiff(baseRev) {
  currentAgentDiffBase = baseRev;
  $('agentDiffList').textContent = 'Loading changes…';
  openModal('agentDiffModal');
  try {
    const { files } = await api('GET', `/api/history/diff?base=${encodeURIComponent(baseRev)}`);
    const box = $('agentDiffList');
    box.textContent = '';
    if (!files.length) { box.append(el('div', 'empty-note', 'No remaining differences from pre-turn snapshot.')); return; }
    for (const f of files) {
      const wrap = el('div', 'agent-file-diff');
      const head = el('div', 'agent-file-head');
      head.append(el('span', 'audit-badge', f.status), el('b', '', f.file), el('span', 'grow'));
      const revBtn = el('button', 'btn danger', 'Revert file');
      revBtn.type = 'button';
      revBtn.onclick = async () => {
        try {
          const r = await api('POST', '/api/history/revert-file', { rev: baseRev, file: f.file });
          if (f.file === state.file && !r.deleted) { cm.setValue(r.text); state.dirty = false; }
          wrap.remove();
          loadFiles(); loadGitStatus();
          showToast(`Reverted ${f.file}`, 'ok');
        } catch (err) { setStatus(err.message, 'err'); }
      };
      head.append(revBtn);
      const pre = el('pre', 'diff-view');
      for (const line of (f.diff || '').split('\n')) {
        const d = document.createElement('div');
        d.textContent = line;
        if (line.startsWith('+') && !line.startsWith('+++')) d.className = 'add';
        else if (line.startsWith('-') && !line.startsWith('---')) d.className = 'del';
        else if (line.startsWith('@@')) d.className = 'hunk';
        pre.append(d);
      }
      wrap.append(head, pre);
      box.append(wrap);
    }
  } catch (err) { $('agentDiffList').textContent = err.message; }
}
$('agentDiffClose').onclick = $('agentKeepAll').onclick = () => closeModal('agentDiffModal');
$('agentDiffModal').onclick = (e) => { if (e.target === $('agentDiffModal')) closeModal('agentDiffModal'); };
$('agentRevertAll').onclick = async () => {
  if (!currentAgentDiffBase) return;
  try {
    const { files } = await api('GET', `/api/history/diff?base=${encodeURIComponent(currentAgentDiffBase)}`);
    for (const f of files) {
      const r = await api('POST', '/api/history/revert-file', { rev: currentAgentDiffBase, file: f.file });
      if (f.file === state.file && !r.deleted) { cm.setValue(r.text); state.dirty = false; }
    }
    closeModal('agentDiffModal');
    loadFiles(); loadGitStatus();
    showToast(`Reverted ${files.length} file${files.length > 1 ? 's' : ''}`, 'ok');
  } catch (err) { setStatus(err.message, 'err'); }
};

/* ── Go-to-Definition (⌘-click) ── */
cm.getWrapperElement().addEventListener('mousedown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.button !== 0) return;
  const pos = cm.coordsChar({ left: e.clientX, top: e.clientY });
  const line = cm.getLine(pos.line) || '';
  // 1. \ref / \cite
  const hit = keyAt(pos);
  if (hit) {
    if (hit.kind === 'ref') {
      const target = state.index.labels.find(l => l.key === hit.key);
      if (target) { e.preventDefault(); goToError(target); return; }
    } else if (hit.kind === 'cite') {
      const target = state.index.bib.find(b => b.key === hit.key);
      if (target) { e.preventDefault(); goToError(target); return; }
    }
  }
  // 2. \input / \include / \subfile / \includegraphics
  for (const m of line.matchAll(/\\(input|include|subfile|includegraphics)(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/g)) {
    const start = m.index, end = m.index + m[0].length;
    if (pos.ch >= start && pos.ch <= end) {
      e.preventDefault();
      const raw = m[2].trim().replace(/^\.\//, '');
      const match = state.files.find(f => f === raw || f === `${raw}.tex` || f.replace(/\.[a-zA-Z0-9]+$/, '') === raw);
      if (match) openFile(match).catch(err => setStatus(err.message, 'err'));
      return;
    }
  }
  // 3. Custom macro definition
  const left = line.slice(0, pos.ch).match(/\\([a-zA-Z@]*)$/);
  const right = line.slice(pos.ch).match(/^[a-zA-Z@]*/);
  if (left) {
    const name = left[1] + (right ? right[0] : '');
    const mac = state.index.macros.find(m => m.name === name);
    if (mac) { e.preventDefault(); goToError({ file: mac.file, line: mac.line }); }
  }
});

/* ── Multi-cursor: ⌘D select next occurrence ── */
function selectNextOccurrence(ed) {
  const sels = ed.listSelections();
  const primary = sels[sels.length - 1];
  const empty = primary.anchor.line === primary.head.line && primary.anchor.ch === primary.head.ch;
  if (empty) {
    const word = ed.findWordAt(primary.head);
    ed.setSelection(word.anchor, word.head);
    return;
  }
  const needle = ed.getSelection();
  if (!needle) return;
  const full = ed.getValue();
  const startOff = ed.indexFromPos(ed.getCursor('to'));
  let nextOff = full.indexOf(needle, startOff);
  if (nextOff < 0) nextOff = full.indexOf(needle, 0);
  if (nextOff < 0) return;
  const from = ed.posFromIndex(nextOff), to = ed.posFromIndex(nextOff + needle.length);
  const dup = sels.some(s => s.anchor.line === from.line && s.anchor.ch === from.ch);
  if (!dup) ed.addSelection(from, to);
}

/* ── Live display-math KaTeX preview below cursor ── */
let liveMathWidget = null, liveMathTimer = null;
function clearLiveMath() {
  if (liveMathWidget) { liveMathWidget.clear(); liveMathWidget = null; }
}
function updateLiveMath() {
  clearLiveMath();
  if (pref('liveMath') !== 'on' || typeof katex === 'undefined') return;
  const lineNo = cm.getCursor().line;
  const maxL = cm.lastLine();
  // Scan up/down up to 25 lines for enclosing \[...\], $$...$$, or math env.
  const MATH_ENV = /^(equation|align|aligned|gather|multline|flalign)\*?$/;
  let start = -1, end = -1, tex = '';
  for (let l = lineNo; l >= Math.max(0, lineNo - 25); l--) {
    const t = cm.getLine(l);
    const bm = t.match(/\\begin\{([^}]+)\}/);
    if (bm && MATH_ENV.test(bm[1])) {
      start = l;
      for (let k = l; k <= Math.min(maxL, l + 40); k++) {
        if (cm.getLine(k).includes(`\\end{${bm[1]}}`)) { end = k; break; }
      }
      if (end >= lineNo) {
        const lines = [];
        for (let k = start; k <= end; k++) lines.push(cm.getLine(k));
        tex = lines.join('\n').replace(/\\begin\{(multline|flalign)\*?\}/g, '\\begin{aligned}')
          .replace(/\\end\{(multline|flalign)\*?\}/g, '\\end{aligned}');
      }
      break;
    }
    if (/\\\[/.test(t)) {
      start = l;
      for (let k = l; k <= Math.min(maxL, l + 25); k++) {
        if (/\\\]/.test(cm.getLine(k))) { end = k; break; }
      }
      if (end >= lineNo) {
        const lines = [];
        for (let k = start; k <= end; k++) lines.push(cm.getLine(k));
        tex = lines.join('\n').replace(/^[\s\S]*?\\\[/, '').replace(/\\\][\s\S]*$/, '');
      }
      break;
    }
  }
  if (!tex.trim() || end < 0) return;
  const box = el('div', 'live-math-widget');
  try {
    const node = renderMathNode(tex.trim(), true);
    box.append(node);
    liveMathWidget = cm.addLineWidget(end, box, { coverGutter: false, noHScroll: true });
  } catch {}
}
function setLiveMath(on) {
  pref('liveMath', on ? 'on' : 'off');
  if ($('prefLiveMath')) $('prefLiveMath').checked = !!on;
  if (on) updateLiveMath(); else clearLiveMath();
  setStatus(`live display-math preview ${on ? 'on' : 'off'}`, 'ok');
}
if ($('prefLiveMath')) $('prefLiveMath').onchange = (e) => setLiveMath(e.target.checked);
cm.on('cursorActivity', () => {
  if (pref('liveMath') !== 'on') return;
  clearTimeout(liveMathTimer);
  liveMathTimer = setTimeout(updateLiveMath, 140);
});

/* ── Lightweight optional Vim modal keymap ── */
const vim = { enabled: false, mode: 'normal', pending: '', yank: '' };
function setVimMode(on) {
  vim.enabled = !!on;
  vim.mode = 'normal';
  vim.pending = '';
  pref('vim', on ? 'on' : 'off');
  if ($('prefVim')) $('prefVim').checked = !!on;
  cm.getWrapperElement().classList.toggle('vim-normal', vim.enabled && vim.mode === 'normal');
  setStatus(on ? 'VIM NORMAL' : 'Vim keymap off', 'ok');
}
if ($('prefVim')) $('prefVim').onchange = (e) => setVimMode(e.target.checked);
cm.on('keydown', (ed, e) => {
  if (!vim.enabled || e.metaKey || e.ctrlKey || e.altKey) return;
  if (vim.mode === 'insert') {
    if (e.key === 'Escape') {
      e.preventDefault();
      vim.mode = 'normal';
      ed.getWrapperElement().classList.add('vim-normal');
      setStatus('VIM NORMAL');
    }
    return;
  }
  // Normal mode
  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Tab'].includes(e.key)) return;
  e.preventDefault();
  const cur = ed.getCursor();
  const enterInsert = (pos) => {
    vim.mode = 'insert'; vim.pending = '';
    ed.getWrapperElement().classList.remove('vim-normal');
    if (pos) ed.setCursor(pos);
    setStatus('VIM INSERT');
  };
  if (vim.pending === 'd' && e.key === 'd') {
    vim.pending = '';
    vim.yank = ed.getLine(cur.line) + '\n';
    ed.execCommand('deleteLine');
    return;
  }
  if (vim.pending === 'y' && e.key === 'y') {
    vim.pending = '';
    vim.yank = ed.getLine(cur.line) + '\n';
    setStatus('yanked line');
    return;
  }
  if (vim.pending === 'g' && e.key === 'g') { vim.pending = ''; ed.setCursor({ line: 0, ch: 0 }); return; }
  vim.pending = '';
  switch (e.key) {
    case 'i': enterInsert(); break;
    case 'a': enterInsert({ line: cur.line, ch: cur.ch + 1 }); break;
    case 'A': enterInsert({ line: cur.line, ch: ed.getLine(cur.line).length }); break;
    case 'I': enterInsert({ line: cur.line, ch: (ed.getLine(cur.line).match(/^\s*/)?.[0] || '').length }); break;
    case 'o': ed.replaceRange('\n', { line: cur.line, ch: ed.getLine(cur.line).length }); enterInsert({ line: cur.line + 1, ch: 0 }); break;
    case 'O': ed.replaceRange('\n', { line: cur.line, ch: 0 }); enterInsert({ line: cur.line, ch: 0 }); break;
    case 'h': ed.execCommand('goCharLeft'); break;
    case 'j': ed.execCommand('goLineDown'); break;
    case 'k': ed.execCommand('goLineUp'); break;
    case 'l': ed.execCommand('goCharRight'); break;
    case 'w': ed.execCommand('goWordRight'); break;
    case 'b': ed.execCommand('goWordLeft'); break;
    case '0': ed.setCursor({ line: cur.line, ch: 0 }); break;
    case '$': ed.execCommand('goLineEnd'); break;
    case 'G': ed.setCursor({ line: ed.lastLine(), ch: 0 }); break;
    case 'x': ed.execCommand('delCharAfter'); break;
    case 'u': ed.undo(); break;
    case 'p': if (vim.yank) ed.replaceRange(vim.yank, { line: cur.line + 1, ch: 0 }); break;
    case '/': openFind(false); break;
    case 'd': case 'y': case 'g': vim.pending = e.key; break;
  }
});

/* ── Global keyboard shortcuts for new features ── */
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey)) return;
  const k = e.key.toLowerCase();
  if (e.shiftKey && k === 'b') { e.preventDefault(); openBibModal(); }
  else if (e.shiftKey && k === 'i') { e.preventDefault(); formatDocument(); }
  else if (e.altKey && e.code === 'Slash') { e.preventDefault(); toggleTexComment(); }
  else if (!e.shiftKey && !e.altKey && k === 'd' && cm.hasFocus()) { e.preventDefault(); selectNextOccurrence(cm); }
});

try {
  if (pref('vim') === 'on') setVimMode(true);
} catch {}

loadState()
  .then(st => {
    restoreChat();
    let requested = null;
    try { requested = sessionStorage.getItem('texeria:openFile'); sessionStorage.removeItem('texeria:openFile'); } catch {}
    const target = (requested && st.files?.includes(requested)) ? requested : st.root;
    return openFile(target);
  })
  .then(() => { const i = cm.getScrollInfo(); markAxis(scrollFraction(i.top, i.height, i.clientHeight)); })
  .then(() => Promise.all([loadIndex(), loadComments(), compile()]));
