#!/usr/bin/env node
// Local LaTeX editor. Zero dependencies: node:http + latexmk + the `claude` CLI.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, writeFile, readdir, mkdir, stat, rename, unlink, realpath } from 'node:fs/promises';
import { extname, join, resolve, basename, dirname, relative, sep } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));
const PORT = Number(process.env.PORT) || 4711;
const RECENTS = join(homedir(), '.aether.json');   // recent projects, global
const PROJECT_CFG = '.aether.json';                // root document, per project
const CHAT_FILE = '.aether-chat.json';             // conversation, per project

// The open project. Changed by POST /api/project.
let WORK = join(ROOT, 'workspace');
let OUT = join(WORK, '.build');

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.json': 'application/json' };

// Trust boundary. Subfolders are allowed; anything that resolves outside the open
// project, or into a dot-directory, is not. Checked after resolve() so that
// "..", "a/../../b", absolute paths and encoded variants all collapse first.
const safe = (name, base = WORK) => {
  const raw = String(name || '').trim();
  if (!raw) throw new Error('bad filename');
  // Names are project-relative. An absolute path is rejected rather than quietly
  // reinterpreted, so "/etc/passwd" can never become "<project>/etc/passwd".
  if (raw.startsWith('/') || raw.startsWith('\\') || /^[a-zA-Z]:/.test(raw)) {
    throw new Error('path escapes project');
  }
  const full = resolve(base, raw);
  const rel = relative(base, full);
  if (rel === '' || rel.startsWith('..') || resolve(base, rel) !== full) {
    throw new Error('path escapes project');
  }
  if (rel.split(sep).some(seg => seg.startsWith('.'))) throw new Error('bad filename');
  return full;
};

// Project-relative, posix-style — what the client and git both speak.
const relName = (full) => relative(WORK, full).split(sep).join('/');

const SKIP_DIRS = new Set(['node_modules', '.build', '.git']);
async function listFiles(dir = WORK, depth = 0) {
  if (depth > 6) return [];
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...await listFiles(full, depth + 1));
    else out.push(relName(full));
  }
  return out.sort();
}

const json = (res, code, body) => {
  const s = JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(s) });
  res.end(s);
};

const body = (req) => new Promise((ok, no) => {
  let b = ''; req.on('data', c => { b += c; if (b.length > 5e6) no(new Error('too large')); });
  req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch (e) { no(e); } });
});

const rawBody = (req, cap = 20e6) => new Promise((ok, no) => {
  const chunks = []; let n = 0;
  req.on('data', c => { n += c.length; if (n > cap) return no(new Error('file too large')); chunks.push(c); });
  req.on('end', () => ok(Buffer.concat(chunks)));
});

const readJson = (p, fallback) => readFile(p, 'utf8').then(JSON.parse).catch(() => fallback);

// Content hash, not mtime: survives copies, restores and filesystems with coarse clocks.
const version = (text) => createHash('sha1').update(text ?? '').digest('hex').slice(0, 16);

/* ── change notification ──────────────────────────────────────── */
const watchers = new Set();
const selfWrites = new Map();      // path -> version we just wrote, to ignore the echo
let fsWatcher = null;

function announce(file, v) {
  const frame = `event: change\ndata: ${JSON.stringify({ file, version: v })}\n\n`;
  for (const res of watchers) res.write(frame);
}

async function watchProject() {
  fsWatcher?.close();
  fsWatcher = null;
  try {
    const { watch } = await import('node:fs');
    fsWatcher = watch(WORK, { recursive: true }, async (_type, name) => {
      if (!name) return;
      const rel = name.split(sep).join('/');
      if (rel.split('/').some(seg => seg.startsWith('.')) || rel.startsWith('.build')) return;
      const text = await readFile(join(WORK, name), 'utf8').catch(() => null);
      if (text === null) return;
      const v = version(text);
      if (selfWrites.get(rel) === v) return;        // our own save coming back round
      selfWrites.delete(rel);
      announce(rel, v);
    });
  } catch { /* watching is a convenience; a platform without it still works */ }
}

// Run a command, collect output. Never throws on non-zero exit.
const run = (cmd, args, opts = {}) => new Promise((ok) => {
  const p = spawn(cmd, args, { cwd: opts.cwd || WORK, env: process.env });
  let out = '', err = '';
  const timer = setTimeout(() => p.kill('SIGKILL'), opts.timeout ?? 120_000);
  p.stdout.on('data', d => { out += d; });
  p.stderr.on('data', d => { err += d; });
  p.on('error', e => { clearTimeout(timer); ok({ code: -1, out, err: err + e.message }); });
  p.on('close', code => { clearTimeout(timer); ok({ code, out, err }); });
});

// Pull the human-useful lines out of a LaTeX log.
// latexmk runs with -file-line-error, so real errors arrive as "file.tex:12: message".
const parseLog = (log) => {
  const errors = [], warnings = [], seen = new Set();
  const lines = log.split('\n');
  const push = (list, msg, line, file) => {
    const key = `${file}|${line}|${msg}`;
    if (msg && !seen.has(key)) { seen.add(key); list.push({ msg, line, file }); }
  };
  lines.forEach((l, i) => {
    const fileLine = l.match(/^(?:\.\/)?([^:\n]+\.(?:tex|sty|cls)):(\d+):\s*(.+)$/);
    if (fileLine) {
      const msg = fileLine[3].trim();
      // latexmk's own summary lines repeat the last file:line prefix; not real errors.
      if (!msg.startsWith('==>')) push(errors, msg, Number(fileLine[2]), basename(fileLine[1]));
      return;
    }
    if (l.startsWith('! ')) {
      const at = lines.slice(i, i + 6).find(x => /^l\.(\d+)/.test(x));
      return push(errors, l.slice(2).trim(), at ? Number(at.match(/^l\.(\d+)/)[1]) : null, null);
    }
    const warn = l.match(/^(?:LaTeX|Package \w+|Class \w+) Warning:\s*(.+)$/);
    if (warn) push(warnings, warn[1].trim(), null, null);
  });
  return { errors, warnings };
};

/* ── project + root document ──────────────────────────────────── */
const texFiles = async () => (await listFiles()).filter(n => n.endsWith('.tex'));

// The root is what latexmk actually compiles, no matter which file is on screen.
async function resolveRoot() {
  const cfg = await readJson(join(WORK, PROJECT_CFG), {});
  const texs = await texFiles();
  if (cfg.root && texs.includes(cfg.root)) return cfg.root;
  // Fall back to whichever file declares a document class; prefer main.tex.
  for (const name of [...texs].sort((a, b) => (a === 'main.tex' ? -1 : b === 'main.tex' ? 1 : 0))) {
    const text = await readFile(join(WORK, name), 'utf8').catch(() => '');
    if (/^\s*\\documentclass/m.test(text)) return name;
  }
  return texs[0] || 'main.tex';
}

async function setRoot(name) {
  const cfg = await readJson(join(WORK, PROJECT_CFG), {});
  cfg.root = relName(safe(name));
  await writeFile(join(WORK, PROJECT_CFG), JSON.stringify(cfg, null, 2));
}

async function openProject(path) {
  const dir = resolve(path.replace(/^~/, homedir()));
  if (!(await stat(dir)).isDirectory()) throw new Error('not a directory');
  WORK = dir; OUT = join(WORK, '.build');
  chat.session = null;                     // a new project is a new conversation
  chat.fork = false;
  chat.docHash = null;
  chat.files = new Map();
  edit.session = null;
  selfWrites.clear();
  await ensureHistory().catch(() => {});
  await watchProject();
  const stored = await loadChat();             // the conversation comes back with the project
  chat.session = stored.session; chat.fork = !!stored.fork;
  const { recents = [] } = await readJson(RECENTS, {});
  // Drop entries whose folder has gone: a deleted project should not linger, and the
  // test suite's throwaway projects would otherwise pile up in the real recents list.
  const alive = [];
  for (const p of recents) {
    if (p !== dir && await stat(p).then(s => s.isDirectory()).catch(() => false)) alive.push(p);
  }
  const next = [dir, ...alive].slice(0, 12);
  await writeFile(RECENTS, JSON.stringify({ recents: next }, null, 2));
  return dir;
}

/* ── spelling ─────────────────────────────────────────────────── */
const DICTS = ['/usr/share/dict/words', '/usr/dict/words'];
let dictCache;
async function loadDict() {
  if (dictCache !== undefined) return dictCache;
  dictCache = null;
  for (const path of DICTS) {
    const text = await readFile(path, 'utf8').catch(() => null);
    if (!text) continue;
    dictCache = new Set(text.split('\n').map(w => w.trim().toLowerCase()).filter(Boolean));
    break;
  }
  return dictCache;
}

// /usr/share/dict/words is a bare word list with almost no inflections, so
// "clicking" and "collapses" are absent even though "click" and "collapse" are.
// Strip common suffixes and accept the word if any stem is known.
const stems = (l) => {
  const out = [l];
  const add = (x) => { if (x.length > 2) out.push(x); };
  add(l.replace(/['\u2019]s$/, ''));
  if (l.endsWith('s')) { add(l.slice(0, -1)); add(l.slice(0, -2)); }        // -s, -es
  if (l.endsWith('ies')) add(l.slice(0, -3) + 'y');
  for (const suf of ['ing', 'ed', 'er', 'est', 'ly', 'ness', 'ment', 'ation']) {
    if (!l.endsWith(suf) || l.length <= suf.length + 2) continue;
    const base = l.slice(0, -suf.length);
    add(base);
    add(base + 'e');                                                        // hop(e)ing
    if (base.endsWith('i')) add(base.slice(0, -1) + 'y');                   // happ(y)ily
    if (/([bcdfglmnprst])\1$/.test(base)) add(base.slice(0, -1));           // stopp(ed)
  }
  return out;
};

const isWord = (w, dict, custom) => {
  if (/^[A-Z0-9]+$/.test(w)) return true;                 // acronym
  const l = w.toLowerCase();
  if (custom.has(l)) return true;
  return stems(l).some(x => dict.has(x));
};

// Candidates one or two edits away, best first. No word frequencies to go on, so
// prefer one edit over two, then the same first letter, then the closest length.
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const edits1 = (w) => {
  const out = new Set();
  for (let i = 0; i <= w.length; i++) {
    const a = w.slice(0, i), b = w.slice(i);
    if (b) out.add(a + b.slice(1));                                     // delete
    if (b.length > 1) out.add(a + b[1] + b[0] + b.slice(2));            // transpose
    for (const c of LETTERS) {
      if (b) out.add(a + c + b.slice(1));                               // replace
      out.add(a + c + b);                                               // insert
    }
  }
  out.delete(w);
  return out;
};

function suggest(word, dict, custom = new Set()) {
  const l = word.toLowerCase();
  const known = (x) => dict.has(x) || custom.has(x);
  // Same letters in another order ("teh") is the commonest typo of all, so it leads.
  const letters = (x) => [...x].sort().join('');
  const rank = (xs) => [...xs].filter(known).sort((a, b) =>
    (letters(b) === letters(l)) - (letters(a) === letters(l))
    || (b[0] === l[0]) - (a[0] === l[0]) || Math.abs(a.length - l.length) - Math.abs(b.length - l.length)
    || a.localeCompare(b));
  const one = edits1(l);
  // ponytail: edits2 is ~100k candidates for a 10-letter word; fine per right-click, not per keystroke
  let found = rank(one);
  if (found.length < 5 && l.length < 14) {
    const two = new Set();
    for (const e of one) for (const x of edits1(e)) if (!one.has(x) && x !== l) two.add(x);
    found = [...found, ...rank(two)];
  }
  // Keep the author's capitalisation: "Teh" suggests "The", not "the".
  const cap = (s) => (word[0] === word[0].toUpperCase() ? s[0].toUpperCase() + s.slice(1) : s);
  return found.slice(0, 5).map(cap);
}

/* ── project index: labels, refs, citations, bibliography ─────── */
// Everything that reads a whole project is plain functions over {name, text} so it
// can be tested without a filesystem.
const TEXT_EXT = /\.(tex|bib|sty|cls|bst|txt|md)$/;
const REF_RE = /\\([a-zA-Z]*ref)\*?\{([^}]*)\}/g;                  // \ref \eqref \cref \autoref …
const CITE_RE = /\\([a-zA-Z]*cite[a-zA-Z]*)\*?(?:\s*\[[^\]]*\]){0,2}\s*\{([^}]*)\}/g;
const LABEL_RE = /\\label\{([^}]*)\}/g;

// A % that is not escaped starts a comment.
const uncomment = (line) => line.replace(/(^|[^\\])%.*$/, '$1');

// One "key = {value}" field from a bib entry, with nested braces balanced.
function bibField(body, name) {
  const m = body.match(new RegExp(`(?:^|[,\\s])${name}\\s*=\\s*`, 'i'));
  if (!m) return '';
  let i = m.index + m[0].length;
  const open = body[i];
  if (open !== '{' && open !== '"') return (body.slice(i).match(/^[^,}\s]+/) || [''])[0];
  let depth = 0, out = '';
  for (i++; i < body.length; i++) {
    const c = body[i];
    if (open === '"' && c === '"' && depth === 0) break;
    if (c === '{') depth++;
    if (c === '}') { if (depth === 0) break; depth--; }
    out += c;
  }
  // Readable, not typeset: "{\TeX}book" → "TeXbook".
  return out.replace(/\\([a-zA-Z]+)\s*/g, '$1').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
}

function indexProject(files) {
  const labels = [], refs = [], cites = [], bib = [];
  let nociteAll = false;
  for (const { name, text } of files) {
    if (name.endsWith('.bib')) {
      for (const m of text.matchAll(/@(\w+)\s*\{\s*([^,\s}]+)\s*,([\s\S]*?)(?=\n\s*@|$)/g)) {
        if (/^(comment|string|preamble)$/i.test(m[1])) continue;
        bib.push({ key: m[2], type: m[1].toLowerCase(), file: name,
          line: text.slice(0, m.index).split('\n').length,
          author: bibField(m[3], 'author'), year: bibField(m[3], 'year'), title: bibField(m[3], 'title') });
      }
      continue;
    }
    if (!name.endsWith('.tex')) continue;
    const lines = text.split('\n');
    lines.forEach((raw, i) => {
      const l = uncomment(raw), line = i + 1;
      // A hand-written thebibliography counts as a bibliography too.
      for (const m of l.matchAll(/\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
        bib.push({ key: m[1].trim(), type: 'bibitem', file: name, line, author: '', year: '',
          title: l.slice(m.index + m[0].length).trim() });
      }
      for (const m of l.matchAll(LABEL_RE)) labels.push({ key: m[1].trim(), file: name, line, desc: describe(lines, i) });
      for (const m of l.matchAll(REF_RE)) {
        for (const k of m[2].split(',')) if (k.trim()) refs.push({ key: k.trim(), file: name, line });
      }
      for (const m of l.matchAll(CITE_RE)) {
        for (const k of m[2].split(',')) {
          if (k.trim() === '*') nociteAll = true;
          else if (k.trim()) cites.push({ key: k.trim(), file: name, line });
        }
      }
    });
  }
  return { labels, refs, cites, bib, nociteAll };
}

// What a label points at: the heading it sits under, or the caption of its float.
function describe(lines, i) {
  const head = /\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\{([^}]*)\}/;
  for (const j of [i, i - 1]) {
    const m = lines[j] && lines[j].match(head);
    if (m) return `${m[1]}: ${m[2]}`;
  }
  for (let j = Math.max(0, i - 6); j < Math.min(lines.length, i + 7); j++) {
    const m = lines[j].match(/\\caption(?:\[[^\]]*\])?\{(.*)\}?/);
    if (m) return `caption: ${m[1].replace(/\}\s*$/, '').replace(/[{}]/g, '')}`;
  }
  const env = lines.slice(Math.max(0, i - 6), i + 1).reverse().join('\n').match(/\\begin\{([^}]+)\}/);
  return env ? env[1] : uncomment(lines[i]).trim();
}

// Rename a label everywhere it is defined or referenced, comma lists included.
function renameLabel(text, from, to) {
  let count = 0;
  const swap = (list) => list.split(',').map(k => {
    if (k.trim() !== from) return k;
    count++;
    return k.replace(from, to);
  }).join(',');
  const out = text
    .replace(LABEL_RE, (all, k) => (k.trim() === from ? (count++, `\\label{${to}}`) : all))
    .replace(REF_RE, (all, cmd, list) => all.replace(`{${list}}`, `{${swap(list)}}`))
    .replace(/\\hyperref\[([^\]]*)\]/g, (all, k) => (k.trim() === from ? (count++, `\\hyperref[${to}]`) : all));
  return { text: out, count };
}

// After a file or folder moves, point \input, \includegraphics and friends at the new
// path. An argument written without its extension keeps going without one.
const PATH_RE = /\\(input|include|subfile|includegraphics|bibliography|addbibresource)(\s*\[[^\]]*\])?\s*\{([^}]*)\}/g;
function rewritePaths(text, from, to) {
  let count = 0;
  const ext = (p) => (p.match(/\.[a-zA-Z0-9]+$/) || [''])[0];
  const move = (arg) => {
    const p = arg.trim().replace(/^\.\//, '');
    let next = null;
    if (p === from) next = to;
    else if (ext(from) && p === from.slice(0, -ext(from).length)) next = to.slice(0, -ext(to).length || undefined);
    else if (p.startsWith(from + '/')) next = to + p.slice(from.length);
    if (next === null) return arg;
    count++;
    return arg.replace(arg.trim(), next);
  };
  const out = text.replace(PATH_RE, (all, cmd, opt = '', list) =>
    `\\${cmd}${opt}{${list.split(',').map(move).join(',')}}`);
  return { text: out, count };
}

// Literal, case-insensitive, capped: a thesis is many files but not many megabytes.
function searchFiles(files, query, cap = 300) {
  const needle = query.toLowerCase(), hits = [];
  if (!needle) return hits;
  for (const { name, text } of files) {
    const lines = text.split('\n');
    for (let i = 0; i < lines.length && hits.length < cap; i++) {
      const col = lines[i].toLowerCase().indexOf(needle);
      if (col >= 0) hits.push({ file: name, line: i + 1, col, text: lines[i].slice(0, 240) });
    }
  }
  return hits;
}

const readProject = async (filter = (n) => TEXT_EXT.test(n)) => {
  const out = [];
  for (const name of (await listFiles()).filter(filter)) {
    out.push({ name, text: await readFile(join(WORK, name), 'utf8').catch(() => '') });
  }
  return out;
};

/* ── comments ─────────────────────────────────────────────────── */
// A sidecar file, never the source: comments must not change what compiles.
// Anchored by the quoted text plus a line hint, so they survive edits around them.
const COMMENTS_FILE = '.aether-comments.json';
const commentsPath = () => join(WORK, COMMENTS_FILE);
const loadComments = async () => (await readJson(commentsPath(), { comments: [] })).comments || [];
let commentChain = Promise.resolve();
// Read-modify-write, serialised so two quick edits cannot drop one another.
const changeComments = (fn) => {
  const next = commentChain.then(async () => {
    const list = fn(await loadComments());
    await writeFile(commentsPath(), JSON.stringify({ comments: list }, null, 2));
    // Other open windows refetch; the file itself is a dotfile the watcher ignores.
    for (const res of watchers) res.write('event: comments\ndata: {}\n\n');
    return list;
  });
  commentChain = next.catch(() => {});
  return next;
};

/* ── word counts ──────────────────────────────────────────────── */
// The same rough prose count as the editor's: no comments, math or macros.
const countWords = (text) => (text
  .replace(/(^|[^\\])%.*$/gm, '$1').replace(/\$[^$]*\$/g, '').replace(/\\\[[\s\S]*?\\\]/g, '')
  .replace(/\\begin\{(equation|align|gather)\*?\}[\s\S]*?\\end\{\1\*?\}/g, '')
  .replace(/\\[a-zA-Z]+\*?(\[[^\]]*\])?(\{[^}]*\})?/g, ' ')
  .match(/\b[\w'’-]+\b/g) || []).length;

const HEADS = ['part', 'chapter', 'section'];
// The document as it compiles: \input lines replaced by the file they pull in, each
// line still knowing where it came from, then cut at the top heading level in use.
function wordStats(files, root) {
  const byName = new Map(files.map(f => [f.name, f.text]));
  const lines = [];
  const expand = (name, depth = 0) => {
    const text = byName.get(name);
    if (text == null || depth > 5) return;
    text.split('\n').forEach((l, i) => {
      const inc = l.replace(/(^|[^\\])%.*$/, '$1').match(/\\(?:input|include|subfile)\s*\{([^}]+)\}/);
      if (inc) { const c = inc[1].trim(); return expand(c.endsWith('.tex') ? c : `${c}.tex`, depth + 1); }
      lines.push({ file: name, line: i + 1, text: l });
    });
  };
  expand(root);
  const start = lines.findIndex(l => /\\begin\{document\}/.test(l.text));
  const body = lines.slice(start + 1);
  const level = HEADS.find(h => body.some(l => new RegExp(`^\\s*\\\\${h}\\*?\\{`).test(l.text)));
  const parts = [];
  let cur = { title: '(before the first heading)', file: root, line: 1, text: [] };
  for (const l of body) {
    const m = level && l.text.match(new RegExp(`^\\s*\\\\${level}\\*?\\{([^}]*)\\}`));
    if (m) { parts.push(cur); cur = { title: m[1], file: l.file, line: l.line, text: [] }; continue; }
    cur.text.push(l.text);
  }
  parts.push(cur);
  const out = parts.map(p => ({ title: p.title, file: p.file, line: p.line, words: countWords(p.text.join('\n')) }))
    .filter((p, i) => i > 0 || p.words > 0);
  return { level: level || null, parts: out, total: out.reduce((s, p) => s + p.words, 0) };
}

/* ── version history ──────────────────────────────────────────── */
// A separate --git-dir, so a project that is already a git repo keeps its own
// history untouched and we never create a nested repository inside one.
const HIST = () => join(WORK, '.aether-history');
const git = (args) => run('git', ['--git-dir', HIST(), '--work-tree', WORK, ...args]);

async function ensureHistory() {
  const dir = HIST();
  if (await stat(join(dir, 'HEAD')).then(() => true).catch(() => false)) return;
  await run('git', ['--git-dir', dir, '--work-tree', WORK, 'init', '-q', '-b', 'history']);
  await writeFile(join(dir, 'info', 'exclude'),
    '.build/\n.aether-history/\n*.pdf\n*.aux\n*.log\n*.synctex.gz\n*.fls\n*.fdb_latexmk\n*.bbl\n*.blg\n*.out\n');
  await git(['config', 'user.name', 'Aether']);
  await git(['config', 'user.email', 'aether@localhost']);
  await git(['add', '-A']);
  await git(['commit', '-q', '-m', 'Opened in Aether']);
}

// Returns the new commit, or null when nothing actually changed.
async function snapshot(label) {
  await ensureHistory();
  const st = await git(['status', '--porcelain']);
  if (!st.out.trim()) return null;
  await git(['add', '-A']);
  const r = await git(['commit', '-q', '-m', label || 'edit']);
  if (r.code !== 0) return null;
  return (await git(['rev-parse', 'HEAD'])).out.trim();
}

let lastCompile = '';

// Two tabs compiling into one .build corrupt each other's aux files.
let compileChain = Promise.resolve();
const serialize = (fn) => {
  const next = compileChain.then(fn, fn);
  compileChain = next.then(() => {}, () => {});
  return next;
};

/* ── the claude CLI ───────────────────────────────────────────── */
// Document text reaches the model as context, so it can carry whatever the document
// author wrote. Strip every tool: this assistant only needs to produce LaTeX.
const CLAUDE_BASE = ['--disallowed-tools', '*', '--strict-mcp-config'];
// Agent mode is opt-in: Claude may read and edit files, but gets no shell and no network,
// so a hostile document has nowhere to send anything. Every agent turn is snapshotted first.
const CLAUDE_AGENT = ['--tools', 'Read,Edit,Write,Glob,Grep', '--permission-mode', 'acceptEdits',
  '--strict-mcp-config'];
const MODELS = ['fable', 'opus', 'sonnet', 'haiku'];   // the CLI's aliases; it resolves each to a version
// `fork`: the session was imported from Claude Code, so the next turn branches off it
// instead of appending to a conversation that may still be open over there.
const chat = { session: null, docHash: null, files: new Map(), fork: false };
// A ⌘K edit gets its own session so refining an edit never pollutes the conversation.
const edit = { session: null };

const chatPath = () => join(WORK, CHAT_FILE);
const loadChat = () => readJson(chatPath(), { session: null, turns: [] });

async function appendTurns(turns, session) {
  const store = await loadChat();
  delete store.fork;                       // the first turn after an import has branched
  store.turns = [...store.turns, ...turns].slice(-200);
  store.session = session ?? store.session;
  await writeFile(chatPath(), JSON.stringify(store, null, 2)).catch(() => {});
}

// Follow \input / \include from the root so the assistant sees the whole document,
// not just whichever file happens to be on screen.
async function projectContext(openFile) {
  const root = await resolveRoot();
  const seen = new Set();
  const out = [];

  const visit = async (name, depth = 0) => {
    if (depth > 5 || seen.has(name)) return;
    seen.add(name);
    let full;
    try { full = safe(name); } catch { return; }
    const text = await readFile(full, 'utf8').catch(() => null);
    if (text === null) return;
    out.push({ name, text });
    for (const m of text.matchAll(/\\(?:input|include)\s*\{([^}]+)\}/g)) {
      const child = m[1].trim();
      await visit(child.endsWith('.tex') ? child : `${child}.tex`, depth + 1);
    }
  };

  await visit(root);
  if (openFile && !seen.has(openFile)) await visit(openFile);   // scratch files too
  return { root, files: out };
}

// Only the files that changed since this session last saw them are worth resending.
function bundleContext({ root, files }, session) {
  const parts = [], unchanged = [], sent = [];
  for (const f of files) {
    const h = hash(f.text);
    if (session?.session && session.files.get(f.name) === h) { unchanged.push(f.name); continue; }
    session?.files.set(f.name, h);
    sent.push(f.name);
    parts.push(`--- FILE: ${f.name}${f.name === root ? ' (root document)' : ''} ---\n${f.text}`);
  }
  if (unchanged.length) parts.push(`(unchanged since the last message: ${unchanged.join(', ')})`);
  return { text: parts.join('\n\n'), sent, unchanged, total: files.length };
}

const RULES = {
  edit: 'You are editing LaTeX. Reply with ONLY the replacement LaTeX for the selected text. No markdown fences, no commentary.',
  // A refinement revises the answer to the ORIGINAL selection. Without this the model
  // edits its own previous output and drifts away from what the author selected.
  refine: 'Revise your replacement for the SAME originally selected text. Apply the new instruction to the ORIGINAL selection, not to your previous answer. Reply with ONLY the replacement LaTeX. No markdown fences, no commentary.',
  chat: 'You are a LaTeX writing assistant. Be brief. Use fenced ```latex blocks for any code.',
  agent: 'You are a LaTeX writing assistant working inside the project folder. Make the requested changes directly with your file tools, keep edits minimal, then say briefly what you changed.',
};

/* ── Claude Code's own sessions ───────────────────────────────── */
// Claude Code keeps one .jsonl per session under ~/.claude/projects/<the working
// directory with every non-alphanumeric character turned into "-">.
const ccDir = async () => join(homedir(), '.claude', 'projects',
  (await realpath(WORK).catch(() => WORK)).replace(/[^a-zA-Z0-9]/g, '-'));

// What the person typed, without the wrapping Claude Code or Aether put around it.
const humanText = (content) => {
  const text = typeof content === 'string' ? content
    : Array.isArray(content) ? content.filter(b => b.type === 'text').map(b => b.text).join('\n') : '';
  const cmd = text.match(/<command-name>([^<]+)<\/command-name>/);
  if (cmd) return `${cmd[1]} ${text.match(/<command-args>([^<]*)<\/command-args>/)?.[1] ?? ''}`.trim();
  const req = text.lastIndexOf('--- REQUEST ---\n');
  return (req >= 0 ? text.slice(req + 16) : text)
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
};

// A transcript reduced to the conversation: tool calls, hooks and subagents dropped.
function parseTranscript(raw) {
  const turns = [];
  let title = '';
  for (const line of raw.split('\n')) {
    // Request dumps are most of a transcript's bytes and never part of the conversation.
    if (!line || line.startsWith('{"type":"api-request')) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.type === 'custom-title' && m.customTitle && m.customTitle !== 'New session') title = m.customTitle;
    if (m.isSidechain || m.isMeta || !m.message) continue;
    const at = Date.parse(m.timestamp) || 0;
    if (m.type === 'user') {
      const text = humanText(m.message.content);
      if (text && !text.startsWith('<')) turns.push({ role: 'user', text, at });
    } else if (m.type === 'assistant') {
      const c = m.message.content;
      const text = (Array.isArray(c) ? c.filter(b => b.type === 'text').map(b => b.text).join('') : String(c ?? '')).trim();
      if (!text) continue;
      const last = turns.at(-1);
      if (last?.role === 'assistant') last.text += `\n\n${text}`;
      else turns.push({ role: 'assistant', text, at });
    }
  }
  return { title: title || (turns.find(t => t.role === 'user')?.text ?? '').slice(0, 80), turns };
}

const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// ponytail: re-reads every transcript per listing; cache by mtime if a project
// collects enough sessions for the menu to feel slow.
async function listSessions() {
  const dir = await ccDir();
  const out = [];
  for (const name of await readdir(dir).catch(() => [])) {
    const id = name.replace(/\.jsonl$/, '');
    if (!name.endsWith('.jsonl') || !SESSION_ID.test(id)) continue;
    const full = join(dir, name);
    const { title, turns } = parseTranscript(await readFile(full, 'utf8').catch(() => ''));
    if (turns.length) out.push({ id, title, turns: turns.length, at: (await stat(full)).mtimeMs });
  }
  return out.sort((a, b) => b.at - a.at);
}

// The CLI announces its slash commands (skills, plugins, project commands) before it
// calls the model, so one aborted launch is enough to learn them.
const cc = { dir: null, commands: [], models: null };
const noteInit = (msg) => { cc.dir = WORK; cc.commands = msg.slash_commands || []; };

// The CLI's opening message, read from a launch that is killed before it calls the model.
const probeInit = (model) => new Promise((ok) => {
  const p = spawn('claude', ['-p', ...CLAUDE_BASE, '--output-format', 'stream-json', '--verbose',
    ...(model ? ['--model', model] : []), '--', 'hi'],
    { cwd: WORK, env: process.env, stdio: ['ignore', 'pipe', 'ignore'] });
  const timer = setTimeout(() => p.kill('SIGKILL'), 30_000);
  let buf = '', init = null;
  p.stdout.on('data', (d) => {
    buf += d;
    const line = buf.split('\n').slice(0, -1).find(l => l.includes('"subtype":"init"'));
    if (!line) return;                     // slice: the last piece may be half a line
    try { init = JSON.parse(line); } catch {}
    p.kill('SIGKILL');
  });
  p.on('error', () => { clearTimeout(timer); ok(null); });
  p.on('close', () => { clearTimeout(timer); ok(init); });
});

// It announces its slash commands (skills, plugins, project commands) there.
async function claudeCommands() {
  if (cc.dir !== WORK || !cc.commands.length) { const init = await probeInit(); if (init) noteInit(init); }
  return cc.dir === WORK ? cc.commands : [];
}

// And the exact version each alias resolves to on this machine's CLI and account.
// An alias the CLI does not know comes back unchanged, which is how it is dropped.
function claudeModels() {
  cc.models ??= Promise.all(['', ...MODELS].map(async (alias) =>
    ({ alias, id: (await probeInit(alias))?.model || '' })))
    .then((all) => {
      const known = all.filter(m => m.id && m.id !== m.alias);
      if (!known.length) cc.models = null;   // CLI missing or broken: ask again next time
      return known;
    });
  return cc.models;
}

const hash = (s) => createHash('sha1').update(s).digest('hex');

// A resumed session still has the document from the previous turn in its context.
// Resending it every time pays for the whole thing again on each follow-up, so send
// it only when it has actually changed since this session last saw it.
const buildPrompt = ({ mode, prompt, context = '', selection = '', project = '', log = '' },
                     session = null) => {
  let doc = context && `--- DOCUMENT ---\n${context}`;
  if (session && context) {
    const h = hash(context);
    // Only a resumed session already holds the document. The hash is recorded on the
    // first turn too, or the document would be sent twice before this ever engages.
    doc = (session.session && h === session.docHash)
      ? '(document unchanged since the last message)'
      : `--- DOCUMENT ---\n${context}`;
    session.docHash = h;
  }
  return [
    RULES[mode] || RULES.chat,
    project || doc,
    log && `--- LAST COMPILE ---\n${log}`,
    selection && `--- SELECTED ---\n${selection}`,
    `--- REQUEST ---\n${prompt}`,
  ].filter(Boolean).join('\n\n');
};

// The OS folder dialog. A browser page can never learn a real path, but this server
// runs on the user's own machine, so it can show the native picker on their behalf.
const PICKERS = {
  darwin: ['osascript', ['-e', 'POSIX path of (choose folder with prompt "Open project folder")']],
  win32: ['powershell', ['-NoProfile', '-Command',
    "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; if ($d.ShowDialog() -eq 'OK') { $d.SelectedPath }"]],
};
const LINUX_PICKER = ['zenity', ['--file-selection', '--directory', '--title=Open project folder']];

// Hand a URL or folder to the OS: the default browser, or Finder / Explorer / the file manager.
const openExternal = (target) => {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [target]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', target]] : ['xdg-open', [target]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
};

// A new project: the folder and a starter main.tex. An existing main.tex is left alone.
async function newProject(path) {
  const dir = resolve(String(path).replace(/^~/, homedir()));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'main.tex'), SAMPLE, { flag: 'wx' })
    .catch(e => { if (e.code !== 'EEXIST') throw e; });
}

/* ── routes ───────────────────────────────────────────────────── */
const routes = {
  'GET /api/state': async (req, res) => {
    const files = await listFiles();
    const { recents = [] } = await readJson(RECENTS, {});
    json(res, 200, { project: WORK, name: basename(WORK), root: await resolveRoot(), files, recents });
  },

  'POST /api/project': async (req, res) => {
    const { path, create } = await body(req);
    if (create) await newProject(path);
    const dir = await openProject(path);
    json(res, 200, { project: dir, name: basename(dir), root: await resolveRoot() });
  },

  'POST /api/reveal': async (req, res) => {
    openExternal(WORK);
    json(res, 200, { ok: true });
  },

  'POST /api/pick-folder': async (req, res) => {
    const [cmd, args] = PICKERS[process.platform] || LINUX_PICKER;
    const { code, out } = await run(cmd, args, { timeout: 30 * 60_000 });   // a person is choosing
    if (code === -1) throw new Error(`no folder picker available (${cmd})`);
    const path = out.trim();
    json(res, 200, { path: code === 0 && path ? path : null });   // null: cancelled
  },

  'POST /api/root': async (req, res) => {
    const { name } = await body(req);
    await setRoot(name);
    json(res, 200, { root: await resolveRoot() });
  },

  'GET /api/files': async (req, res) => {
    json(res, 200, { files: await listFiles() });
  },

  'GET /api/file': async (req, res, url) => {
    // A binary file decoded as UTF-8 and saved back is destroyed (it cost a figure once),
    // so the editor is never handed one. NUL never appears in LaTeX source.
    const buf = await readFile(safe(url.searchParams.get('name')));
    if (buf.includes(0)) throw new Error('not a text file — it cannot be opened in the editor');
    const text = buf.toString('utf8');
    json(res, 200, { text, version: version(text) });
  },

  // Optimistic concurrency. The client sends the version it last read; if the file
  // moved on since (another window, an external editor), the write is refused rather
  // than silently discarding those changes.
  'PUT /api/file': async (req, res) => {
    const { name, text, base, force } = await body(req);
    const p = safe(name);
    const current = await readFile(p, 'utf8').catch(() => null);
    if (current !== null && base !== undefined && !force) {
      const now = version(current);
      if (now !== base) {
        return json(res, 409, { error: 'file changed on disk', conflict: true,
          text: current, version: now });
      }
    }
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, text ?? '');
    const v = version(text ?? '');
    selfWrites.set(relName(p), v);          // so our own write does not echo back
    json(res, 200, { ok: true, version: v });
  },

  // Tells open windows when a file changes underneath them.
  'GET /api/watch': async (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache',
      connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write(': connected\n\n');
    watchers.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => { clearInterval(ping); watchers.delete(res); });
  },

  'POST /api/file': async (req, res) => {
    const { name } = await body(req);
    const p = safe(name);
    await mkdir(dirname(p), { recursive: true });
    await stat(p).catch(() => writeFile(p, ''));
    json(res, 200, { ok: true, name: relName(p) });
  },

  'POST /api/upload': async (req, res, url) => {
    const name = url.searchParams.get('name') || '';
    // Any project file (figures, .bib, .cls, data), but never a dotfile: a write into
    // .aether-history/hooks or .git would be code execution.
    if (name.split(/[\\/]/).some(seg => seg.startsWith('.'))) throw new Error('hidden files cannot be uploaded');
    const p = safe(name);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, await rawBody(req));
    json(res, 200, { name: relName(p) });
  },

  // Spell check: the client sends the distinct words it found, we return the ones
  // no dictionary knows. Lets the client own all the LaTeX-aware tokenising.
  'POST /api/spell': async (req, res) => {
    const { words = [] } = await body(req);
    const dict = await loadDict();
    if (!dict) return json(res, 200, { unknown: [], available: false });
    const custom = new Set((await readJson(join(WORK, PROJECT_CFG), {})).words || []);
    const unknown = words.filter(w => !isWord(w, dict, custom));
    json(res, 200, { unknown, available: true });
  },

  'POST /api/spell/add': async (req, res) => {
    const { word } = await body(req);
    const cfg = await readJson(join(WORK, PROJECT_CFG), {});
    cfg.words = [...new Set([...(cfg.words || []), String(word).toLowerCase()])].sort();
    await writeFile(join(WORK, PROJECT_CFG), JSON.stringify(cfg, null, 2));
    json(res, 200, { words: cfg.words });
  },

  'POST /api/spell/suggest': async (req, res) => {
    const { word } = await body(req);
    const dict = await loadDict();
    const custom = new Set((await readJson(join(WORK, PROJECT_CFG), {})).words || []);
    json(res, 200, { suggestions: dict ? suggest(String(word || ''), dict, custom) : [] });
  },

  /* ── whole-project reads ── */
  'GET /api/search': async (req, res, url) => {
    json(res, 200, { hits: searchFiles(await readProject(), url.searchParams.get('q') || '') });
  },

  'GET /api/index': async (req, res) => {
    json(res, 200, indexProject(await readProject(n => /\.(tex|bib)$/.test(n))));
  },

  // Renames a label in every file. `dry` reports what would change, so the author
  // sees the reach of it before anything is written.
  'POST /api/labels/rename': async (req, res) => {
    const { from, to, dry } = await body(req);
    if (!from || !/^[^\s{},%\\#]+$/.test(String(to || ''))) throw new Error('bad label name');
    const files = await readProject(n => n.endsWith('.tex'));
    if (from !== to && indexProject(files).labels.some(l => l.key === to)) throw new Error(`label ${to} already exists`);
    const changes = [];
    for (const f of files) {
      const r = renameLabel(f.text, from, to);
      if (r.count) changes.push({ file: f.name, count: r.count, text: r.text });
    }
    if (!dry && changes.length) {
      await snapshot(`before renaming label ${from}`);
      for (const c of changes) await writeFile(safe(c.file), c.text);
      await snapshot(`renamed label ${from} → ${to}`);
    }
    json(res, 200, { changes: changes.map(({ file, count }) => ({ file, count })) });
  },

  // Moves a file or folder, then repoints every \input/\includegraphics at it and
  // carries the root setting and any comments along.
  'POST /api/rename': async (req, res) => {
    const b = await body(req);
    const src = safe(b.from), dst = safe(b.to);
    const from = relName(src), to = relName(dst);
    if (from === to) return json(res, 200, { name: to, changed: [] });
    if (await stat(dst).then(() => true).catch(() => false)) throw new Error(`${to} already exists`);
    if (to.startsWith(from + '/')) throw new Error('cannot move a folder into itself');
    await snapshot(`before moving ${from}`);
    await mkdir(dirname(dst), { recursive: true });
    await rename(src, dst);
    const moved = (p) => (p === from ? to : p.startsWith(from + '/') ? to + p.slice(from.length) : p);

    const changed = [];
    for (const f of await readProject(n => n.endsWith('.tex'))) {
      const r = rewritePaths(f.text, from, to);
      if (r.count) { await writeFile(safe(f.name), r.text); changed.push(f.name); }
    }
    const cfg = await readJson(join(WORK, PROJECT_CFG), {});
    if (cfg.root && moved(cfg.root) !== cfg.root) {
      cfg.root = moved(cfg.root);
      await writeFile(join(WORK, PROJECT_CFG), JSON.stringify(cfg, null, 2));
    }
    await changeComments(list => list.map(c => ({ ...c, file: moved(c.file) })));
    await snapshot(`moved ${from} → ${to}`);
    json(res, 200, { name: to, changed });
  },

  // Files only. Snapshots first and answers with that revision, so the delete can be
  // undone from it — unless history never tracked the file (PDFs, build output).
  'POST /api/delete': async (req, res) => {
    const { name, dry } = await body(req);
    const p = safe(name), rel = relName(p);
    if (!(await stat(p)).isFile()) throw new Error('only files can be deleted');
    await snapshot(`before deleting ${rel}`);
    const tracked = (await git(['ls-files', '--error-unmatch', '--', rel])).code === 0;
    if (dry) return json(res, 200, { tracked });
    const rev = (await git(['rev-parse', 'HEAD'])).out.trim();
    await unlink(p);
    await changeComments(list => list.filter(c => c.file !== rel));
    await snapshot(`deleted ${rel}`);
    json(res, 200, { tracked, rev: tracked ? rev : null });
  },

  /* ── comments ── */
  'GET /api/comments': async (req, res) => json(res, 200, { comments: await loadComments() }),

  // One route, three verbs: { add } | { update: {id, ...fields} } | { remove: id }.
  'POST /api/comments': async (req, res) => {
    const { add, update, remove } = await body(req);
    const comments = await changeComments((list) => {
      if (add) {
        if (!String(add.text || '').trim()) throw new Error('empty comment');
        list.push({ id: randomUUID().slice(0, 8), file: relName(safe(add.file)), line: Number(add.line) || 1,
          quote: String(add.quote || ''), text: String(add.text).trim(), at: Date.now(), resolved: false });
      }
      for (const u of [].concat(update || [])) {
        const c = list.find(x => x.id === u.id);
        if (!c) continue;
        for (const k of ['text', 'resolved', 'line', 'quote']) if (k in u) c[k] = u[k];
      }
      return remove ? list.filter(c => c.id !== remove) : list;
    });
    json(res, 200, { comments });
  },

  /* ── history ── */
  'POST /api/snapshot': async (req, res) => {
    const { label } = await body(req);
    json(res, 200, { commit: await snapshot(label) });
  },

  'GET /api/history': async (req, res, url) => {
    await ensureHistory();
    const file = url.searchParams.get('file');
    const args = ['log', '--format=%H%x1f%ct%x1f%s', '-n', '80'];
    if (file) args.push('--', relName(safe(file)));
    const r = await git(args);
    const entries = r.out.trim().split('\n').filter(Boolean).map(l => {
      const [hash, at, subject] = l.split('\x1f');
      return { hash, at: Number(at) * 1000, subject };
    });
    json(res, 200, { entries });
  },

  // What this file looked like at that point, plus the diff that commit introduced.
  'GET /api/history/file': async (req, res, url) => {
    const rev = url.searchParams.get('rev');
    const rel = relName(safe(url.searchParams.get('file')));
    if (!/^[0-9a-f]{4,40}$/.test(String(rev))) throw new Error('bad revision');
    const [show, diff] = await Promise.all([
      git(['show', `${rev}:${rel}`]),
      git(['show', '--format=', '--unified=3', rev, '--', rel]),
    ]);
    if (show.code !== 0) throw new Error(`${rel} did not exist at that point`);
    json(res, 200, { text: show.out, diff: diff.out });
  },

  'POST /api/history/restore': async (req, res) => {
    const { rev, file } = await body(req);
    if (!/^[0-9a-f]{4,40}$/.test(String(rev))) throw new Error('bad revision');
    const rel = relName(safe(file));
    await snapshot(`before restoring ${rel}`);
    const r = await git(['checkout', rev, '--', rel]);
    if (r.code !== 0) throw new Error(r.err.trim() || 'restore failed');
    await snapshot(`restored ${rel} to ${String(rev).slice(0, 7)}`);
    json(res, 200, { text: await readFile(safe(file), 'utf8') });
  },

  // Always compiles the root document, whichever file the editor has open.
  'POST /api/compile': async (req, res) => {
    const { engine = 'pdflatex' } = await body(req);
    const target = await resolveRoot();
    await snapshot('compile').catch(() => {});
    const r = await serialize(async () => {
      await mkdir(OUT, { recursive: true });
      // Default zlib level 9 re-deflates every image on every compile: 10-26s on a
      // figure-heavy paper against ~2s at level 1, for a PDF within ~15% of the size.
      // ponytail: fixed level 1; add a "final" compile at level 9 if file size matters.
      const flag = engine === 'xelatex'
        ? ['-xelatex', '-e', "$xdvipdfmx='xdvipdfmx -z 1 -E -o %D %O %S'"]
        : ['-pdf', '-usepretex=\\pdfcompresslevel=1 '];
      return run('latexmk', [...flag, '-synctex=1', '-interaction=nonstopmode',
        '-file-line-error', '-halt-on-error', `-outdir=${OUT}`, target]);
    });
    const logPath = join(OUT, target.replace(/\.tex$/, '.log'));
    const log = await readFile(logPath, 'utf8').catch(() => r.out + r.err);
    const pdf = target.replace(/\.tex$/, '.pdf');
    const built = await stat(join(OUT, pdf)).then(() => true).catch(() => false);
    const parsed = parseLog(log);
    lastCompile = parsed.errors.length || parsed.warnings.length
      ? [...parsed.errors.map(e => `error ${e.file || target}:${e.line ?? '?'}: ${e.msg}`),
         ...parsed.warnings.slice(0, 10).map(w => `warning: ${w.msg}`)].join('\n')
      : '';
    json(res, 200, { ok: r.code === 0 && built, root: target, pdf: built ? pdf : null, ...parsed });
  },

  // SyncTeX: map a PDF point to a source line, or a source line to a PDF point.
  // synctex resolves paths relative to the directory it runs in, so run it in WORK.
  'POST /api/synctex': async (req, res) => {
    const { mode, pdf = 'main.pdf', tex = 'main.tex', page, x, y, line } = await body(req);
    const pdfPath = join(OUT, basename(pdf));
    const args = mode === 'view'
      // The project-relative path: a bare basename never matches a file in a subfolder.
      ? ['view', '-i', `${Number(line)}:1:${relName(safe(tex))}`, '-o', pdfPath]
      : ['edit', '-o', `${Number(page)}:${Number(x)}:${Number(y)}:${pdfPath}`];
    const r = await run('synctex', args);
    const grab = (k) => { const m = r.out.match(new RegExp(`^${k}:(.+)$`, 'm')); return m && m[1].trim(); };
    if (mode === 'view') {
      const p = grab('Page'), vy = grab('v'), h = grab('h');
      if (!p) return json(res, 404, { error: 'no synctex match for that line' });
      return json(res, 200, { page: Number(p), x: Number(h), y: Number(vy) });
    }
    const src = grab('Input'), ln = grab('Line');
    if (!ln) return json(res, 404, { error: 'no synctex match for that point' });
    // synctex reports real paths; a project reached through a symlink (/var → /private/var
  // on macOS) must still come back project-relative.
  const real = async (p) => realpath(p).catch(() => p);
  const file = src ? relative(await real(WORK), await real(resolve(WORK, src))).split(sep).join('/') : relName(safe(tex));
  json(res, 200, { file, line: Number(ln) });
  },

  // One-shot ask, used by the ⌘K inline edit. Deliberately has no memory:
  // each edit should stand on its own.
  'POST /api/ai': async (req, res) => {
    const r = await run('claude', ['-p', ...CLAUDE_BASE, '--', buildPrompt(await body(req))], { timeout: 180_000 });
    if (r.code !== 0) return json(res, 502, { error: (r.err || r.out || 'claude CLI failed').slice(0, 2000) });
    json(res, 200, { text: r.out.trim() });
  },

  // Chat: streams tokens as they arrive and resumes the same Claude session
  // across turns, so follow-up questions actually follow up.
  'POST /api/ai/stream': async (req, res) => {
    const opts = await body(req);
    if (opts.reset) {
      chat.session = null; chat.docHash = null; chat.files.clear(); chat.fork = false;
      await writeFile(chatPath(), JSON.stringify({ session: null, turns: [] }, null, 2)).catch(() => {});
    }
    // Read from disk rather than trusting one editor buffer: the client saves first.
    const ctx = await projectContext(opts.file).catch(() => null);
    let stats = null;
    if (ctx) { const b = bundleContext(ctx, chat); opts.project = b.text; stats = b; }
    if (opts.includeLog !== false) opts.log = lastCompile;
    const agent = !!opts.agent;
    // A Claude Code command has to reach the CLI bare: wrapped in the document it is just text.
    const command = /^\/[\w:-]+/.test(opts.prompt || '');
    const prompt = command ? opts.prompt : buildPrompt({ ...opts, mode: agent ? 'agent' : 'chat' }, chat);
    if (agent) await snapshot('before Claude edits').catch(() => {});
    const fork = chat.fork; chat.fork = false;

    await streamClaude(req, res, {
      prompt, fork,
      base: agent ? CLAUDE_AGENT : CLAUDE_BASE,
      model: MODELS.includes(opts.model) ? opts.model : null,
      timeout: agent ? 900_000 : 300_000,
      session: chat.session,
      onSession: (id) => { chat.session = id; },
      done: () => ({ session: chat.session, chars: prompt.length,
        sent: stats?.sent ?? [], unchanged: stats?.unchanged ?? [], files: stats?.total ?? 0 }),
      after: (text) => appendTurns([{ role: 'user', text: opts.prompt, at: Date.now() },
                                    { role: 'assistant', text, at: Date.now() }], chat.session),
    });
  },

  // ⌘K: the same streaming, on its own session. A refinement resumes that session so
  // it can revise, but the refine rule points it back at the ORIGINAL selection.
  'POST /api/ai/edit': async (req, res) => {
    const opts = await body(req);
    if (opts.reset) edit.session = null;
    const refining = !!edit.session;
    const ctx = await projectContext(opts.file).catch(() => null);
    const prompt = refining
      ? [RULES.refine, `--- NEW INSTRUCTION ---\n${opts.prompt}`].join('\n\n')
      : buildPrompt({ ...opts, mode: 'edit',
          project: ctx ? bundleContext(ctx, null).text : '' });

    await streamClaude(req, res, {
      prompt,
      session: edit.session,
      onSession: (id) => { edit.session = id; },
      done: () => ({ session: edit.session, chars: prompt.length, refining }),
    });
  },

  'GET /api/chat': async (req, res) => json(res, 200, await loadChat()),

  // Earlier Claude Code conversations held in this folder, newest first.
  'GET /api/claude/sessions': async (req, res) => json(res, 200, { sessions: await listSessions() }),

  // Bring one in: its turns fill the chat and the next message continues from it.
  'POST /api/claude/import': async (req, res) => {
    const { id } = await body(req);
    if (!SESSION_ID.test(id || '')) throw new Error('bad session id');
    const { turns } = parseTranscript(await readFile(join(await ccDir(), `${id}.jsonl`), 'utf8'));
    Object.assign(chat, { session: id, docHash: null, fork: true });
    chat.files.clear();
    const store = { session: id, fork: true, turns: turns.slice(-200) };
    await writeFile(chatPath(), JSON.stringify(store, null, 2));
    json(res, 200, store);
  },

  'GET /api/claude/commands': async (req, res) => json(res, 200, { commands: await claudeCommands() }),
  'GET /api/claude/models': async (req, res) => json(res, 200, { models: await claudeModels() }),

  'GET /api/words': async (req, res) => {
    const root = await resolveRoot();
    const stats = wordStats(await readProject(n => n.endsWith('.tex')), root);
    const { wordTarget = null } = await readJson(join(WORK, PROJECT_CFG), {});
    json(res, 200, { ...stats, root, target: wordTarget });
  },

  'POST /api/words/target': async (req, res) => {
    const { target } = await body(req);
    const cfg = await readJson(join(WORK, PROJECT_CFG), {});
    cfg.wordTarget = Number(target) > 0 ? Math.round(Number(target)) : null;
    await writeFile(join(WORK, PROJECT_CFG), JSON.stringify(cfg, null, 2));
    json(res, 200, { target: cfg.wordTarget });
  },
};

// One place that knows how to run the CLI and turn its stream-json into SSE.
async function streamClaude(req, res, { prompt, session, onSession, done, after,
                                        base = CLAUDE_BASE, model, fork, timeout = 300_000 }) {
  const args = ['-p', ...base, '--output-format', 'stream-json',
    '--include-partial-messages', '--verbose'];
  if (model) args.push('--model', model);
  if (session) args.push('--resume', session);
  if (session && fork) args.push('--fork-session');
  args.push('--', prompt);
  console.log(`ai: ${prompt.length} chars${session ? ' (resumed)' : ' (new session)'}`);

  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache',
    connection: 'keep-alive', 'x-accel-buffering': 'no' });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  // stdin closed: left open, the CLI waits three seconds for piped input on every call.
  const p = spawn('claude', args, { cwd: WORK, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  const timer = setTimeout(() => p.kill('SIGKILL'), timeout);
  req.on('close', () => { clearTimeout(timer); p.kill('SIGKILL'); });

  let buf = '', text = '', stderr = '', failed = '', usage = {};
  p.stderr.on('data', d => { stderr += d; });
  p.stdout.on('data', (d) => {
    buf += d;
    const lines = buf.split('\n');
    buf = lines.pop();                       // keep the partial line for the next chunk
    for (const line of lines) {
      if (!line.trim()) continue;
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      if (msg.session_id) onSession(msg.session_id);
      const delta = msg.type === 'stream_event' && msg.event?.type === 'content_block_delta'
        && msg.event.delta?.type === 'text_delta' && msg.event.delta.text;
      if (delta) { text += delta; send('delta', delta); }
      if (msg.type === 'system' && msg.subtype === 'init') { noteInit(msg); usage.model = msg.model; }
      // Agent mode: say which file is being touched, as Claude Code does.
      if (msg.type === 'assistant') {
        for (const b of msg.message?.content || []) {
          if (b.type !== 'tool_use') continue;
          const target = b.input?.file_path || b.input?.pattern || b.input?.path || '';
          send('tool', { name: b.name, target: String(target).replace(`${WORK}/`, '') });
        }
      }
      if (msg.type === 'result') {
        if (msg.is_error) failed = String(msg.result || 'claude failed');
        if (!text && !msg.is_error && msg.result) text = String(msg.result);   // command output
        usage.cost = msg.total_cost_usd; usage.turns = msg.num_turns;
      }
    }
  });
  p.on('error', (e) => { clearTimeout(timer); send('error', e.message); res.end(); });
  p.on('close', async (code) => {
    clearTimeout(timer);
    if (failed || (code !== 0 && !text)) send('error', (failed || stderr || 'claude CLI failed').slice(0, 2000));
    else {
      if (after) await after(text).catch(() => {});
      send('done', { text, ...usage, ...done() });
    }
    res.end();
  });
}

const serveStatic = async (res, urlPath) => {
  const rel = urlPath === '/' ? '/index.html' : urlPath;
  const file = join(ROOT, 'public', rel);
  if (!file.startsWith(join(ROOT, 'public'))) { res.writeHead(403).end(); return; }
  const data = await readFile(file);
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
  res.end(data);
};

export { parseTranscript, parseLog, safe, relName, isWord, stems, buildPrompt, version, setWork,
  suggest, indexProject, renameLabel, rewritePaths, searchFiles, wordStats };
const setWork = (dir) => { WORK = dir; OUT = join(dir, '.build'); };

// `node server.js --selftest` — kept as a fast smoke check; tests/ covers more.
if (process.argv[2] === '--selftest') {
  const { strict: assert } = await import('node:assert');
  const a = parseLog('./broken.tex:3: Undefined control sequence.\nLaTeX Warning: Reference `x\' undefined.');
  assert.deepEqual(a.errors, [{ msg: 'Undefined control sequence.', line: 3, file: 'broken.tex' }]);
  assert.equal(a.warnings.length, 1);
  const b = parseLog('! Missing $ inserted.\n<inserted text>\nl.42 x_1');
  assert.deepEqual(b.errors, [{ msg: 'Missing $ inserted.', line: 42, file: null }]);
  assert.deepEqual(parseLog('This is pdfTeX\nOutput written on main.pdf'), { errors: [], warnings: [] });
  assert.deepEqual(parseLog('./main.tex:9: ==> Fatal error occurred').errors, []);

  // safe() is the only thing standing between a client string and the filesystem.
  WORK = '/tmp/proj';
  assert.equal(safe('main.tex'), '/tmp/proj/main.tex');
  assert.equal(safe('chapters/intro.tex'), '/tmp/proj/chapters/intro.tex');
  assert.equal(safe('a/../b.tex'), '/tmp/proj/b.tex');
  for (const bad of ['../escape.tex', 'a/../../escape.tex', '/etc/passwd', '/main.tex', '..',
                     '.aether-history/config', 'chapters/../.hidden/x', '', '   ',
                     '/tmp/proj-evil/x.tex']) {
    assert.throws(() => safe(bad), /escapes project|bad filename/, `should reject ${JSON.stringify(bad)}`);
  }
  assert.equal(relName('/tmp/proj/chapters/intro.tex'), 'chapters/intro.tex');

  const dict = new Set(['click', 'collapse', 'theorem', 'happy', 'stop', 'study', 'state']);
  const known = (w) => isWord(w, dict, new Set());
  for (const w of ['click', 'clicking', 'clicked', 'clicks', 'collapses', 'collapse',
                   'happily', 'stopped', 'studies', 'statement', 'PDF', 'LaTeX'.toUpperCase()]) {
    assert.ok(known(w), `${w} should be accepted`);
  }
  for (const w of ['teh', 'flurbish', 'gribbet']) assert.ok(!known(w), `${w} should be flagged`);
  assert.ok(isWord('flurbish', dict, new Set(['flurbish'])), 'custom dictionary should win');

  console.log('selftest ok');
  process.exit(0);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    const handler = routes[`${req.method} ${url.pathname}`];
    if (handler) return await handler(req, res, url);
    if (url.pathname.startsWith('/out/')) {
      const pdf = await readFile(join(OUT, basename(url.pathname)));
      res.writeHead(200, { 'content-type': 'application/pdf', 'cache-control': 'no-store' });
      return res.end(pdf);
    }
    await serveStatic(res, url.pathname);
  } catch (e) {
    if (res.headersSent) return res.end();
    json(res, e.code === 'ENOENT' ? 404 : 500, { error: e.message });
  }
});

// `aether [folder]`: a folder argument opens that project, like AETHER_PROJECT does.
const ARG_PROJECT = process.argv[2] && resolve(process.argv[2].replace(/^~/, homedir()));
const URL_ = `http://localhost:${PORT}`;

// Only from a terminal: the desktop app and the test suite start this with no TTY,
// and neither wants a browser tab appearing.
const openBrowser = () => {
  if (process.stdout.isTTY) openExternal(URL_);
};

// Already running (another terminal, or the desktop app): hand over the folder, if
// any, and show that one rather than failing on the port.
if (import.meta.main) server.on('error', async (e) => {
  if (e.code !== 'EADDRINUSE') throw e;
  if (ARG_PROJECT) {
    await fetch(`${URL_}/api/project`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: ARG_PROJECT }) }).catch(() => {});
  }
  console.log(`\n  Aether is already running  →  ${URL_}\n`);
  openBrowser();
});

if (import.meta.main) server.listen(PORT, '127.0.0.1', async () => {
  // AETHER_PROJECT pins the project, which is how the tests get a throwaway one.
  const pinned = ARG_PROJECT || process.env.AETHER_PROJECT;
  if (pinned) await openProject(pinned).catch(e => console.error(`  could not open ${pinned}: ${e.message}`));
  else {
    const { recents = [] } = await readJson(RECENTS, {});
    if (recents[0]) await openProject(recents[0]).catch(() => {});
  }
  await mkdir(WORK, { recursive: true });
  await watchProject();
  const main = join(WORK, 'main.tex');
  await stat(main).catch(() => writeFile(main, SAMPLE));
  console.log(`\n  Aether  →  ${URL_}\n  project: ${WORK}\n`);
  openBrowser();
});

const SAMPLE = `\\documentclass[11pt]{article}
\\usepackage[margin=1in]{geometry}
\\usepackage{amsmath,amssymb,graphicx}

\\title{Untitled}
\\author{}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{Introduction}
Start writing. \\texttt{Cmd+S} compiles, \\texttt{Cmd+K} asks Claude.

\\end{document}
`;
