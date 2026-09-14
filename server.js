#!/usr/bin/env node
// Local LaTeX editor. Zero dependencies: node:http + latexmk + the `claude` CLI.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, writeFile, readdir, mkdir, stat } from 'node:fs/promises';
import { extname, join, resolve, basename, dirname, relative, sep } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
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
  chat.docHash = null;
  chat.files = new Map();
  edit.session = null;
  selfWrites.clear();
  await ensureHistory().catch(() => {});
  await watchProject();
  chat.session = (await loadChat()).session;   // the conversation comes back with the project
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
const chat = { session: null, docHash: null, files: new Map() };
// A ⌘K edit gets its own session so refining an edit never pollutes the conversation.
const edit = { session: null };

const chatPath = () => join(WORK, CHAT_FILE);
const loadChat = () => readJson(chatPath(), { session: null, turns: [] });

async function appendTurns(turns, session) {
  const store = await loadChat();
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
};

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

/* ── routes ───────────────────────────────────────────────────── */
const routes = {
  'GET /api/state': async (req, res) => {
    const files = await listFiles();
    const { recents = [] } = await readJson(RECENTS, {});
    json(res, 200, { project: WORK, name: basename(WORK), root: await resolveRoot(), files, recents });
  },

  'POST /api/project': async (req, res) => {
    const { path } = await body(req);
    const dir = await openProject(path);
    json(res, 200, { project: dir, name: basename(dir), root: await resolveRoot() });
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
    const text = await readFile(safe(url.searchParams.get('name')), 'utf8');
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
    if (!/\.(png|jpe?g|pdf|gif|svg)$/i.test(name)) throw new Error('unsupported image type');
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
      const flag = engine === 'xelatex' ? '-xelatex' : '-pdf';
      return run('latexmk', [flag, '-synctex=1', '-interaction=nonstopmode',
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
      ? ['view', '-i', `${Number(line)}:1:${basename(tex)}`, '-o', pdfPath]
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
    json(res, 200, { file: src ? basename(src) : basename(tex), line: Number(ln) });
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
      chat.session = null; chat.docHash = null; chat.files.clear();
      await writeFile(chatPath(), JSON.stringify({ session: null, turns: [] }, null, 2)).catch(() => {});
    }
    // Read from disk rather than trusting one editor buffer: the client saves first.
    const ctx = await projectContext(opts.file).catch(() => null);
    let stats = null;
    if (ctx) { const b = bundleContext(ctx, chat); opts.project = b.text; stats = b; }
    if (opts.includeLog !== false) opts.log = lastCompile;
    const prompt = buildPrompt(opts, chat);

    await streamClaude(req, res, {
      prompt,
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
};

// One place that knows how to run the CLI and turn its stream-json into SSE.
async function streamClaude(req, res, { prompt, session, onSession, done, after }) {
  const args = ['-p', ...CLAUDE_BASE, '--output-format', 'stream-json',
    '--include-partial-messages', '--verbose'];
  if (session) args.push('--resume', session);
  args.push('--', prompt);
  console.log(`ai: ${prompt.length} chars${session ? ' (resumed)' : ' (new session)'}`);

  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache',
    connection: 'keep-alive', 'x-accel-buffering': 'no' });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const p = spawn('claude', args, { cwd: WORK, env: process.env });
  const timer = setTimeout(() => p.kill('SIGKILL'), 300_000);
  req.on('close', () => { clearTimeout(timer); p.kill('SIGKILL'); });

  let buf = '', text = '', stderr = '';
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
    }
  });
  p.on('error', (e) => { clearTimeout(timer); send('error', e.message); res.end(); });
  p.on('close', async (code) => {
    clearTimeout(timer);
    if (code !== 0 && !text) send('error', (stderr || 'claude CLI failed').slice(0, 2000));
    else {
      if (after) await after(text).catch(() => {});
      send('done', { text, ...done() });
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

export { parseLog, safe, relName, isWord, stems, buildPrompt, version, setWork };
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

if (import.meta.main) server.listen(PORT, '127.0.0.1', async () => {
  // AETHER_PROJECT pins the project, which is how the tests get a throwaway one.
  if (process.env.AETHER_PROJECT) await openProject(process.env.AETHER_PROJECT).catch(() => {});
  else {
    const { recents = [] } = await readJson(RECENTS, {});
    if (recents[0]) await openProject(recents[0]).catch(() => {});
  }
  await mkdir(WORK, { recursive: true });
  await watchProject();
  const main = join(WORK, 'main.tex');
  await stat(main).catch(() => writeFile(main, SAMPLE));
  console.log(`\n  Aether  →  http://localhost:${PORT}\n  project: ${WORK}\n`);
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
