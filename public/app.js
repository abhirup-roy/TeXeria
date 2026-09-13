/* Aether — local LaTeX editor front-end. No build step, no framework. */
const $ = (id) => document.getElementById(id);
const api = async (method, path, body) => {
  const r = await fetch(path, body ? { method, headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body) } : { method });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
};

const state = { file: 'main.tex', dirty: false, marks: [], chat: [] };

const cm = CodeMirror.fromTextArea($('code'), {
  mode: 'stex', lineNumbers: true, lineWrapping: true, autoCloseBrackets: true,
  styleActiveLine: true, indentUnit: 2, tabSize: 2,
});

const setStatus = (text, kind = '') => { $('status').textContent = text; $('status').className = `status ${kind}`; };

/* ── files ───────────────────────────────── */
async function loadFiles() {
  const { files } = await api('GET', '/api/files');
  $('files').innerHTML = '';
  for (const name of files) {
    const b = document.createElement('button');
    b.className = 'tab' + (name === state.file ? ' on' : '') + (name === state.file && state.dirty ? ' dirty' : '');
    b.textContent = name;
    b.onclick = () => openFile(name);
    $('files').append(b);
  }
}

async function openFile(name) {
  if (state.dirty) await save();
  const { text } = await api('GET', `/api/file?name=${encodeURIComponent(name)}`);
  state.file = name; state.dirty = false;
  cm.setValue(text); cm.clearHistory(); cm.focus();
  loadFiles();
}

async function save() {
  await api('PUT', '/api/file', { name: state.file, text: cm.getValue() });
  state.dirty = false; loadFiles();
}

/* ── compile ─────────────────────────────── */
let compiling = false;
async function compile() {
  if (compiling) return;
  compiling = true; setStatus('compiling…', 'busy');
  try {
    await save();
    const target = state.file.endsWith('.tex') ? state.file : 'main.tex';
    const r = await api('POST', '/api/compile', { name: target, engine: $('engine').value });
    showLog(r);
    if (r.pdf) {
      $('empty').hidden = true;
      $('pdf').src = `/out/${r.pdf}#toolbar=1&t=${Date.now()}`;
    }
    const n = r.errors.length;
    setStatus(n ? `${n} error${n > 1 ? 's' : ''}` : r.warnings.length ? `${r.warnings.length} warnings` : 'compiled',
      n ? 'err' : 'ok');
  } catch (e) { setStatus(e.message, 'err'); }
  finally { compiling = false; }
}

function showLog({ errors, warnings }) {
  state.marks.forEach(m => cm.removeLineClass(m, 'background', 'cm-err-line'));
  state.marks = [];
  const items = [...errors.map(e => ({ ...e, kind: 'error' })),
                 ...warnings.slice(0, 8).map(w => ({ ...w, kind: 'warn' }))];
  const bar = $('logbar');
  bar.hidden = items.length === 0;
  bar.innerHTML = '';
  for (const it of items) {
    if (it.kind === 'error' && it.line) {
      const ln = Math.min(it.line - 1, cm.lastLine());
      cm.addLineClass(ln, 'background', 'cm-err-line');
      state.marks.push(ln);
    }
    const row = document.createElement('div');
    row.className = 'item' + (it.kind === 'warn' ? ' warn' : '');
    row.innerHTML = `<b>${it.line ? 'L' + it.line : it.kind}</b><span></span>`;
    row.lastChild.textContent = it.msg;
    row.onclick = () => it.line && cm.setCursor({ line: it.line - 1, ch: 0 }) || cm.focus();
    bar.append(row);
  }
}

/* ── assistant ───────────────────────────── */
const render = (text) => {
  const frag = document.createDocumentFragment();
  // Split on fenced code blocks; everything else is plain text.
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

function bubble(cls, content) {
  const d = document.createElement('div');
  d.className = `msg ${cls}`;
  if (typeof content === 'string') d.textContent = content; else d.append(content);
  $('chat').append(d); $('chat').scrollTop = 1e9;
  return d;
}

$('ask').onsubmit = async (e) => {
  e.preventDefault();
  const prompt = $('prompt').value.trim();
  if (!prompt) return;
  $('prompt').value = '';
  bubble('me', prompt);
  const pending = bubble('bot pending', 'thinking…');
  try {
    const { text } = await api('POST', '/api/ai', {
      prompt, context: cm.getValue(), selection: cm.getSelection(), mode: 'chat',
    });
    pending.className = 'msg bot'; pending.textContent = ''; pending.append(render(text));
  } catch (err) { pending.className = 'msg bot'; pending.textContent = '⚠ ' + err.message; }
  $('chat').scrollTop = 1e9;
};

$('prompt').onkeydown = (e) => {
  // Enter sends, Shift+Enter newlines. Cmd/Ctrl+Enter also sends.
  if ((e.key === 'Enter' || e.key === 'Return') && !e.shiftKey) { e.preventDefault(); $('ask').requestSubmit(); }
};
$('clearChat').onclick = () => { $('chat').innerHTML = ''; };

/* ── inline edit (⌘K) ────────────────────── */
function openInline() {
  const sel = cm.getSelection();
  $('inlineHint').textContent = sel ? `${sel.length} chars selected` : 'nothing selected — will insert at cursor';
  $('inline').hidden = false;
  $('inlinePrompt').value = ''; $('inlinePrompt').focus();
}
const closeInline = () => { $('inline').hidden = true; cm.focus(); };
$('inline').onclick = (e) => { if (e.target === $('inline')) closeInline(); };

$('inlineForm').onsubmit = async (e) => {
  e.preventDefault();
  const prompt = $('inlinePrompt').value.trim();
  if (!prompt) return;
  const sel = cm.getSelection();
  const from = cm.getCursor('from'), to = cm.getCursor('to');
  closeInline(); setStatus('claude…', 'busy');
  try {
    const { text } = await api('POST', '/api/ai', { prompt, context: cm.getValue(), selection: sel, mode: 'edit' });
    const clean = text.replace(/^```(?:latex|tex)?\n?/, '').replace(/\n?```$/, '');
    cm.replaceRange(clean, from, to);   // one undo step: ⌘Z reverts the whole edit
    setStatus('applied — ⌘Z to undo', 'ok');
  } catch (err) { setStatus(err.message, 'err'); }
};

/* ── wiring ──────────────────────────────── */
let saveTimer;
cm.on('change', () => {
  state.dirty = true;
  document.querySelector('.tab.on')?.classList.add('dirty');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 1200);   // autosave; compile stays manual
});

cm.setOption('extraKeys', {
  'Cmd-S': compile, 'Ctrl-S': compile,
  'Cmd-K': openInline, 'Ctrl-K': openInline,
});

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); compile(); }
  if ((e.metaKey || e.ctrlKey) && e.key === 'k') { e.preventDefault(); openInline(); }
  if (e.key === 'Escape' && !$('inline').hidden) closeInline();
});

$('compile').onclick = compile;
$('toggleAi').onclick = () => {
  const hidden = $('ai').hidden;
  $('ai').hidden = !hidden;
  $('grid').classList.toggle('with-ai', hidden);
  if (hidden) $('prompt').focus();
};
$('newFile').onclick = async () => {
  const name = window.prompt("New file name", "notes.tex");
  if (!name) return;
  await api('POST', '/api/file', { name });
  openFile(name);
};
$('theme').onclick = () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('theme', next); } catch {}
};

/* resizable editor|preview split */
$('handle').onmousedown = (e) => {
  e.preventDefault();
  const move = (ev) => {
    const ai = $('grid').classList.contains('with-ai');
    const w = ai ? window.innerWidth - 340 : window.innerWidth;
    const pct = Math.min(85, Math.max(15, (ev.clientX / w) * 100));
    $('grid').style.gridTemplateColumns = `${pct}fr 4px ${100 - pct}fr${ai ? ' 340px' : ''}`;
  };
  const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); };
  addEventListener('mousemove', move); addEventListener('mouseup', up);
};

try { document.documentElement.dataset.theme = localStorage.getItem('theme') || 'dark'; } catch {}
openFile('main.tex').then(compile);
