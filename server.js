#!/usr/bin/env node
// Local LaTeX editor. Zero dependencies: node:http + latexmk + the `claude` CLI.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, writeFile, readdir, mkdir, stat } from 'node:fs/promises';
import { extname, join, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));
const WORK = join(ROOT, 'workspace');
const OUT = join(WORK, '.build');
const PORT = Number(process.env.PORT) || 4711;

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.json': 'application/json' };

// Trust boundary: never let a client name escape the workspace.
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

// Run a command, collect output. Never throws on non-zero exit.
const run = (cmd, args, opts = {}) => new Promise((ok) => {
  const p = spawn(cmd, args, { cwd: opts.cwd || WORK, env: process.env });
  let out = '', err = '';
  const timer = setTimeout(() => p.kill('SIGKILL'), opts.timeout ?? 120_000);
  p.stdout.on('data', d => { out += d; });
  p.stderr.on('data', d => { err += d; });
  if (opts.stdin != null) { p.stdin.write(opts.stdin); p.stdin.end(); }
  p.on('error', e => { clearTimeout(timer); ok({ code: -1, out, err: err + e.message }); });
  p.on('close', code => { clearTimeout(timer); ok({ code, out, err }); });
});

// Pull the human-useful lines out of a LaTeX log.
// latexmk runs with -file-line-error, so real errors arrive as "file.tex:12: message".
const parseLog = (log) => {
  const errors = [], warnings = [], seen = new Set();
  const lines = log.split('\n');
  const push = (list, msg, line) => {
    const key = `${line}|${msg}`;
    if (msg && !seen.has(key)) { seen.add(key); list.push({ msg, line }); }
  };
  lines.forEach((l, i) => {
    const fileLine = l.match(/^(?:\.\/)?([^:\n]+\.(?:tex|sty|cls)):(\d+):\s*(.+)$/);
    if (fileLine) {
      const msg = fileLine[3].trim();
      // latexmk's own summary lines repeat the last file:line prefix; not real errors.
      if (!msg.startsWith('==>')) push(errors, msg, Number(fileLine[2]));
      return;
    }
    if (l.startsWith('! ')) {
      const at = lines.slice(i, i + 6).find(x => /^l\.(\d+)/.test(x));
      return push(errors, l.slice(2).trim(), at ? Number(at.match(/^l\.(\d+)/)[1]) : null);
    }
    const warn = l.match(/^(?:LaTeX|Package \w+|Class \w+) Warning:\s*(.+)$/);
    if (warn) push(warnings, warn[1].trim(), null);
  });
  return { errors, warnings };
};

// `node server.js --selftest` — the one check that fails if log parsing breaks.
if (process.argv[2] === '--selftest') {
  const { strict: assert } = await import('node:assert');
  const a = parseLog('./broken.tex:3: Undefined control sequence.\nLaTeX Warning: Reference `x\' undefined.');
  assert.deepEqual(a.errors, [{ msg: 'Undefined control sequence.', line: 3 }]);
  assert.equal(a.warnings.length, 1);
  const b = parseLog('! Missing $ inserted.\n<inserted text>\nl.42 x_1');
  assert.deepEqual(b.errors, [{ msg: 'Missing $ inserted.', line: 42 }]);
  assert.deepEqual(parseLog('This is pdfTeX, Version 3.14\nOutput written on main.pdf'), { errors: [], warnings: [] });
  console.log('selftest ok');
  process.exit(0);
}

const rawBody = (req, cap = 20e6) => new Promise((ok, no) => {
  const chunks = []; let n = 0;
  req.on('data', c => { n += c.length; if (n > cap) return no(new Error('file too large')); chunks.push(c); });
  req.on('end', () => ok(Buffer.concat(chunks)));
});

const routes = {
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

  'POST /api/compile': async (req, res) => {
    const { name = 'main.tex', engine = 'pdflatex' } = await body(req);
    const target = basename(name);
    await mkdir(OUT, { recursive: true });
    const flag = engine === 'xelatex' ? '-xelatex' : '-pdf';
    const r = await run('latexmk', [flag, '-synctex=1', '-interaction=nonstopmode',
      '-file-line-error', '-halt-on-error', `-outdir=${OUT}`, target]);
    const logPath = join(OUT, target.replace(/\.tex$/, '.log'));
    const log = await readFile(logPath, 'utf8').catch(() => r.out + r.err);
    const pdf = target.replace(/\.tex$/, '.pdf');
    const built = await stat(join(OUT, pdf)).then(() => true).catch(() => false);
    json(res, 200, { ok: r.code === 0 && built, pdf: built ? pdf : null, ...parseLog(log), raw: r.out + r.err });
  },

  // Pasted/dropped images land in the workspace next to the .tex files.
  'POST /api/upload': async (req, res, url) => {
    const name = basename(url.searchParams.get('name') || '');
    if (!/\.(png|jpe?g|pdf|gif|svg)$/i.test(name)) throw new Error('unsupported image type');
    const target = safe(name);
    await writeFile(target, await rawBody(req));
    json(res, 200, { name: basename(target) });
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

  // Ask the locally installed `claude` CLI. Uses the user's own subscription; no key here.
  'POST /api/ai': async (req, res) => {
    const { prompt, context = '', selection = '', mode = 'chat' } = await body(req);
    const rules = mode === 'edit'
      ? 'You are editing LaTeX. Reply with ONLY the replacement LaTeX for the selected text. No markdown fences, no commentary.'
      : 'You are a LaTeX writing assistant. Be brief. Use fenced ```latex blocks for any code.';
    const full = [rules,
      context && `--- DOCUMENT ---\n${context}`,
      selection && `--- SELECTED ---\n${selection}`,
      `--- REQUEST ---\n${prompt}`].filter(Boolean).join('\n\n');
    const r = await run('claude', ['-p', '--', full], { timeout: 180_000 });
    if (r.code !== 0) return json(res, 502, { error: (r.err || r.out || 'claude CLI failed').slice(0, 2000) });
    json(res, 200, { text: r.out.trim() });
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
    json(res, e.code === 'ENOENT' ? 404 : 500, { error: e.message });
  }
}).listen(PORT, '127.0.0.1', async () => {
  await mkdir(WORK, { recursive: true });
  const main = join(WORK, 'main.tex');
  await stat(main).catch(() => writeFile(main, SAMPLE));
  console.log(`\n  Aether  →  http://localhost:${PORT}\n  workspace: ${WORK}\n`);
});

const SAMPLE = `\\documentclass[11pt]{article}
\\usepackage[margin=1in]{geometry}
\\usepackage{amsmath,amssymb}

\\title{Untitled}
\\author{}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{Introduction}
Start writing. Press \\texttt{Cmd+S} to compile, \\texttt{Cmd+K} to ask Claude.

\\begin{equation}
  e^{i\\pi} + 1 = 0
\\end{equation}

\\end{document}
`;
