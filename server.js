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
const RECENTS = join(homedir(), '.texeria.json');   // recent projects, global
const PROJECT_CFG = '.texeria.json';                // root document, per project
const CHAT_FILE = '.texeria-chat.json';             // conversation, per project

// The open project. Changed by POST /api/project.
let WORK = join(ROOT, 'workspace');
let OUT = join(WORK, '.build');

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp' };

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
    // An unhandled 'error' on a watcher would take the whole server down with it.
    fsWatcher.on('error', (e) => console.error(`watch: ${e.message}`));
  } catch { /* watching is a convenience; a platform without it still works */ }
}

// Run a command, collect output. Never throws on non-zero exit.
const run = (cmd, args, opts = {}) => new Promise((ok) => {
  const p = spawn(cmd, args, {
    cwd: opts.cwd || WORK,
    env: opts.env ? { ...process.env, ...opts.env } : process.env,
    stdio: opts.input !== undefined ? ['pipe', 'pipe', 'pipe'] : undefined,
  });
  let out = '', err = '';
  const timer = setTimeout(() => p.kill('SIGKILL'), opts.timeout ?? 120_000);
  if (opts.input !== undefined) { p.stdin.write(opts.input); p.stdin.end(); }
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
  const push = (list, msg, line, file, extra) => {
    const key = `${file}|${line}|${msg}`;
    if (msg && !seen.has(key)) { seen.add(key); list.push({ msg, line, file, ...extra }); }
  };
  // TeX writes "(./file.tex" when it starts reading a file and ")" when it is done, so
  // a stack of every parenthesis says which file a warning belongs to.
  // ponytail: the log wraps at 79 columns, so a long path split across two lines is
  // missed and its warnings land on the enclosing file. Raise max_print_line if it bites.
  const stack = [];
  const current = () => {
    const f = stack.findLast(Boolean);
    return f && !f.startsWith('/') ? f : null;       // a package's own file is not ours
  };
  let dump = false;                 // inside the text TeX prints under a box warning
  lines.forEach((l, i) => {
    if (dump) { dump = l.trim() !== ''; return; }
    const fileLine = l.match(/^(?:\.\/)?([^:\n]+\.(?:tex|sty|cls)):(\d+):\s*(.+)$/);
    if (fileLine) {
      const msg = fileLine[3].trim();
      // latexmk's own summary lines repeat the last file:line prefix; not real errors.
      if (!msg.startsWith('==>')) push(errors, msg, Number(fileLine[2]), fileLine[1]);
      return;
    }
    if (l.startsWith('! ')) {
      const at = lines.slice(i, i + 6).find(x => /^l\.(\d+)/.test(x));
      return push(errors, l.slice(2).trim(), at ? Number(at.match(/^l\.(\d+)/)[1]) : null, current());
    }
    const box = l.match(/^((?:Over|Under)full \\[hv]box \([^)]*\))(?:.*? at lines? (\d+))?/);
    if (box) {
      dump = true;                  // the offending text follows, parentheses and all
      return push(warnings, box[1], box[2] ? Number(box[2]) : null, current(), { box: true });
    }
    const warn = l.match(/^(?:LaTeX(?: Font)?|Package [\w-]+|Class [\w-]+) Warning:\s*(.+)$/);
    if (warn) {
      // A long warning runs on to the next lines; "(pkg)   " prefixes the continuation.
      let msg = warn[1].trim();
      for (let j = i + 1; j < i + 4 && !msg.endsWith('.') && lines[j]?.trim(); j++) {
        msg += ' ' + lines[j].replace(/^\([\w-]+\)\s*/, '').trim();
      }
      const at = msg.match(/on input line (\d+)/);
      return push(warnings, msg, at ? Number(at[1]) : null, current());
    }
    for (const m of l.matchAll(/\((\.{0,2}\/[^\s()]+)?|\)/g)) {
      if (m[0] === ')') stack.pop(); else stack.push(m[1] ? m[1].replace(/^\.\//, '') : '');
    }
  });
  return { errors, warnings };
};

// chktex prints one "line:col:number:message" per finding (the -f format below).
const parseChktex = (out) => out.split('\n').map(l => l.match(/^(\d+):(\d+):(\d+):(.+)$/))
  .filter(Boolean).map(m => ({ line: Number(m[1]), col: Number(m[2]), n: Number(m[3]), msg: m[4].trim() }));
// Muted by default: house-style opinions that fire on almost every line of real prose
// (command followed by a space, inter-word spacing, dash lengths, $...$ over \(...\),
// spaces around parentheses, vertical rules). A project's own .chktexrc still applies.
const CHKTEX_QUIET = [1, 3, 8, 12, 13, 36, 44, 46];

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
  textCache.clear();
  await ensureHistory().catch(() => {});
  await watchProject();
  const stored = await loadChat();             // the conversation comes back with the project
  chat.session = stored.session; chat.fork = !!stored.fork; chat.provider = stored.provider || 'claude';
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
// Common academic/scientific terms & frequent English words for better suggestion ranking.
const COMMON_WORDS = new Set(('the be to of and a in that have i it for not on with he as you do at this but his by from they we say her she or an will my one all would there their what so up out if about who get which go me when make can like time no just him know take people into year your good some could them see other than then now look only come its over think also back after use two how our work first well way even new want because any these give day most us '
  + 'paper theorem lemma proof corollary proposition definition remark figure table section chapter equation algorithm model method result results data analysis experiment experiments evaluation performance baseline metric metrics distribution probability variance gradient optimization convergence approximation complexity bound bounds matrix vector tensor function functions space graph network layer layers training dataset benchmark accuracy precision recall latex bibtex arxiv preprint doi et al').split(' '));
let dictCache;
async function loadDict() {
  if (dictCache !== undefined) return dictCache;
  dictCache = null;
  for (const path of DICTS) {
    const text = await readFile(path, 'utf8').catch(() => null);
    if (!text) continue;
    dictCache = new Set(text.split('\n').map(w => w.trim().toLowerCase()).filter(Boolean));
    for (const w of COMMON_WORDS) dictCache.add(w);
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
    || (COMMON_WORDS.has(b) ? 1 : 0) - (COMMON_WORDS.has(a) ? 1 : 0)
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
  const labels = [], refs = [], cites = [], bib = [], sections = [], macros = [];
  let nociteAll = false;
  for (const { name, text } of files) {
    if (name.endsWith('.bib')) {
      for (const m of text.matchAll(/@(\w+)\s*\{\s*([^,\s}]+)\s*,([\s\S]*?)(?=\n\s*@|$)/g)) {
        if (/^(comment|string|preamble)$/i.test(m[1])) continue;
        bib.push({ key: m[2], type: m[1].toLowerCase(), file: name,
          line: text.slice(0, m.index).split('\n').length,
          author: bibField(m[3], 'author'), year: bibField(m[3], 'year'), title: bibField(m[3], 'title'),
          doi: bibField(m[3], 'doi'), venue: bibField(m[3], 'journal') || bibField(m[3], 'booktitle'),
          eprint: bibField(m[3], 'eprint') });
      }
      continue;
    }
    if (!/\.(tex|sty|cls)$/.test(name)) continue;
    macros.push(...findMacros(text).map(m => ({ ...m, file: name })));
    if (!name.endsWith('.tex')) continue;
    const lines = text.split('\n');
    lines.forEach((raw, i) => {
      const l = uncomment(raw), line = i + 1;
      const head = l.match(HEAD_RE);
      if (head) sections.push({ level: head[1], title: head[2], file: name, line });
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
  return { labels, refs, cites, bib, nociteAll, sections, macros };
}

const HEAD_RE = /^\s*\\(part|chapter|section|subsection|subsubsection)\*?(?:\[[^\]]*\])?\{(.+?)\}/;

// The author's own commands: \newcommand and friends, \DeclareMathOperator, \def.
// The body is kept so the math preview can expand them the way TeX would.
function findMacros(text) {
  const out = [], src = text.replace(/(^|[^\\])%.*$/gm, '$1');     // newlines kept, so lines hold
  const DEF = /\\(?:(?:re|provide)?newcommand|DeclareRobustCommand|DeclareMathOperator|def)(\*?)\s*\{?\\([a-zA-Z@]+)\}?\s*(?:\[\d\])?(?:\[[^\]]*\])?\s*\{/g;
  for (const m of src.matchAll(DEF)) {
    let i = m.index + m[0].length, depth = 1;
    const start = i;
    for (; i < src.length && depth; i++) {
      if (src[i] === '\\') i++;
      else if (src[i] === '{') depth++;
      else if (src[i] === '}') depth--;
    }
    if (depth) continue;                                        // unbalanced: not a definition
    const body = src.slice(start, i - 1);
    out.push({ name: m[2], line: src.slice(0, m.index).split('\n').length,
      body: m[0].includes('DeclareMathOperator') ? `\\operatorname${m[1]}{${body}}` : body });
  }
  return out;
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

// Every match of a pattern in every file, with the line it is on. The pattern runs once
// over each whole file rather than line by line; line numbers are counted forward as
// the matches advance, so a file is walked exactly once.
// ponytail: the pattern is the author's own and runs unguarded; a pathological regex
// stalls this process until it finishes. Move the scan to a worker if that ever bites.
const SEARCH_CAP = 2000;
function searchFiles(files, re, cap = SEARCH_CAP) {
  const hits = [];
  if (!re || !re.source || re.source === '(?:)') return hits;
  for (const { name, text } of files) {
    re.lastIndex = 0;
    let line = 1, bol = 0;                        // the current line and where it starts
    for (let m; hits.length < cap && (m = re.exec(text));) {
      if (!m[0]) { re.lastIndex++; continue; }    // an empty match would never advance
      for (let nl; (nl = text.indexOf('\n', bol)) !== -1 && nl < m.index;) { line++; bol = nl + 1; }
      const eol = text.indexOf('\n', m.index), end = eol < 0 ? text.length : eol;
      const from = Math.max(bol, m.index - 40);   // enough of the line to read the match in context
      hits.push({ file: name, line, col: m.index - bol, len: m[0].length,
        text: text.slice(from, Math.min(end, from + 200)), at: m.index - from });
    }
    if (hits.length >= cap) break;
  }
  return hits;
}

// Whole-project reads happen on every search keystroke and every save, so a file is
// only read again when its size or modification time says it changed.
const textCache = new Map();
async function readText(full) {
  const st = await stat(full).catch(() => null);
  if (!st) return '';
  const c = textCache.get(full);
  if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return c.text;
  const text = await readFile(full, 'utf8').catch(() => '');
  textCache.set(full, { mtimeMs: st.mtimeMs, size: st.size, text });
  return text;
}

const readProject = async (filter = (n) => TEXT_EXT.test(n)) => {
  const names = (await listFiles()).filter(filter);
  const texts = await Promise.all(names.map(n => readText(join(WORK, n))));
  return names.map((name, i) => ({ name, text: texts[i] }));
};

/* ── comments ─────────────────────────────────────────────────── */
// A sidecar file, never the source: comments must not change what compiles.
// Anchored by the quoted text plus a line hint, so they survive edits around them.
const COMMENTS_FILE = '.texeria-comments.json';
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
const HIST = () => join(WORK, '.texeria-history');
const git = (args) => run('git', ['--git-dir', HIST(), '--work-tree', WORK, ...args]);

async function ensureHistory() {
  const dir = HIST();
  if (await stat(join(dir, 'HEAD')).then(() => true).catch(() => false)) return;
  await run('git', ['--git-dir', dir, '--work-tree', WORK, 'init', '-q', '-b', 'history']);
  await writeFile(join(dir, 'info', 'exclude'),
    '.build/\n.texeria-history/\n*.pdf\n*.aux\n*.log\n*.synctex.gz\n*.fls\n*.fdb_latexmk\n*.bbl\n*.blg\n*.out\n');
  await git(['config', 'user.name', 'TeXeria']);
  await git(['config', 'user.email', 'texeria@localhost']);
  await git(['add', '-A']);
  await git(['commit', '-q', '-m', 'Opened in TeXeria']);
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

// Default zlib level 9 re-deflates every image on every compile: 10-26s on a
// figure-heavy paper against ~2s at level 1, for a PDF within ~15% of the size.
// ponytail: fixed level 1; add a "final" compile at level 9 if file size matters.
const ENGINES = {
  pdflatex: ['-pdf', '-usepretex=\\pdfcompresslevel=1 '],
  xelatex: ['-xelatex', '-e', "$xdvipdfmx='xdvipdfmx -z 1 -E -o %D %O %S'"],
  lualatex: ['-lualatex', '-usepretex=\\pdfvariable compresslevel=1 '],
};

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
const chat = { session: null, docHash: null, files: new Map(), fork: false, provider: 'claude' };
// A ⌘K edit gets its own session so refining an edit never pollutes the conversation.
const edit = { session: null, provider: 'claude' };

// The other CLI. Codex cannot be stripped of its shell the way Claude is stripped of
// tools, so it runs in its own sandbox instead: read-only with no network for a
// question, able to write inside the project (still no network) in agent mode. The
// user's Codex config is not loaded, so none of their MCP servers or hooks come along,
// and hosted web search is off: a search query is a way out for whatever it has read.
const CODEX_BASE = ['--json', '--skip-git-repo-check', '--ignore-user-config', '-c', 'web_search="disabled"'];
// Google Antigravity (`agy`): runs in its own sandbox with slash commands disabled.
// Non-agent turns deny commands, writes and web/URL tools; agent mode allows edits
// inside the workspace via `--mode accept-edits` while keeping shell and network off.
const AGY_DENY_ASK = JSON.stringify({
  permissions: { deny: ['command(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)'] },
});
const AGY_DENY_AGENT = JSON.stringify({
  permissions: { deny: ['command(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)'] },
});
const AGY_MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const PROVIDERS = ['claude', 'codex', 'antigravity'];
const validModel = (provider, model) => {
  if (!model || typeof model !== 'string') return null;
  if (provider === 'claude') return MODELS.includes(model) ? model : null;
  if (provider === 'antigravity') return AGY_MODEL.test(model) ? model : null;
  return null;
};
const validEffort = (provider, effort) =>
  provider === 'antigravity' && EFFORTS.includes(effort) ? effort : null;
// A session id means nothing to the other CLI, so changing provider starts afresh.
const useProvider = (s, provider) => {
  const p = PROVIDERS.includes(provider) ? provider : 'claude';
  if (s.provider !== p) {
    Object.assign(s, { session: null, docHash: null, fork: false, provider: p });
    s.files?.clear();                        // so the new one is sent the whole document
  }
  return p;
};

// Each CLI's argv, and how one line of its JSON stream maps onto ours.
const CLIS = {
  claude: {
    cmd: 'claude',
    args: ({ prompt, session, fork, model, agent }) => ['-p', ...(agent ? CLAUDE_AGENT : CLAUDE_BASE),
      '--output-format', 'stream-json', '--include-partial-messages', '--verbose',
      ...(model ? ['--model', model] : []), ...(session ? ['--resume', session] : []),
      ...(session && fork ? ['--fork-session'] : []), '--', prompt],
    read(msg, h) {
      if (msg.session_id) h.session(msg.session_id);
      const delta = msg.type === 'stream_event' && msg.event?.type === 'content_block_delta'
        && msg.event.delta?.type === 'text_delta' && msg.event.delta.text;
      if (delta) h.delta(delta);
      if (msg.type === 'system' && msg.subtype === 'init') { noteInit(msg); h.usage.model = msg.model; }
      // Agent mode: say which file is being touched, as Claude Code does.
      if (msg.type === 'assistant') {
        for (const b of msg.message?.content || []) {
          if (b.type === 'tool_use') h.tool(b.name, b.input?.file_path || b.input?.pattern || b.input?.path || '');
        }
      }
      if (msg.type === 'result') {
        if (msg.is_error) h.fail(String(msg.result || 'claude failed'));
        else if (msg.result) h.whole(String(msg.result));                     // command output
        h.usage.cost = msg.total_cost_usd; h.usage.turns = msg.num_turns;
      }
    },
  },
  codex: {
    cmd: 'codex',
    // `resume` takes no --sandbox flag, so the mode goes in as config for both.
    args: ({ prompt, session, agent }) => ['exec', ...(session ? ['resume', session] : []), ...CODEX_BASE,
      '-c', `sandbox_mode="${agent ? 'workspace-write' : 'read-only'}"`, '--', prompt],
    // Codex sends whole messages, not tokens; each one arrives as a single delta.
    read(msg, h) {
      const it = msg.item || {};
      if (msg.type === 'thread.started') h.session(msg.thread_id);
      if (msg.type === 'item.started' && it.type === 'command_execution') h.tool('Shell', it.command.replace(/^\S+ -lc /, ''));
      if (msg.type === 'item.completed' && it.type === 'file_change') for (const c of it.changes || []) h.tool('Edit', c.path || '');
      if (msg.type === 'item.completed' && it.type === 'agent_message') h.delta(it.text, '\n\n');
      if (msg.type === 'turn.failed' || msg.type === 'error') h.fail(String(msg.error?.message || msg.message || 'codex failed'));
      if (msg.type === 'turn.completed') h.usage.turns = 1;
    },
  },
  antigravity: {
    cmd: 'agy',
    // `--print=<prompt>` ensures prompts starting with `-` are never parsed as flags.
    args: ({ prompt, session, model, effort, agent }) => [`--print=${prompt}`, '--output-format', 'stream-json',
      '--sandbox', '--disable-slash-commands', ...(agent ? ['--mode', 'accept-edits'] : []),
      '--settings', agent ? AGY_DENY_AGENT : AGY_DENY_ASK,
      ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []),
      ...(session ? ['--resume', session] : [])],
    read(msg, h) {
      const cid = msg.conversation_id || msg.step_update?.conversation_id || msg.result?.conversation_id;
      if (cid) h.session(cid);
      if (msg.event === 'init' && msg.init?.model) h.usage.model = msg.init.model;
      if (msg.event === 'step_update') {
        const s = msg.step_update || {};
        if (s.step_type === 'agent_response' && s.text_delta) h.delta(s.text_delta);
        if (s.step_type === 'tool' && s.state === 'ACTIVE') {
          const p = s.tool_info?.parameters || {};
          const target = p.TargetFile || p.AbsolutePath || p.FilePath || p.DirectoryPath
            || p.SearchPath || p.Query || p.Pattern || p.CommandLine || '';
          h.tool(s.tool_name || s.tool_info?.name || 'Tool', target);
        }
      }
      if (msg.event === 'result') {
        const r = msg.result || {};
        if (r.status && r.status !== 'SUCCESS') h.fail(String(r.error || r.response || `agy ${r.status}`));
        else if (r.response) h.whole(String(r.response));
        if (r.num_turns) h.usage.turns = r.num_turns;
      }
      if (msg.event === 'error') h.fail(String(msg.error?.message || msg.error || msg.message || 'agy failed'));
    },
  },
};

const chatPath = () => join(WORK, CHAT_FILE);
const loadChat = () => readJson(chatPath(), { session: null, turns: [] });

async function appendTurns(turns, session) {
  const store = await loadChat();
  delete store.fork;                       // the first turn after an import has branched
  store.turns = [...store.turns, ...turns].slice(-200);
  store.session = session ?? store.session;
  store.provider = chat.provider;          // a session id only means something to the CLI that made it
  await writeFile(chatPath(), JSON.stringify(store, null, 2)).catch(() => {});
}

// Follow \input / \include from the root so the assistant sees the whole document,
// not just whichever file happens to be on screen, plus any @mentioned files.
async function projectContext(openFile, extraFiles = []) {
  const root = await resolveRoot();
  const seen = new Set();
  const out = [];

  const visit = async (name, depth = 0) => {
    if (depth > 5 || seen.has(name)) return;
    seen.add(name);
    let full;
    try { full = safe(name); } catch { return; }
    const text = await readFile(full, 'utf8').catch(() => null);
    if (text === null || text.includes('\0')) return;
    out.push({ name, text });
    if (name.endsWith('.tex')) {
      for (const m of text.matchAll(/\\(?:input|include)\s*\{([^}]+)\}/g)) {
        const child = m[1].trim();
        await visit(child.endsWith('.tex') ? child : `${child}.tex`, depth + 1);
      }
    }
  };

  await visit(root);
  if (openFile && !seen.has(openFile)) await visit(openFile);   // scratch files too
  if (Array.isArray(extraFiles)) {
    for (const f of extraFiles.slice(0, 12)) {
      if (typeof f === 'string' && f && !seen.has(f)) await visit(f, 5);
    }
  }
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

// What the person typed, without the wrapping Claude Code or TeXeria put around it.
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

// Parse `agy models` output (`<id>\t<Display Name>` when piped, or `<id>   <Display Name>` in a TTY).
function parseAgyModels(raw) {
  const models = [{ alias: '', id: 'default' }];
  for (const line of String(raw || '').split('\n')) {
    const clean = line.split('\r').pop().trim();
    const m = clean.match(/^([a-z0-9][a-z0-9._-]*)(?:\t|\s{2,})(.+)$/i);
    if (m) models.push({ alias: m[1], id: m[2].trim() });
  }
  return models;
}

let agyModelsCache = null;
function agyModels() {
  agyModelsCache ??= run('agy', ['models'], { timeout: 45_000 }).then((r) => {
    const models = r.code === 0 ? parseAgyModels(r.out) : [];
    if (models.length <= 1) agyModelsCache = null; // CLI missing or unauthenticated: retry later
    return models;
  });
  return agyModelsCache;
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

/* ── citation & bibliography intelligence ─────────────────────── */
const STOP_TITLE = new Set(['a', 'an', 'the', 'of', 'on', 'in', 'for', 'to', 'and', 'with', 'via', 'from', 'by', 'at', 'as', 'is', 'are', 'towards', 'toward', 'using']);

function parseBibIdentifier(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const arxivUrl = s.match(/arxiv\.org\/(?:abs|pdf)\/([0-9]{4}\.[0-9]{4,5}(?:v\d+)?|[a-z-]+\/\d{7})/i);
  if (arxivUrl) return { kind: 'arxiv', id: arxivUrl[1].replace(/\.pdf$/i, '') };
  const arxivPref = s.match(/^(?:arxiv:)?([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)$/i);
  if (arxivPref) return { kind: 'arxiv', id: arxivPref[1] };
  const doi = s.match(/(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?(10\.\d{4,9}\/[^\s"<>]+)/i);
  if (doi) return { kind: 'doi', id: doi[1].replace(/[.,;)\]]+$/, '') };
  return { kind: 'query', id: s };
}

function makeBibKey(author, year, title) {
  const firstAuthor = String(author || 'ref').split(/\s+and\s+/i)[0].trim();
  const surname = (firstAuthor.includes(',') ? firstAuthor.split(',')[0] : firstAuthor.split(/\s+/).pop() || 'ref')
    .normalize('NFKD').replace(/[^a-zA-Z]/g, '').toLowerCase() || 'ref';
  const yr = String(year || '').match(/\d{4}/)?.[0] || '';
  const words = String(title || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  const word = words.find(w => w.length > 2 && !STOP_TITLE.has(w)) || words[0] || '';
  return `${surname}${yr}${word}`;
}

function formatCrossrefBibtex(work, existingKeys = new Set()) {
  const authors = (work.author || []).map(a => [a.family, a.given].filter(Boolean).join(', ')).filter(Boolean);
  const authorStr = authors.join(' and ');
  const year = work.issued?.['date-parts']?.[0]?.[0] || work.created?.['date-parts']?.[0]?.[0] || '';
  const title = (Array.isArray(work.title) ? work.title[0] : work.title || '').replace(/\s+/g, ' ').trim();
  const container = (Array.isArray(work['container-title']) ? work['container-title'][0] : work['container-title'] || '').trim();
  const isProc = /proceedings|conference/i.test(work.type || '');
  const type = isProc ? 'inproceedings' : work.type === 'book' ? 'book' : 'article';
  let key = makeBibKey(authorStr, year, title);
  let suffix = 2;
  while (existingKeys.has(key)) key = `${makeBibKey(authorStr, year, title)}${String.fromCharCode(95 + suffix++)}`;
  const fields = [];
  if (authorStr) fields.push(`  author    = {${authorStr}}`);
  if (title) fields.push(`  title     = {{${title}}}`);
  if (container) fields.push(`  ${isProc ? 'booktitle' : 'journal'}   = {${container}}`);
  if (year) fields.push(`  year      = {${year}}`);
  if (work.volume) fields.push(`  volume    = {${work.volume}}`);
  if (work.issue) fields.push(`  number    = {${work.issue}}`);
  if (work.page) fields.push(`  pages     = {${work.page.replace(/-/g, '--')}}`);
  if (work.publisher && type === 'book') fields.push(`  publisher = {${work.publisher}}`);
  if (work.DOI) fields.push(`  doi       = {${work.DOI}}`);
  return { key, title, year: String(year), author: authorStr, doi: work.DOI || '',
    bibtex: `@${type}{${key},\n${fields.join(',\n')}\n}` };
}

function parseArxivAtom(xml, arxivId, existingKeys = new Set()) {
  const entry = xml.match(/<entry>([\s\S]*?)<\/entry>/)?.[1];
  if (!entry) return null;
  const grab = (tag) => (entry.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`))?.[1] || '').replace(/\s+/g, ' ').trim();
  const title = grab('title');
  if (!title || /^Error$/i.test(title)) return null;
  const authors = [...entry.matchAll(/<author>\s*<name>([^<]+)<\/name>/g)].map(m => m[1].trim());
  const authorStr = authors.join(' and ');
  const year = (grab('published').match(/^(\d{4})/) || ['', ''])[1];
  const primaryCat = entry.match(/<arxiv:primary_category[^>]*term="([^"]+)"/)?.[1] || '';
  const doi = grab('arxiv:doi');
  let key = makeBibKey(authorStr, year, title);
  let suffix = 2;
  while (existingKeys.has(key)) key = `${makeBibKey(authorStr, year, title)}${String.fromCharCode(95 + suffix++)}`;
  const cleanId = arxivId.replace(/v\d+$/i, '');
  const fields = [
    `  author        = {${authorStr}}`,
    `  title         = {{${title}}}`,
    `  journal       = {arXiv preprint arXiv:${cleanId}}`,
    `  year          = {${year}}`,
    `  eprint        = {${cleanId}}`,
    `  archivePrefix = {arXiv}`,
  ];
  if (primaryCat) fields.push(`  primaryClass  = {${primaryCat}}`);
  if (doi) fields.push(`  doi           = {${doi}}`);
  return { key, title, year, author: authorStr, doi, arxivId: cleanId,
    bibtex: `@article{${key},\n${fields.join(',\n')}\n}` };
}

const normTitle = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function titleSimilarity(a, b) {
  const wa = new Set(normTitle(a).split(' ').filter(w => w.length > 2));
  const wb = new Set(normTitle(b).split(' ').filter(w => w.length > 2));
  if (!wa.size || !wb.size) return 0;
  let inter = 0;
  for (const w of wa) if (wb.has(w)) inter++;
  return inter / Math.max(wa.size, wb.size);
}

async function fetchJsonWithTimeout(url, opts = {}, ms = 12_000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { ...opts, signal: ctrl.signal, headers: { 'user-agent': 'TeXeria/0.1 (local LaTeX studio)', ...(opts.headers || {}) } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

async function fetchTextWithTimeout(url, ms = 12_000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'user-agent': 'TeXeria/0.1 (local LaTeX studio)' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.text();
  } finally { clearTimeout(t); }
}

/* ── academic pre-flight linter & submission export ───────────── */
const COMMON_ACRONYMS = new Set(['PDF', 'URL', 'CPU', 'GPU', 'TPU', 'API', 'CLI', 'GUI', 'IDE', 'RAM', 'ROM', 'SSD', 'RGB', 'HTML', 'CSS', 'JSON', 'XML', 'YAML', 'SQL', 'HTTP', 'HTTPS', 'SSH', 'UTF', 'ASCII', 'IEEE', 'ACM', 'MIT', 'USA', 'DNA', 'RNA', 'MRI', 'DOI', 'ISBN', 'ISSN', 'TODO', 'FIXME', 'XXX', 'EOF', 'LLM', 'NLP', 'ML', 'AI', 'CV', 'OS', 'IO']);

function academicLint(files, idx) {
  const issues = [];
  const texs = files.filter(f => f.name.endsWith('.tex'));
  const refStyles = { fig: new Set(), eq: new Set(), sec: new Set(), tab: new Set() };
  const acronymCounts = new Map();
  const definedAcronyms = new Set();

  for (const { name, text } of texs) {
    const lines = text.split('\n');
    lines.forEach((raw, i) => {
      const line = i + 1;
      const clean = uncomment(raw);
      // 1. TODO / FIXME markers (both comments and \todo macros)
      const todoM = raw.match(/(?:\\(?:todo|TODO|fixme)\*?\{([^}]*)\}|%\s*\b(TODO|FIXME|XXX)\b[:\s-]*(.*))/);
      if (todoM) {
        const msg = todoM[1] || `${todoM[2]}${todoM[3] ? ': ' + todoM[3].trim() : ''}`;
        issues.push({ kind: 'todo', severity: 'warn', file: name, line, msg: `TODO: ${msg.slice(0, 90)}` });
      }
      // 2. Shell-escape / arXiv-sensitive packages
      if (/\\usepackage(?:\[[^\]]*\])?\{[^}]*\bminted\b/.test(clean)) {
        issues.push({ kind: 'arxiv', severity: 'warn', file: name, line, msg: 'Package minted requires shell-escape (arXiv needs finalizecache)' });
      }
      // 3. Notation consistency (Figure vs Fig., Equation vs Eq., Section vs Sec., Table vs Tab.)
      if (/\bFigure[~\s]\\[a-zA-Z]*ref\b/.test(clean)) refStyles.fig.add('Figure');
      if (/\bFig\.[~\s]\\[a-zA-Z]*ref\b/.test(clean)) refStyles.fig.add('Fig.');
      if (/\bEquation[~\s]\\[a-zA-Z]*ref\b/.test(clean)) refStyles.eq.add('Equation');
      if (/\bEq\.[~\s]\\[a-zA-Z]*ref\b/.test(clean)) refStyles.eq.add('Eq.');
      if (/\bSection[~\s]\\[a-zA-Z]*ref\b/.test(clean)) refStyles.sec.add('Section');
      if (/\bSec\.[~\s]\\[a-zA-Z]*ref\b/.test(clean)) refStyles.sec.add('Sec.');
      if (/\bTable[~\s]\\[a-zA-Z]*ref\b/.test(clean)) refStyles.tab.add('Table');
      if (/\bTab\.[~\s]\\[a-zA-Z]*ref\b/.test(clean)) refStyles.tab.add('Tab.');
      // 4. Acronym definitions & usages
      for (const m of clean.matchAll(/\(([A-Z]{3,6})\)|\\(?:newacronym|acro)\{([A-Z]{3,6})\}/g)) {
        definedAcronyms.add(m[1] || m[2]);
      }
      const prose = clean.replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?(?:\{[^}]*\})?/g, ' ').replace(/\$[^$]*\$/g, ' ');
      for (const m of prose.matchAll(/\b([A-Z]{3,6})\b/g)) {
        const ac = m[1];
        if (COMMON_ACRONYMS.has(ac) || /^[IVXLCDM]+$/.test(ac)) continue;
        const prev = acronymCounts.get(ac);
        if (!prev) acronymCounts.set(ac, { count: 1, file: name, line });
        else prev.count++;
      }
    });
  }

  for (const [label, set] of [['Figure', refStyles.fig], ['Equation', refStyles.eq], ['Section', refStyles.sec], ['Table', refStyles.tab]]) {
    if (set.size > 1) {
      issues.push({ kind: 'notation', severity: 'info', file: null, line: null,
        msg: `Inconsistent ${label.toLowerCase()} references: mixes ${[...set].join(' and ')}` });
    }
  }
  for (const [ac, info] of acronymCounts) {
    if (info.count >= 2 && !definedAcronyms.has(ac)) {
      issues.push({ kind: 'acronym', severity: 'info', file: info.file, line: info.line,
        msg: `Acronym "${ac}" used ${info.count}× without parenthetical definition` });
    }
  }
  if (idx) {
    const refKeys = new Set(idx.refs.map(r => r.key));
    for (const l of idx.labels) {
      if (/^(fig|tab):/i.test(l.key) && !refKeys.has(l.key)) {
        issues.push({ kind: 'unused_label', severity: 'info', file: l.file, line: l.line,
          msg: `Float label "${l.key}" is never referenced` });
      }
    }
  }
  return issues;
}

function stripTexComments(text) {
  const lines = String(text || '').split('\n');
  let verbatim = null;
  const out = [];
  for (const raw of lines) {
    if (verbatim) {
      out.push(raw);
      if (new RegExp(`\\\\end\\{${verbatim.replace('*', '\\*')}\\}`).test(raw)) verbatim = null;
      continue;
    }
    const beginM = raw.match(/\\begin\{([^}]+)\}/);
    if (beginM && VERBATIM_ENVS.has(beginM[1])) { verbatim = beginM[1]; out.push(raw); continue; }
    if (/^\s*%/.test(raw)) continue;
    out.push(raw.replace(/(^|[^\\])%.*$/, '$1').trimEnd());
  }
  return out.join('\n');
}

function pruneBibEntries(bibText, citedKeys) {
  const kept = [];
  for (const m of String(bibText || '').matchAll(/@(\w+)\s*\{([\s\S]*?)(?=\n\s*@|$)/g)) {
    const type = m[1].toLowerCase();
    if (type === 'string' || type === 'preamble') { kept.push(m[0].trim()); continue; }
    const key = m[2].match(/^\s*([^,\s}]+)\s*,/)?.[1];
    if (key && citedKeys.has(key)) kept.push(m[0].trim());
  }
  return kept.join('\n\n') + (kept.length ? '\n' : '');
}

/* ── LaTeX formatting & tables ────────────────────────────────── */
const VERBATIM_ENVS = new Set(['verbatim', 'verbatim*', 'lstlisting', 'minted', 'Verbatim', 'filecontents', 'filecontents*']);
const ALIGN_ENVS = new Set(['tabular', 'tabular*', 'tabularx', 'array', 'align', 'align*', 'aligned', 'bmatrix', 'pmatrix', 'vmatrix', 'matrix', 'cases']);

// Align `&` columns inside a list of table/align lines, preserving leading indent and trailing \\.
function alignLatexTable(lines) {
  const splitRow = (line) => {
    const cells = [];
    let cur = '', depth = 0;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '\\' && i + 1 < line.length) { cur += c + line[++i]; continue; }
      if (c === '{') depth++;
      else if (c === '}' && depth > 0) depth--;
      else if (c === '%' && depth === 0) { cur += line.slice(i); break; }
      else if (c === '&' && depth === 0) { cells.push(cur.trim()); cur = ''; continue; }
      cur += c;
    }
    cells.push(cur.trim());
    return cells;
  };
  const parsed = lines.map(l => {
    const indent = l.match(/^\s*/)[0];
    const trimmed = l.trim();
    if (!trimmed || trimmed.startsWith('%') || !/(^|[^\\])&/.test(trimmed)) return { raw: l, align: false };
    const cells = splitRow(trimmed);
    return { indent, cells, align: cells.length > 1 };
  });
  const widths = [];
  for (const r of parsed) {
    if (!r.align) continue;
    r.cells.forEach((c, idx) => {
      if (idx < r.cells.length - 1) widths[idx] = Math.max(widths[idx] || 0, c.length);
    });
  }
  return parsed.map(r => {
    if (!r.align) return r.raw;
    const joined = r.cells.map((c, idx) => (idx < r.cells.length - 1 ? c.padEnd(widths[idx]) : c)).join(' & ');
    return r.indent + joined;
  });
}

// Zero-dependency LaTeX formatter: environment & display-math indentation, & column alignment,
// section/document breathing room, and whitespace cleanup.
const SECTION_CMD = /^\\(?:part|chapter|section|subsection|subsubsection)\*?(?:\[|\{)/;
function formatTex(source, { indent = 2 } = {}) {
  const unit = ' '.repeat(indent);
  const rawLines = String(source || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let depth = 0;
  let verbatim = null;
  let alignBuf = null;
  let alignEnv = null;

  const flushAlign = () => {
    if (!alignBuf) return;
    out.push(...alignLatexTable(alignBuf));
    alignBuf = null;
    alignEnv = null;
  };

  const prevNonBlank = () => {
    const arr = alignBuf || out;
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i].trim() !== '') return { text: arr[i].trim(), hasBlankAfter: i < arr.length - 1 };
    }
    return null;
  };

  for (const raw of rawLines) {
    if (verbatim) {
      out.push(raw);
      if (new RegExp(`\\\\end\\{${verbatim.replace('*', '\\*')}\\}`).test(raw)) verbatim = null;
      continue;
    }
    const line = raw.trimEnd();
    const trimmed = line.trim();
    if (!trimmed) {
      if (alignBuf) alignBuf.push('');
      else if (out.length > 0) out.push('');
      continue;
    }
    const clean = uncomment(trimmed);
    const endM = clean.match(/^\\end\{([^}]+)\}/);
    const beginM = clean.match(/\\begin\{([^}]+)\}/);
    const endsSameLine = beginM && clean.includes(`\\end{${beginM[1]}}`);
    const mathOpen = /^\\\[/.test(clean) && !clean.includes('\\]');
    const mathClose = /^\\\]/.test(clean);

    if (endM) {
      if (alignEnv && endM[1] === alignEnv) flushAlign();
      if (endM[1] !== 'document') depth = Math.max(0, depth - 1);
    } else if (mathClose) {
      depth = Math.max(0, depth - 1);
    }

    // Add structural breathing room before \begin{document}, \end{document}, and section headings.
    if (!alignBuf) {
      const prev = prevNonBlank();
      if (prev && !prev.hasBlankAfter) {
        const isDocBoundary = (beginM && beginM[1] === 'document') || (endM && endM[1] === 'document');
        const isSection = SECTION_CMD.test(clean);
        if (isDocBoundary && !prev.text.startsWith('%')) {
          out.push('');
        } else if (
          isSection &&
          !prev.text.startsWith('%') &&
          !/^\\begin\{/.test(prev.text) &&
          !SECTION_CMD.test(prev.text)
        ) {
          out.push('');
        }
      }
    }

    const formatted = unit.repeat(depth) + trimmed;
    if (alignBuf) alignBuf.push(formatted);
    else out.push(formatted);

    if (beginM && !endsSameLine) {
      const env = beginM[1];
      if (VERBATIM_ENVS.has(env)) verbatim = env;
      else {
        if (env !== 'document') depth++;
        if (ALIGN_ENVS.has(env) && !alignBuf) { alignBuf = []; alignEnv = env; }
      }
    } else if (mathOpen) {
      depth++;
    }
  }
  flushAlign();
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

// Convert pasted CSV or TSV text into a clean booktabs tabular environment.
function csvToBooktabs(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').trim().split('\n').filter(l => l.trim());
  if (lines.length < 2) return null;
  const delim = lines[0].includes('\t') ? '\t' : ',';
  const parseLine = (line) => {
    if (delim === '\t') return line.split('\t').map(s => s.trim());
    const cells = [];
    let cur = '', inQ = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') {
        if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
        else inQ = !inQ;
      } else if (c === ',' && !inQ) { cells.push(cur.trim()); cur = ''; }
      else cur += c;
    }
    cells.push(cur.trim());
    return cells;
  };
  const rows = lines.map(parseLine);
  const cols = Math.max(...rows.map(r => r.length));
  if (cols < 2) return null;
  const esc = (s) => s.replace(/([%&#_$])/g, '\\$1');
  const isNumericCol = (j) => rows.slice(1).every(r => !r[j] || /^[-+]?\d[\d,.%]*$/.test(r[j]));
  const spec = Array.from({ length: cols }, (_, j) => (isNumericCol(j) ? 'r' : 'l')).join('');
  const bodyLines = rows.map((r, idx) => {
    const padded = Array.from({ length: cols }, (_, j) => esc(r[j] || ''));
    return `    ${padded.join(' & ')} \\\\`;
  });
  const aligned = alignLatexTable(bodyLines);
  return [
    '\\begin{table}[htbp]',
    '  \\centering',
    '  \\caption{Caption}',
    '  \\label{tab:table}',
    `  \\begin{tabular}{${spec}}`,
    '    \\toprule',
    aligned[0],
    '    \\midrule',
    ...aligned.slice(1),
    '    \\bottomrule',
    '  \\end{tabular}',
    '\\end{table}',
  ].join('\n');
}

/* ── image dimensions (zero-dependency header parsers) ────────── */
function imageDimensions(buf, ext) {
  const e = ext.toLowerCase();
  if (e === '.png' && buf.length >= 24 && buf.toString('ascii', 1, 4) === 'PNG') {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (e === '.gif' && buf.length >= 10 && buf.toString('ascii', 0, 3) === 'GIF') {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  if ((e === '.jpg' || e === '.jpeg') && buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) break;
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  if (e === '.webp' && buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8 ' && buf.length >= 30) {
      return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
    if (chunk === 'VP8X' && buf.length >= 30) {
      return { width: 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)), height: 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16)) };
    }
  }
  if (e === '.svg') {
    const head = buf.slice(0, 2048).toString('utf8');
    const vb = head.match(/viewBox\s*=\s*["'][\d.\-]+\s+[\d.\-]+\s+([\d.]+)\s+([\d.]+)["']/i);
    if (vb) return { width: Math.round(Number(vb[1])), height: Math.round(Number(vb[2])) };
    const wm = head.match(/\bwidth\s*=\s*["']([\d.]+)/i), hm = head.match(/\bheight\s*=\s*["']([\d.]+)/i);
    if (wm && hm) return { width: Math.round(Number(wm[1])), height: Math.round(Number(hm[1])) };
  }
  return null;
}

/* ── project templates ────────────────────────────────────────── */
const USER_TEMPLATES_DIR = join(homedir(), '.texeria-templates');
const BUILTIN_TEMPLATES = {
  article: {
    name: 'Article',
    desc: 'Clean single-column academic paper',
    files: { 'main.tex': () => SAMPLE },
  },
  preprint: {
    name: 'arXiv Preprint',
    desc: 'Structured preprint with abstract, booktabs, hyperref and refs.bib',
    files: {
      'main.tex': () => `\\documentclass[11pt]{article}
\\usepackage[margin=1in]{geometry}
\\usepackage{amsmath,amssymb,amsthm}
\\usepackage{graphicx,booktabs}
\\usepackage[colorlinks=true,citecolor=blue,linkcolor=blue]{hyperref}

\\title{Title of Your Preprint}
\\author{Author Name \\\\ \\small Affiliation \\\\ \\small \\texttt{author@example.edu}}
\\date{\\today}

\\begin{document}
\\maketitle

\\begin{abstract}
Summarize the problem, method, and key empirical or theoretical findings in 150--200 words.
\\end{abstract}

\\section{Introduction}
State the motivation and contributions~\\cite{example2026}.

\\section{Method}
Describe the formulation.

\\section{Experiments}
Report results and ablations.

\\section{Conclusion}
Conclude with limitations and future directions.

\\bibliographystyle{plain}
\\bibliography{refs}
\\end{document}
`,
      'refs.bib': () => `@article{example2026,
  author  = {Doe, Jane and Smith, John},
  title   = {An Example Reference},
  journal = {Journal of Examples},
  year    = {2026},
  volume  = {1},
  pages   = {1--12}
}
`,
    },
  },
  ieee: {
    name: 'IEEE Conference',
    desc: 'Two-column IEEEtran conference paper',
    files: {
      'main.tex': () => `\\documentclass[conference]{IEEEtran}
\\usepackage{cite}
\\usepackage{amsmath,amssymb,amsfonts}
\\usepackage{graphicx,booktabs}
\\usepackage{hyperref}

\\title{Paper Title}
\\author{\\IEEEauthorblockN{First Author}
\\IEEEauthorblockA{\\textit{Department} \\\\ \\textit{Institution} \\\\ email@example.edu}}

\\begin{document}
\\maketitle

\\begin{abstract}
Concise abstract of the paper.
\\end{abstract}

\\begin{IEEEkeywords}
keyword one, keyword two, keyword three
\\end{IEEEkeywords}

\\section{Introduction}
Begin your IEEE conference paper here.

\\section{Conclusion}
Summary of findings.

\\bibliographystyle{IEEEtran}
\\bibliography{refs}
\\end{document}
`,
      'refs.bib': () => `@inproceedings{example2026,
  author    = {Doe, Jane},
  title     = {Sample Conference Paper},
  booktitle = {Proceedings of the Example Conference},
  year      = {2026},
  pages     = {1--8}
}
`,
    },
  },
  beamer: {
    name: 'Beamer Slides',
    desc: 'Clean 16:9 presentation deck',
    files: {
      'main.tex': () => `\\documentclass[aspectratio=169]{beamer}
\\usetheme{metropolis}
\\usepackage{amsmath,amssymb,graphicx,booktabs}

\\title{Presentation Title}
\\subtitle{Subtitle}
\\author{Your Name}
\\institute{Institution}
\\date{\\today}

\\begin{document}
\\maketitle

\\begin{frame}{Motivation}
  \\begin{itemize}
    \\item First key point
    \\item Second key point
  \\end{itemize}
\\end{frame}

\\begin{frame}{Key Result}
  \\begin{equation}
    E = mc^2
  \\end{equation}
\\end{frame}

\\end{document}
`,
    },
  },
  thesis: {
    name: 'Thesis (Multi-file)',
    desc: 'Book-class thesis split across chapters/ with refs.bib',
    files: {
      'main.tex': () => `\\documentclass[11pt,oneside]{book}
\\usepackage[margin=1.1in]{geometry}
\\usepackage{amsmath,amssymb,amsthm,graphicx,booktabs}
\\usepackage[hidelinks]{hyperref}

\\title{Thesis Title}
\\author{Your Name}
\\date{\\today}

\\begin{document}
\\frontmatter
\\maketitle
\\tableofcontents

\\mainmatter
\\input{chapters/intro}

\\backmatter
\\bibliographystyle{plain}
\\bibliography{refs}
\\end{document}
`,
      'chapters/intro.tex': () => `\\chapter{Introduction}
\\label{ch:intro}

Begin your thesis introduction here.
`,
      'refs.bib': () => `@book{knuth1984,
  author    = {Knuth, Donald E.},
  title     = {The {\\TeX}book},
  publisher = {Addison-Wesley},
  year      = {1984}
}
`,
    },
  },
};

async function listTemplates() {
  const list = Object.entries(BUILTIN_TEMPLATES).map(([id, t]) => ({ id, name: t.name, desc: t.desc, builtin: true }));
  const custom = await readdir(USER_TEMPLATES_DIR, { withFileTypes: true }).catch(() => []);
  for (const e of custom) {
    if (e.isDirectory() && !e.name.startsWith('.')) {
      list.push({ id: `user:${e.name}`, name: e.name, desc: 'Saved custom template', builtin: false });
    }
  }
  return list;
}

// A new project: the folder and starter files from a template. Existing files are left alone.
async function newProject(path, templateId = 'article') {
  const dir = resolve(String(path).replace(/^~/, homedir()));
  await mkdir(dir, { recursive: true });
  if (templateId && templateId.startsWith('user:')) {
    const tName = templateId.slice(5).replace(/[^a-zA-Z0-9._-]/g, '');
    const tDir = join(USER_TEMPLATES_DIR, tName);
    const copyTree = async (src, dst) => {
      for (const e of await readdir(src, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue;
        const s = join(src, e.name), d = join(dst, e.name);
        if (e.isDirectory()) { await mkdir(d, { recursive: true }); await copyTree(s, d); }
        else await writeFile(d, await readFile(s), { flag: 'wx' }).catch(err => { if (err.code !== 'EEXIST') throw err; });
      }
    };
    await copyTree(tDir, dir).catch(() => {});
    return;
  }
  const tpl = BUILTIN_TEMPLATES[templateId] || BUILTIN_TEMPLATES.article;
  for (const [rel, gen] of Object.entries(tpl.files)) {
    const full = join(dir, rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, gen(), { flag: 'wx' }).catch(e => { if (e.code !== 'EEXIST') throw e; });
  }
}

/* ── routes ───────────────────────────────────────────────────── */
const routes = {
  'GET /api/state': async (req, res) => {
    const files = await listFiles();
    const { recents = [] } = await readJson(RECENTS, {});
    const { engine = 'pdflatex', shellEscape = false, draft = false, pageTarget = null } = await readJson(join(WORK, PROJECT_CFG), {});
    json(res, 200, { project: WORK, name: basename(WORK), root: await resolveRoot(), files, recents,
      engine, shellEscape, draft, pageTarget });
  },

  'POST /api/project': async (req, res) => {
    const { path, create, template } = await body(req);
    if (create) await newProject(path, template);
    const dir = await openProject(path);
    json(res, 200, { project: dir, name: basename(dir), root: await resolveRoot() });
  },

  'GET /api/templates': async (req, res) => {
    json(res, 200, { templates: await listTemplates() });
  },

  'POST /api/templates/save': async (req, res) => {
    const { name } = await body(req);
    const clean = String(name || '').trim().replace(/[^a-zA-Z0-9._-]/g, '-');
    if (!clean) throw new Error('bad template name');
    const dstDir = join(USER_TEMPLATES_DIR, clean);
    await mkdir(dstDir, { recursive: true });
    for (const rel of await listFiles()) {
      const dst = join(dstDir, rel);
      await mkdir(dirname(dst), { recursive: true });
      await writeFile(dst, await readFile(join(WORK, rel)));
    }
    json(res, 200, { ok: true, id: `user:${clean}`, templates: await listTemplates() });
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

  // How this project compiles. Shell-escape lets the document run programs (minted
  // needs it), so it is off until the author turns it on for this one project.
  'POST /api/config': async (req, res) => {
    const b = await body(req);
    const cfg = await readJson(join(WORK, PROJECT_CFG), {});
    if (ENGINES[b.engine]) cfg.engine = b.engine;
    if (typeof b.shellEscape === 'boolean') cfg.shellEscape = b.shellEscape;
    if (typeof b.draft === 'boolean') cfg.draft = b.draft;
    if ('pageTarget' in b) cfg.pageTarget = Number(b.pageTarget) > 0 ? Math.round(Number(b.pageTarget)) : null;
    await writeFile(join(WORK, PROJECT_CFG), JSON.stringify(cfg, null, 2));
    json(res, 200, { engine: cfg.engine || 'pdflatex', shellEscape: !!cfg.shellEscape,
      draft: !!cfg.draft, pageTarget: cfg.pageTarget ?? null });
  },

  'POST /api/format': async (req, res) => {
    const { text = '' } = await body(req);
    // Prefer tex-fmt if installed on $PATH, otherwise fall back to built-in zero-dep formatter.
    const r = await run('tex-fmt', ['--stdin'], { input: String(text), timeout: 10_000 });
    if (r.code === 0 && r.out) return json(res, 200, { text: r.out, engine: 'tex-fmt' });
    json(res, 200, { text: formatTex(String(text)), engine: 'builtin' });
  },

  'POST /api/format/table': async (req, res) => {
    const { text = '', mode = 'align' } = await body(req);
    if (mode === 'csv') {
      const table = csvToBooktabs(String(text));
      if (!table) throw new Error('could not parse CSV/TSV (need at least 2 rows and 2 columns)');
      return json(res, 200, { text: table });
    }
    json(res, 200, { text: alignLatexTable(String(text).split('\n')).join('\n') });
  },

  'GET /api/asset': async (req, res, url) => {
    const p = safe(url.searchParams.get('name'));
    const data = await readFile(p);
    res.writeHead(200, { 'content-type': MIME[extname(p).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  },

  'GET /api/asset/info': async (req, res, url) => {
    const p = safe(url.searchParams.get('name'));
    const [st, data] = await Promise.all([stat(p), readFile(p)]);
    const ext = extname(p).toLowerCase();
    const dims = imageDimensions(data, ext);
    json(res, 200, { name: relName(p), ext, size: st.size, dims });
  },

  /* ── citations & Zotero ── */
  'POST /api/bib/resolve': async (req, res) => {
    const { query, bibFile, add = true } = await body(req);
    const parsed = parseBibIdentifier(query);
    if (!parsed) throw new Error('enter a DOI, arXiv ID, URL, or title');
    const allFiles = await readProject(n => n.endsWith('.bib'));
    const idx = indexProject(allFiles);
    const existingKeys = new Set(idx.bib.map(b => b.key));

    let entry = null;
    if (parsed.kind === 'arxiv') {
      const xml = await fetchTextWithTimeout(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(parsed.id)}`);
      entry = parseArxivAtom(xml, parsed.id, existingKeys);
      if (!entry) throw new Error(`arXiv entry not found: ${parsed.id}`);
    } else if (parsed.kind === 'doi') {
      const data = await fetchJsonWithTimeout(`https://api.crossref.org/works/${encodeURIComponent(parsed.id)}`);
      if (!data?.message) throw new Error(`DOI not found: ${parsed.id}`);
      entry = formatCrossrefBibtex(data.message, existingKeys);
    } else {
      const data = await fetchJsonWithTimeout(`https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(parsed.id)}&rows=1`);
      const work = data?.message?.items?.[0];
      if (!work) throw new Error(`no match found for: ${parsed.id}`);
      entry = formatCrossrefBibtex(work, existingKeys);
    }

    // Deduplicate by DOI or near-identical title against existing entries.
    const dup = idx.bib.find(b =>
      (entry.doi && b.doi && b.doi.toLowerCase() === entry.doi.toLowerCase())
      || (entry.title && b.title && titleSimilarity(entry.title, b.title) >= 0.9));
    if (dup) {
      return json(res, 200, { key: dup.key, existing: true, bibFile: dup.file, title: dup.title, bibtex: entry.bibtex });
    }

    let targetBib = bibFile ? relName(safe(bibFile)) : (allFiles[0]?.name || 'refs.bib');
    if (add) {
      const full = safe(targetBib);
      const prev = await readFile(full, 'utf8').catch(() => '');
      const sepNl = prev && !prev.endsWith('\n\n') ? (prev.endsWith('\n') ? '\n' : '\n\n') : '';
      const next = prev + sepNl + entry.bibtex + '\n';
      await writeFile(full, next);
      selfWrites.set(targetBib, version(next));
    }
    json(res, 200, { key: entry.key, existing: false, bibFile: targetBib, title: entry.title, bibtex: entry.bibtex });
  },

  'POST /api/bib/audit': async (req, res) => {
    const bibFiles = await readProject(n => n.endsWith('.bib'));
    const entries = indexProject(bibFiles).bib.slice(0, 40);
    const results = [];
    const checkOne = async (b) => {
      try {
        if (b.doi) {
          const data = await fetchJsonWithTimeout(`https://api.crossref.org/works/${encodeURIComponent(b.doi)}`);
          const w = data?.message;
          if (!w) return { ...b, status: 'unverified', detail: `DOI ${b.doi} not found in Crossref` };
          const wTitle = (Array.isArray(w.title) ? w.title[0] : w.title) || '';
          const wYear = String(w.issued?.['date-parts']?.[0]?.[0] || '');
          const sim = titleSimilarity(b.title, wTitle);
          if (sim < 0.65) return { ...b, status: 'mismatch', detail: `Title differs from DOI record ("${wTitle.slice(0, 70)}")` };
          if (b.year && wYear && b.year !== wYear) return { ...b, status: 'mismatch', detail: `Year is ${b.year}, Crossref reports ${wYear}` };
          return { ...b, status: 'verified', detail: `Verified via DOI (${wYear || b.year})` };
        }
        if (!b.title) return { ...b, status: 'unverified', detail: 'Missing title and DOI' };
        const q = [b.title, (b.author || '').split(/\s+and\s+/i)[0]].filter(Boolean).join(' ');
        const data = await fetchJsonWithTimeout(`https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(q)}&rows=2`);
        const items = data?.message?.items || [];
        const match = items.find(w => titleSimilarity(b.title, (Array.isArray(w.title) ? w.title[0] : w.title) || '') >= 0.72);
        if (!match) return { ...b, status: 'unverified', detail: 'No matching Crossref record found — verify manually' };
        const wYear = String(match.issued?.['date-parts']?.[0]?.[0] || '');
        const venue = (Array.isArray(match['container-title']) ? match['container-title'][0] : match['container-title']) || '';
        const isArxiv = /arxiv/i.test(b.venue || '') || !!b.eprint;
        if (isArxiv && venue && !/arxiv|biorxiv|medrxiv/i.test(venue)) {
          return { ...b, status: 'published_available', detail: `Published version exists in ${venue} (${wYear})`, suggestedDoi: match.DOI, suggestedVenue: venue };
        }
        if (b.year && wYear && Math.abs(Number(b.year) - Number(wYear)) > 1) {
          return { ...b, status: 'mismatch', detail: `Year is ${b.year}, Crossref reports ${wYear}`, suggestedDoi: match.DOI };
        }
        return { ...b, status: 'verified', detail: `Matched in Crossref${venue ? ` (${venue})` : ''}`, suggestedDoi: match.DOI };
      } catch (e) {
        return { ...b, status: 'unverified', detail: `Lookup failed: ${e.message}` };
      }
    };
    for (let i = 0; i < entries.length; i += 4) {
      const batch = await Promise.all(entries.slice(i, i + 4).map(checkOne));
      results.push(...batch);
    }
    json(res, 200, { total: entries.length, results });
  },

  'POST /api/bib/zotero': async (req, res) => {
    const { sourcePath, bibFile } = await body(req);
    const cfg = await readJson(join(WORK, PROJECT_CFG), {});
    const allBibs = await readProject(n => n.endsWith('.bib'));
    const targetBib = bibFile ? relName(safe(bibFile)) : (allBibs[0]?.name || 'refs.bib');

    let incoming = '';
    if (sourcePath) {
      const abs = resolve(String(sourcePath).replace(/^~/, homedir()));
      incoming = await readFile(abs, 'utf8');
      cfg.zoteroPath = sourcePath;
      await writeFile(join(WORK, PROJECT_CFG), JSON.stringify(cfg, null, 2));
    } else if (cfg.zoteroPath) {
      const abs = resolve(String(cfg.zoteroPath).replace(/^~/, homedir()));
      incoming = await readFile(abs, 'utf8');
    } else {
      // Try local Zotero Better BibTeX JSON-RPC on localhost:23119.
      const rpc = await fetchJsonWithTimeout('http://127.0.0.1:23119/better-bibtex/json-rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'item.search', params: [''] }),
      }, 4000).catch(() => null);
      if (!rpc?.result) {
        throw new Error('Zotero Better BibTeX not reachable on localhost:23119 — provide a local .bib export path (e.g. ~/Zotero/library.bib)');
      }
      const keys = rpc.result.slice(0, 200).map(x => x.citekey || x['citation-key']).filter(Boolean);
      const exp = await fetchJsonWithTimeout('http://127.0.0.1:23119/better-bibtex/json-rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'item.export', params: [keys, 'Better BibTeX'] }),
      }, 8000);
      incoming = Array.isArray(exp?.result) ? exp.result[2] || '' : '';
    }

    const existingText = await readFile(safe(targetBib), 'utf8').catch(() => '');
    const existingKeys = new Set(indexProject([{ name: targetBib, text: existingText }]).bib.map(b => b.key));
    const additions = [];
    for (const m of incoming.matchAll(/@(\w+)\s*\{\s*([^,\s}]+)\s*,[\s\S]*?(?=\n\s*@|$)/g)) {
      if (/^(comment|string|preamble)$/i.test(m[1])) continue;
      if (!existingKeys.has(m[2])) {
        existingKeys.add(m[2]);
        additions.push(m[0].trim());
      }
    }
    if (additions.length) {
      const sepNl = existingText && !existingText.endsWith('\n\n') ? (existingText.endsWith('\n') ? '\n' : '\n\n') : '';
      const next = existingText + sepNl + additions.join('\n\n') + '\n';
      await writeFile(safe(targetBib), next);
      selfWrites.set(targetBib, version(next));
    }
    json(res, 200, { added: additions.length, bibFile: targetBib, zoteroPath: cfg.zoteroPath || null });
  },

  // Style and typo checks for one file, straight from chktex (it ships with TeX Live).
  // The client saves first, so the file on disk is what the editor shows.
  'POST /api/lint': async (req, res) => {
    const { name } = await body(req);
    const r = await run('chktex', ['-q', '-v0', '-I0', ...CHKTEX_QUIET.map(n => `-n${n}`),
      '-f', '%l:%c:%n:%m\n', relName(safe(name))], { timeout: 20_000 });
    json(res, 200, { available: r.code !== -1, hints: parseChktex(r.out) });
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
    // .texeria-history/hooks or .git would be code execution.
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
  // The client builds the pattern (it uses the same one for find-in-file), so the two
  // searches cannot disagree about what counts as a match.
  'POST /api/search': async (req, res) => {
    const { source = '', flags = '' } = await body(req);
    if (!/^[gimsu]*$/.test(flags)) throw new Error('bad search flags');
    const hits = searchFiles(await readProject(), new RegExp(String(source), flags.includes('g') ? flags : `${flags}g`));
    json(res, 200, { hits, capped: hits.length >= SEARCH_CAP });
  },

  'GET /api/index': async (req, res) => {
    json(res, 200, indexProject(await readProject(n => /\.(tex|bib|sty|cls)$/.test(n))));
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

  // Multi-file diff from a base snapshot revision to the current working tree (used for Agent review).
  'GET /api/history/diff': async (req, res, url) => {
    const base = url.searchParams.get('base');
    if (!/^[0-9a-f]{4,40}$/.test(String(base || ''))) throw new Error('bad revision');
    await ensureHistory();
    const st = await git(['status', '--porcelain']);
    const trackedDiff = await git(['diff', '--name-status', base]);
    const files = [];
    const seen = new Set();
    for (const line of trackedDiff.out.trim().split('\n').filter(Boolean)) {
      const [status, ...rest] = line.split('\t');
      const file = rest.join('\t');
      if (!file || file.startsWith('.')) continue;
      seen.add(file);
      const d = await git(['diff', '--unified=3', base, '--', file]);
      files.push({ file, status, diff: d.out });
    }
    for (const line of st.out.trim().split('\n').filter(Boolean)) {
      const code = line.slice(0, 2).trim(), file = line.slice(3).trim();
      if (code === '??' && file && !file.startsWith('.') && !seen.has(file)) {
        const text = await readFile(join(WORK, file), 'utf8').catch(() => '');
        const diff = text ? `--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${text.split('\n').length} @@\n` + text.split('\n').map(l => '+' + l).join('\n') : '';
        files.push({ file, status: 'A', diff });
      }
    }
    json(res, 200, { base, files });
  },

  'POST /api/history/revert-file': async (req, res) => {
    const { rev, file } = await body(req);
    if (!/^[0-9a-f]{4,40}$/.test(String(rev || ''))) throw new Error('bad revision');
    const rel = relName(safe(file));
    const existsAtRev = (await git(['cat-file', '-e', `${rev}:${rel}`])).code === 0;
    if (existsAtRev) {
      const r = await git(['checkout', rev, '--', rel]);
      if (r.code !== 0) throw new Error(r.err.trim() || 'revert failed');
      const text = await readFile(safe(file), 'utf8').catch(() => '');
      selfWrites.set(rel, version(text));
      return json(res, 200, { ok: true, deleted: false, text });
    }
    await unlink(safe(file)).catch(() => {});
    json(res, 200, { ok: true, deleted: true });
  },

  /* ── real Git awareness (when project is a git repo) ── */
  'GET /api/git/status': async (req, res) => {
    const check = await run('git', ['rev-parse', '--is-inside-work-tree']);
    if (check.code !== 0 || check.out.trim() !== 'true') {
      return json(res, 200, { isRepo: false, branch: null, dirty: {}, head: null });
    }
    const [br, hd, st] = await Promise.all([
      run('git', ['rev-parse', '--abbrev-ref', 'HEAD']),
      run('git', ['rev-parse', '--short', 'HEAD']),
      run('git', ['status', '--porcelain']),
    ]);
    const dirty = {};
    for (const line of st.out.split('\n').filter(Boolean)) {
      const code = line.slice(0, 2).trim();
      const file = line.slice(3).trim().replace(/^"|"$/g, '');
      if (file) dirty[file] = code;
    }
    json(res, 200, { isRepo: true, branch: br.out.trim() || 'HEAD', head: hd.out.trim() || null, dirty });
  },

  'GET /api/git/log': async (req, res, url) => {
    const check = await run('git', ['rev-parse', '--is-inside-work-tree']);
    if (check.code !== 0 || check.out.trim() !== 'true') return json(res, 200, { isRepo: false, entries: [] });
    const file = url.searchParams.get('file');
    const args = ['log', '--format=%H%x1f%ct%x1f%s%x1f%an%x1f%D', '-n', '60'];
    if (file) args.push('--', relName(safe(file)));
    const r = await run('git', args);
    const entries = r.out.trim().split('\n').filter(Boolean).map(l => {
      const [hash, at, subject, author, refs] = l.split('\x1f');
      return { hash, at: Number(at) * 1000, subject, author, refs: refs || '' };
    });
    json(res, 200, { isRepo: true, entries });
  },

  /* ── latexdiff redline PDF ── */
  'POST /api/latexdiff': async (req, res) => {
    const { fromRev, toRev = 'WORKTREE', source = 'history' } = await body(req);
    const REF_OK = /^[a-zA-Z0-9._/~^-]{1,80}$/;
    if (!REF_OK.test(String(fromRev || '')) || (toRev !== 'WORKTREE' && !REF_OK.test(String(toRev)))) {
      throw new Error('bad revision reference');
    }
    const cfg = await readJson(join(WORK, PROJECT_CFG), {});
    const target = await resolveRoot();
    const diffDir = join(OUT, 'latexdiff');
    await mkdir(diffDir, { recursive: true });

    const readAt = async (rev) => {
      if (rev === 'WORKTREE') return readFile(join(WORK, target), 'utf8');
      const r = source === 'git'
        ? await run('git', ['show', `${rev}:${target}`])
        : await git(['show', `${rev}:${target}`]);
      if (r.code !== 0) throw new Error(`${target} not found at ${rev}`);
      return r.out;
    };

    const [oldTex, newTex] = await Promise.all([readAt(fromRev), readAt(toRev)]);
    const oldPath = join(diffDir, 'old.tex');
    const newPath = join(diffDir, 'new.tex');
    const diffPath = join(diffDir, 'texeria-diff.tex');
    await Promise.all([writeFile(oldPath, oldTex), writeFile(newPath, newTex)]);

    const ld = await run('latexdiff', ['--encoding=utf8', oldPath, newPath], { timeout: 60_000 });
    if (ld.code === -1) throw new Error('latexdiff is not installed on $PATH');
    if (ld.code !== 0 && !ld.out.trim()) throw new Error((ld.err || 'latexdiff failed').slice(0, 800));
    await writeFile(diffPath, ld.out);

    const r = await serialize(async () => {
      await mkdir(OUT, { recursive: true });
      return run('latexmk', [...(ENGINES[cfg.engine] || ENGINES.pdflatex),
        ...(cfg.shellEscape ? ['-shell-escape'] : []), '-interaction=nonstopmode',
        '-file-line-error', `-outdir=${OUT}`, diffPath],
        { env: { max_print_line: '10000', TEXINPUTS: `${WORK}//:`, BIBINPUTS: `${WORK}//:` } });
    });
    const pdf = 'texeria-diff.pdf';
    const built = await stat(join(OUT, pdf)).then(() => true).catch(() => false);
    const log = await readFile(join(OUT, 'texeria-diff.log'), 'utf8').catch(() => r.out + r.err);
    const parsed = parseLog(log);
    json(res, 200, { ok: built, pdf: built ? pdf : null, fromRev, toRev, source, ...parsed });
  },

  // Always compiles the root document, whichever file the editor has open.
  'POST /api/compile': async (req, res) => {
    const cfg = await readJson(join(WORK, PROJECT_CFG), {});
    const reqBody = await body(req);
    const engine = reqBody.engine || cfg.engine;
    const draft = typeof reqBody.draft === 'boolean' ? reqBody.draft : !!cfg.draft;
    const target = await resolveRoot();
    await snapshot('compile').catch(() => {});
    const draftPretex = '\\PassOptionsToPackage{draft}{graphicx}\\PassOptionsToClass{draft}{article}\\PassOptionsToClass{draft}{report}\\PassOptionsToClass{draft}{book} ';
    const engineArgs = [...(ENGINES[engine] || ENGINES.pdflatex)];
    if (draft) {
      const idx = engineArgs.findIndex(a => a.startsWith('-usepretex='));
      if (idx >= 0) engineArgs[idx] = engineArgs[idx] + draftPretex;
      else engineArgs.push(`-usepretex=${draftPretex}`);
    }
    const r = await serialize(async () => {
      await mkdir(OUT, { recursive: true });
      return run('latexmk', [...engineArgs,
        ...(cfg.shellEscape ? ['-shell-escape'] : []), '-synctex=1', '-interaction=nonstopmode',
        '-file-line-error', '-halt-on-error', `-outdir=${OUT}`, target],
        { env: { max_print_line: '10000' } });
    });
    const logPath = join(OUT, target.replace(/\.tex$/, '.log'));
    const log = await readFile(logPath, 'utf8').catch(() => r.out + r.err);
    const pdf = target.replace(/\.tex$/, '.pdf');
    const built = await stat(join(OUT, pdf)).then(() => true).catch(() => false);
    const parsed = parseLog(log);
    lastCompile = parsed.errors.length || parsed.warnings.length
      ? [...parsed.errors.map(e => `error ${e.file || target}:${e.line ?? '?'}: ${e.msg}`),
         ...parsed.warnings.filter(w => !w.box).slice(0, 10).map(w => `warning: ${w.msg}`)].join('\n')
      : '';
    json(res, 200, { ok: r.code === 0 && built, root: target, pdf: built ? pdf : null, draft, ...parsed });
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
    const agent = !!opts.agent;
    const provider = useProvider(chat, opts.provider);
    // Read from disk rather than trusting one editor buffer: the client saves first.
    const ctx = await projectContext(opts.file, opts.files).catch(() => null);
    let stats = null;
    if (ctx) { const b = bundleContext(ctx, chat); opts.project = b.text; stats = b; }
    if (opts.includeLog !== false) opts.log = lastCompile;
    // A Claude Code command has to reach the CLI bare: wrapped in the document it is just text.
    const command = provider === 'claude' && /^\/[\w:-]+/.test(opts.prompt || '');
    const prompt = command ? opts.prompt : buildPrompt({ ...opts, mode: agent ? 'agent' : 'chat' }, chat);
    let agentBaseRev = null;
    if (agent) {
      agentBaseRev = await snapshot(`before ${provider} edits`).catch(() => null);
      if (!agentBaseRev) agentBaseRev = (await git(['rev-parse', 'HEAD'])).out.trim() || null;
    }
    const fork = chat.fork; chat.fork = false;

    await streamCli(req, res, {
      prompt, fork, provider, agent,
      model: validModel(provider, opts.model),
      effort: validEffort(provider, opts.effort),
      timeout: agent ? 900_000 : 300_000,
      session: chat.session,
      onSession: (id) => { chat.session = id; },
      done: () => ({ session: chat.session, chars: prompt.length, agentBaseRev,
        sent: stats?.sent ?? [], unchanged: stats?.unchanged ?? [], files: stats?.total ?? 0 }),
      after: (text) => appendTurns([{ role: 'user', text: opts.prompt, at: Date.now() },
                                    { role: 'assistant', text, at: Date.now(), by: provider }], chat.session),
    });
  },

  // Screenshot → LaTeX OCR: saves a pasted image to .build/ocr.png and asks the CLI
  // (read-only) to transcribe the equation or table into clean LaTeX.
  'POST /api/ai/ocr': async (req, res, url) => {
    const provider = PROVIDERS.includes(url.searchParams.get('provider')) ? url.searchParams.get('provider') : 'claude';
    const model = validModel(provider, url.searchParams.get('model'));
    const imgBuf = await rawBody(req, 15e6);
    if (!imgBuf.length) throw new Error('empty image');
    await mkdir(OUT, { recursive: true });
    const imgPath = join(OUT, `ocr-${Date.now()}.png`);
    await writeFile(imgPath, imgBuf);
    const prompt = [
      `Read the image at ${imgPath}.`,
      'Transcribe the mathematical equation, formula, or table in the image into clean, publication-quality LaTeX.',
      'For tables, use booktabs (\\toprule, \\midrule, \\bottomrule).',
      'Return ONLY the raw LaTeX code with no markdown fences and no commentary.',
    ].join('\n');
    const cli = CLIS[provider];
    // Claude needs Read tool only (no write/shell/network) to inspect the image file.
    const args = provider === 'claude'
      ? ['-p', '--tools', 'Read', '--strict-mcp-config', ...(model ? ['--model', model] : []), '--', prompt]
      : cli.args({ prompt, model, agent: false });
    const r = await run(cli.cmd, args, { timeout: 120_000 });
    await unlink(imgPath).catch(() => {});
    if (r.code !== 0 && !r.out.trim()) throw new Error((r.err || r.out || `${cli.cmd} OCR failed`).slice(0, 800));
    let text = r.out.trim();
    // Parse JSON stream if codex/antigravity returned NDJSON.
    if (provider !== 'claude' && text.startsWith('{')) {
      let acc = '';
      const h = { usage: {}, session: () => {}, delta: (t) => { acc += t; }, whole: (t) => { if (!acc) acc = t; }, tool: () => {}, fail: () => {} };
      for (const line of text.split('\n')) { try { cli.read(JSON.parse(line), h); } catch {} }
      if (acc) text = acc.trim();
    }
    text = text.replace(/^```(?:latex|tex)?\s*\n?/i, '').replace(/\n?```\s*$/, '').trim();
    json(res, 200, { text });
  },

  // ⌘K: the same streaming, on its own session. A refinement resumes that session so
  // it can revise, but the refine rule points it back at the ORIGINAL selection.
  'POST /api/ai/edit': async (req, res) => {
    const opts = await body(req);
    if (opts.reset) edit.session = null;
    const provider = useProvider(edit, opts.provider);
    const refining = !!edit.session;
    const ctx = await projectContext(opts.file).catch(() => null);
    const prompt = refining
      ? [RULES.refine, `--- NEW INSTRUCTION ---\n${opts.prompt}`].join('\n\n')
      : buildPrompt({ ...opts, mode: 'edit',
          project: ctx ? bundleContext(ctx, null).text : '' });

    await streamCli(req, res, {
      prompt, provider,
      model: validModel(provider, opts.model),
      effort: validEffort(provider, opts.effort),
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
    Object.assign(chat, { session: id, docHash: null, fork: true, provider: 'claude' });
    chat.files.clear();
    const store = { session: id, fork: true, turns: turns.slice(-200) };
    await writeFile(chatPath(), JSON.stringify(store, null, 2));
    json(res, 200, store);
  },

  'GET /api/claude/commands': async (req, res) => json(res, 200, { commands: await claudeCommands() }),
  'GET /api/claude/models': async (req, res) => json(res, 200, { models: await claudeModels() }),
  'GET /api/antigravity/models': async (req, res) => json(res, 200, { models: await agyModels() }),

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

  /* ── academic pre-flight linter & submission bundle export ── */
  'GET /api/preflight': async (req, res) => {
    const files = await readProject(n => /\.(tex|bib|sty|cls)$/.test(n));
    const idx = indexProject(files);
    const issues = academicLint(files, idx);
    // Also check raster figure dimensions (flag low-res < 600px wide).
    const allFiles = await listFiles();
    for (const rel of allFiles) {
      if (!/\.(png|jpg|jpeg)$/i.test(rel)) continue;
      const data = await readFile(join(WORK, rel)).catch(() => null);
      if (!data) continue;
      const dims = imageDimensions(data, extname(rel));
      if (dims && dims.width < 600) {
        issues.push({ kind: 'figure_dpi', severity: 'info', file: rel, line: null,
          msg: `Low-resolution raster figure ${rel} (${dims.width}×${dims.height}px — prefer ≥600px or vector PDF/SVG)` });
      }
    }
    const cfg = await readJson(join(WORK, PROJECT_CFG), {});
    json(res, 200, { issues, pageTarget: cfg.pageTarget ?? null });
  },

  'POST /api/export/bundle': async (req, res) => {
    const { stripComments = true, pruneBib = true, pruneFigures = true, verify = true } = await body(req);
    const target = await resolveRoot();
    const cfg = await readJson(join(WORK, PROJECT_CFG), {});
    const allFiles = await listFiles();
    const textFiles = await readProject(n => /\.(tex|bib|sty|cls|bst)$/.test(n));
    const idx = indexProject(textFiles);
    const citedKeys = new Set(idx.cites.map(c => c.key));

    // Find all referenced image/graphics basenames across .tex files.
    const referencedAssets = new Set();
    for (const f of textFiles.filter(x => x.name.endsWith('.tex'))) {
      for (const m of f.text.matchAll(/\\includegraphics(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/g)) {
        const raw = m[1].trim().replace(/^\.\//, '');
        referencedAssets.add(raw);
        referencedAssets.add(raw.replace(/\.[a-zA-Z0-9]+$/, ''));
      }
    }

    const stage = join(OUT, 'submission-stage');
    await run('rm', ['-rf', stage]);
    await mkdir(stage, { recursive: true });

    const includedFiles = [], prunedFiles = [];
    for (const rel of allFiles) {
      const ext = extname(rel).toLowerCase();
      const isImg = /\.(png|jpg|jpeg|gif|webp|svg|eps|pdf)$/.test(ext);
      if (pruneFigures && isImg) {
        const noExt = rel.replace(/\.[a-zA-Z0-9]+$/, '');
        if (!referencedAssets.has(rel) && !referencedAssets.has(noExt)) {
          prunedFiles.push(rel);
          continue;
        }
      }
      const dst = join(stage, rel);
      await mkdir(dirname(dst), { recursive: true });
      if (ext === '.tex' && stripComments) {
        const txt = await readFile(join(WORK, rel), 'utf8');
        await writeFile(dst, stripTexComments(txt));
      } else if (ext === '.bib' && pruneBib && !idx.nociteAll) {
        const txt = await readFile(join(WORK, rel), 'utf8');
        await writeFile(dst, pruneBibEntries(txt, citedKeys));
      } else {
        await writeFile(dst, await readFile(join(WORK, rel)));
      }
      includedFiles.push(rel);
    }

    // Include .bbl from .build/ if it exists (required by arXiv).
    const bblName = target.replace(/\.tex$/, '.bbl');
    const bblSrc = join(OUT, bblName);
    if (await stat(bblSrc).then(() => true).catch(() => false)) {
      await writeFile(join(stage, bblName), await readFile(bblSrc));
      if (!includedFiles.includes(bblName)) includedFiles.push(bblName);
    }

    let verified = null, verifyErrors = [];
    if (verify) {
      const verifyOut = join(OUT, 'submission-verify');
      await run('rm', ['-rf', verifyOut]);
      await mkdir(verifyOut, { recursive: true });
      const vr = await run('latexmk', [...(ENGINES[cfg.engine] || ENGINES.pdflatex),
        '-interaction=nonstopmode', '-file-line-error', `-outdir=${verifyOut}`, target],
        { cwd: stage, env: { max_print_line: '10000' }, timeout: 90_000 });
      const vLog = await readFile(join(verifyOut, target.replace(/\.tex$/, '.log')), 'utf8').catch(() => vr.out + vr.err);
      const vParsed = parseLog(vLog);
      verified = vr.code === 0;
      verifyErrors = vParsed.errors;
    }

    const zipName = 'texeria-submission.zip';
    const zipPath = join(OUT, zipName);
    await unlink(zipPath).catch(() => {});
    const zr = await run('zip', ['-r', '-q', zipPath, '.'], { cwd: stage, timeout: 30_000 });
    if (zr.code !== 0) throw new Error(zr.err || 'zip failed');

    json(res, 200, { ok: true, zip: `/out/${zipName}`, filename: `${basename(WORK)}-submission.zip`,
      includedFiles, prunedFiles, verified, verifyErrors });
  },
};

// One place that knows how to run a CLI and turn its JSON stream into SSE.
async function streamCli(req, res, { prompt, session, onSession, done, after,
                                     provider = 'claude', agent = false, model, effort, fork, timeout = 300_000 }) {
  const cli = CLIS[provider];
  console.log(`ai (${provider}): ${prompt.length} chars${session ? ' (resumed)' : ' (new session)'}`);

  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache',
    connection: 'keep-alive', 'x-accel-buffering': 'no' });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  // stdin closed: left open, the CLI waits for piped input on every call.
  const p = spawn(cli.cmd, cli.args({ prompt, session, fork, model, effort, agent }),
    { cwd: WORK, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  const timer = setTimeout(() => p.kill('SIGKILL'), timeout);
  req.on('close', () => { clearTimeout(timer); p.kill('SIGKILL'); });

  let buf = '', text = '', stderr = '', failed = '';
  const usage = {};
  const h = {
    usage, session: onSession,
    delta: (t, gap = '') => { const d = (text ? gap : '') + t; text += d; send('delta', d); },
    whole: (t) => { if (!text) text = t; },
    tool: (name, target) => send('tool', { name, target: String(target).replace(`${WORK}/`, '') }),
    fail: (m) => { failed = m; },
  };
  p.stderr.on('data', d => { stderr += d; });
  p.stdout.on('data', (d) => {
    buf += d;
    const lines = buf.split('\n');
    buf = lines.pop();                       // keep the partial line for the next chunk
    for (const line of lines) {
      if (!line.trim()) continue;
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      cli.read(msg, h);
    }
  });
  p.on('error', (e) => { clearTimeout(timer); send('error', `${cli.cmd}: ${e.message}`); res.end(); });
  p.on('close', async (code) => {
    clearTimeout(timer);
    if (failed || (code !== 0 && !text)) send('error', (failed || stderr || `${cli.cmd} CLI failed`).slice(0, 2000));
    else {
      if (after) await after(text).catch(() => {});
      send('done', { text, provider, ...usage, ...done() });
    }
    res.end();
  });
}

const serveStatic = async (res, urlPath) => {
  const rel = (urlPath === '/' || urlPath === '/landing') ? '/landing.html'
    : (urlPath === '/studio' || urlPath === '/app') ? '/index.html'
    : urlPath;
  const file = join(ROOT, 'public', rel);
  if (!file.startsWith(join(ROOT, 'public'))) { res.writeHead(403).end(); return; }
  const data = await readFile(file);
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
  res.end(data);
};

export { CLIS, parseAgyModels, parseTranscript, parseLog, parseChktex, findMacros, safe, relName, isWord, stems, buildPrompt, version, setWork,
  suggest, indexProject, renameLabel, rewritePaths, searchFiles, wordStats,
  formatTex, alignLatexTable, csvToBooktabs, imageDimensions, parseBibIdentifier, makeBibKey,
  formatCrossrefBibtex, parseArxivAtom, academicLint, stripTexComments, pruneBibEntries };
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
                     '.texeria-history/config', 'chapters/../.hidden/x', '', '   ',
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
      const fname = basename(url.pathname);
      const data = await readFile(join(OUT, fname));
      const ct = fname.endsWith('.zip') ? 'application/zip' : 'application/pdf';
      res.writeHead(200, { 'content-type': ct, 'cache-control': 'no-store' });
      return res.end(data);
    }
    await serveStatic(res, url.pathname);
  } catch (e) {
    if (res.headersSent) return res.end();
    json(res, e.code === 'ENOENT' ? 404 : 500, { error: e.message });
  }
});

// `texeria [folder]`: a folder argument opens that project, like TEXERIA_PROJECT does.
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
  console.log(`\n  TeXeria is already running  →  ${URL_}\n`);
  openBrowser();
});

if (import.meta.main) server.listen(PORT, '127.0.0.1', async () => {
  // TEXERIA_PROJECT pins the project, which is how the tests get a throwaway one.
  const pinned = ARG_PROJECT || process.env.TEXERIA_PROJECT;
  if (pinned) await openProject(pinned).catch(e => console.error(`  could not open ${pinned}: ${e.message}`));
  else {
    const { recents = [] } = await readJson(RECENTS, {});
    if (recents[0]) await openProject(recents[0]).catch(() => {});
  }
  await mkdir(WORK, { recursive: true });
  await watchProject();
  const main = join(WORK, 'main.tex');
  await stat(main).catch(() => writeFile(main, SAMPLE));
  console.log(`\n  TeXeria  →  ${URL_}\n  project: ${WORK}\n`);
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
