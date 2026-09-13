#!/usr/bin/env node
// Local LaTeX editor. Zero dependencies: node:http + latexmk + the `claude` CLI.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, writeFile, readdir, mkdir, stat } from 'node:fs/promises';
import { extname, join, resolve, basename, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));
const PORT = Number(process.env.PORT) || 4711;
const RECENTS = join(homedir(), '.aether.json');   // recent projects, global
const PROJECT_CFG = '.aether.json';                // root document, per project

// The open project. Changed by POST /api/project.
let WORK = join(ROOT, 'workspace');
let OUT = join(WORK, '.build');

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.json': 'application/json' };

// Trust boundary: never let a client name escape the open project.
const safe = (name) => {
  const clean = basename(String(name || ''));
  if (!clean || clean.startsWith('.')) throw new Error('bad filename');
  return join(WORK, clean);
};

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
const texFiles = async () => (await readdir(WORK)).filter(n => n.endsWith('.tex'));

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

const setRoot = async (name) =>
  writeFile(join(WORK, PROJECT_CFG), JSON.stringify({ root: basename(name) }, null, 2));

async function openProject(path) {
  const dir = resolve(path.replace(/^~/, homedir()));
  if (!(await stat(dir)).isDirectory()) throw new Error('not a directory');
  WORK = dir; OUT = join(WORK, '.build');
  chat.session = null;                     // a new project is a new conversation
  const { recents = [] } = await readJson(RECENTS, {});
  const next = [dir, ...recents.filter(p => p !== dir)].slice(0, 12);
  await writeFile(RECENTS, JSON.stringify({ recents: next }, null, 2));
  return dir;
}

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
const chat = { session: null };

const RULES = {
  edit: 'You are editing LaTeX. Reply with ONLY the replacement LaTeX for the selected text. No markdown fences, no commentary.',
  chat: 'You are a LaTeX writing assistant. Be brief. Use fenced ```latex blocks for any code.',
};

const buildPrompt = ({ mode, prompt, context = '', selection = '' }) => [
  RULES[mode] || RULES.chat,
  context && `--- DOCUMENT ---\n${context}`,
  selection && `--- SELECTED ---\n${selection}`,
  `--- REQUEST ---\n${prompt}`,
].filter(Boolean).join('\n\n');

/* ── routes ───────────────────────────────────────────────────── */
const routes = {
  'GET /api/state': async (req, res) => {
    const files = (await readdir(WORK)).filter(n => !n.startsWith('.')).sort();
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
    const names = (await readdir(WORK)).filter(n => !n.startsWith('.'));
    json(res, 200, { files: names.sort() });
  },

  'GET /api/file': async (req, res, url) => {
    const text = await readFile(safe(url.searchParams.get('name')), 'utf8');
    json(res, 200, { text });
  },

  'PUT /api/file': async (req, res) => {
    const { name, text } = await body(req);
    await writeFile(safe(name), text ?? '');
    json(res, 200, { ok: true });
  },

  'POST /api/file': async (req, res) => {
    const { name } = await body(req);
    const p = safe(name);
    await stat(p).catch(() => writeFile(p, ''));
    json(res, 200, { ok: true });
  },

  'POST /api/upload': async (req, res, url) => {
    const name = basename(url.searchParams.get('name') || '');
    if (!/\.(png|jpe?g|pdf|gif|svg)$/i.test(name)) throw new Error('unsupported image type');
    await writeFile(safe(name), await rawBody(req));
    json(res, 200, { name });
  },

  // Always compiles the root document, whichever file the editor has open.
  'POST /api/compile': async (req, res) => {
    const { engine = 'pdflatex' } = await body(req);
    const target = await resolveRoot();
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
    json(res, 200, { ok: r.code === 0 && built, root: target, pdf: built ? pdf : null, ...parseLog(log) });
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
    if (opts.reset) chat.session = null;

    const args = ['-p', ...CLAUDE_BASE, '--output-format', 'stream-json',
      '--include-partial-messages', '--verbose'];
    if (chat.session) args.push('--resume', chat.session);
    args.push('--', buildPrompt(opts));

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
        if (msg.session_id) chat.session = msg.session_id;
        const delta = msg.type === 'stream_event' && msg.event?.type === 'content_block_delta'
          && msg.event.delta?.type === 'text_delta' && msg.event.delta.text;
        if (delta) { text += delta; send('delta', delta); }
      }
    });
    p.on('error', (e) => { clearTimeout(timer); send('error', e.message); res.end(); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !text) send('error', (stderr || 'claude CLI failed').slice(0, 2000));
      else send('done', { text, session: chat.session });
      res.end();
    });
  },
};

const serveStatic = async (res, urlPath) => {
  const rel = urlPath === '/' ? '/index.html' : urlPath;
  const file = join(ROOT, 'public', rel);
  if (!file.startsWith(join(ROOT, 'public'))) { res.writeHead(403).end(); return; }
  const data = await readFile(file);
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
  res.end(data);
};

// `node server.js --selftest` — the one check that fails if log parsing breaks.
if (process.argv[2] === '--selftest') {
  const { strict: assert } = await import('node:assert');
  const a = parseLog('./broken.tex:3: Undefined control sequence.\nLaTeX Warning: Reference `x\' undefined.');
  assert.deepEqual(a.errors, [{ msg: 'Undefined control sequence.', line: 3, file: 'broken.tex' }]);
  assert.equal(a.warnings.length, 1);
  const b = parseLog('! Missing $ inserted.\n<inserted text>\nl.42 x_1');
  assert.deepEqual(b.errors, [{ msg: 'Missing $ inserted.', line: 42, file: null }]);
  assert.deepEqual(parseLog('This is pdfTeX\nOutput written on main.pdf'), { errors: [], warnings: [] });
  assert.deepEqual(parseLog('./main.tex:9: ==> Fatal error occurred').errors, []);
  console.log('selftest ok');
  process.exit(0);
}

createServer(async (req, res) => {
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
}).listen(PORT, '127.0.0.1', async () => {
  const { recents = [] } = await readJson(RECENTS, {});
  if (recents[0]) await openProject(recents[0]).catch(() => {});
  await mkdir(WORK, { recursive: true });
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
