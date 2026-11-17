// Unit tests for the server's pure logic. `node --test tests/`
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLog, safe, relName, isWord, buildPrompt, version, setWork } from '../server.js';

setWork('/tmp/proj');

test('parseLog: file:line errors (latexmk -file-line-error)', () => {
  const r = parseLog('./chapters/intro.tex:3: Undefined control sequence.');
  assert.deepEqual(r.errors, [{ msg: 'Undefined control sequence.', line: 3, file: 'intro.tex' }]);
});

test('parseLog: bare ! errors find their line from the l.NN follow-up', () => {
  const r = parseLog('! Missing $ inserted.\n<inserted text>\nl.42 x_1');
  assert.deepEqual(r.errors, [{ msg: 'Missing $ inserted.', line: 42, file: null }]);
});

test("parseLog: latexmk's own ==> summary is not an error", () => {
  assert.equal(parseLog('./main.tex:9: ==> Fatal error occurred').errors.length, 0);
});

test('parseLog: warnings are separated from errors', () => {
  const r = parseLog("LaTeX Warning: Reference `x' undefined.");
  assert.equal(r.errors.length, 0);
  assert.equal(r.warnings.length, 1);
});

test('parseLog: duplicates are collapsed', () => {
  const line = './main.tex:3: Undefined control sequence.';
  assert.equal(parseLog(`${line}\n${line}`).errors.length, 1);
});

test('safe: accepts files and subfolders', () => {
  assert.equal(safe('main.tex'), '/tmp/proj/main.tex');
  assert.equal(safe('chapters/intro.tex'), '/tmp/proj/chapters/intro.tex');
  assert.equal(safe('a/../b.tex'), '/tmp/proj/b.tex');
});

test('safe: rejects everything that leaves the project', () => {
  for (const bad of ['../escape.tex', 'a/../../escape.tex', '..', '/tmp/proj-evil/x.tex']) {
    assert.throws(() => safe(bad), /escapes project/, `should reject ${bad}`);
  }
});

test('safe: absolute paths are refused, not reinterpreted', () => {
  // Silently mapping /etc/passwd to <project>/etc/passwd stays inside the project
  // but is surprising; it must be an error.
  assert.throws(() => safe('/etc/passwd'), /escapes project/);
  assert.throws(() => safe('/main.tex'), /escapes project/);
});

test('safe: dotfiles and dot-directories are off limits', () => {
  assert.throws(() => safe('.aether-history/config'), /bad filename/);
  assert.throws(() => safe('chapters/../.hidden/x'), /bad filename/);
  assert.throws(() => safe(''), /bad filename/);
  assert.throws(() => safe('   '), /bad filename/);
});

test('relName is project-relative and posix-style', () => {
  assert.equal(relName('/tmp/proj/chapters/intro.tex'), 'chapters/intro.tex');
});

const dict = new Set(['click', 'collapse', 'theorem', 'happy', 'stop', 'study', 'state', 'write']);
const known = (w) => isWord(w, dict, new Set());

test('spelling: inflections of a known stem are accepted', () => {
  // /usr/share/dict/words has almost no inflected forms, so without stemming
  // every one of these is a false positive.
  for (const w of ['clicking', 'clicked', 'clicks', 'collapses', 'happily',
                   'stopped', 'studies', 'statement', 'writer']) {
    assert.ok(known(w), `${w} should be accepted`);
  }
});

test('spelling: acronyms are skipped', () => {
  assert.ok(known('PDF'));
  assert.ok(known('HTML'));
});

test('spelling: genuine nonsense is still flagged', () => {
  for (const w of ['teh', 'flurbish', 'gribbet']) assert.ok(!known(w), `${w} should be flagged`);
});

test('spelling: the project dictionary wins', () => {
  assert.ok(isWord('flurbish', dict, new Set(['flurbish'])));
});

test('context: the document is sent on the first turn and skipped when unchanged', () => {
  const session = { session: null, docHash: null };
  const doc = 'the document body';

  // Turn 1: no session yet, so the document must go — but its hash is recorded,
  // or turn 2 would send it all over again.
  const first = buildPrompt({ mode: 'chat', prompt: 'hi', context: doc }, session);
  assert.match(first, /--- DOCUMENT ---/);

  session.session = 'abc';                       // the CLI returned a session id
  const second = buildPrompt({ mode: 'chat', prompt: 'again', context: doc }, session);
  assert.doesNotMatch(second, /--- DOCUMENT ---/);
  assert.match(second, /document unchanged/);

  const third = buildPrompt({ mode: 'chat', prompt: 'now', context: doc + ' more' }, session);
  assert.match(third, /--- DOCUMENT ---/, 'a changed document must be resent');

  const fourth = buildPrompt({ mode: 'chat', prompt: 'x', context: doc + ' more' }, session);
  assert.doesNotMatch(fourth, /--- DOCUMENT ---/);
});

test('context: edit mode carries the selection and never dedupes', () => {
  const p = buildPrompt({ mode: 'edit', prompt: 'fix', context: 'doc', selection: 'sel' });
  assert.match(p, /--- SELECTED ---\nsel/);
  assert.match(p, /ONLY the replacement LaTeX/);
});

test('version: content-addressed, stable, and sensitive to change', () => {
  assert.equal(version('abc'), version('abc'));
  assert.notEqual(version('abc'), version('abd'));
  assert.equal(version(''), version(undefined));
});

import { suggest, indexProject, renameLabel, rewritePaths, searchFiles } from '../server.js';

test('spelling: suggestions are one edit away first and keep capitalisation', () => {
  const d = new Set(['the', 'then', 'tea', 'theorem', 'separate']);
  assert.deepEqual(suggest('teh', d).slice(0, 2), ['the', 'tea']);
  assert.equal(suggest('Teh', d)[0], 'The');
  assert.ok(suggest('seperate', d).includes('separate'));
  assert.deepEqual(suggest('qqqqqq', d), []);
});

test('index: labels, refs, cites and bib entries, with comments ignored', () => {
  const ix = indexProject([
    { name: 'main.tex', text: [
      '\\section{Intro}\\label{sec:intro}',
      'See \\cref{sec:intro, fig:a} and \\citep[p.~3]{knuth84,lamport}.',
      '% \\cite{commented}',
      '\\begin{figure}', '\\caption{A {nice} plot}', '\\label{fig:a}', '\\end{figure}',
      '\\nocite{*}',
    ].join('\n') },
    { name: 'refs.bib', text: '@book{knuth84,\n  author = {Donald {E.} Knuth},\n  title = "The {\\TeX}book",\n  year = 1984\n}\n@comment{x}\n@article{unused, title={U}}' },
  ]);
  assert.deepEqual(ix.labels.map(l => [l.key, l.line]), [['sec:intro', 1], ['fig:a', 6]]);
  assert.equal(ix.labels[0].desc, 'section: Intro');
  assert.match(ix.labels[1].desc, /^caption: A nice plot/);
  assert.deepEqual(ix.refs.map(r => r.key), ['sec:intro', 'fig:a']);
  assert.deepEqual(ix.cites.map(c => c.key), ['knuth84', 'lamport']);
  assert.equal(ix.nociteAll, true);
  assert.deepEqual(ix.bib.map(b => b.key), ['knuth84', 'unused']);
  assert.equal(ix.bib[0].author, 'Donald E. Knuth');
  assert.equal(ix.bib[0].year, '1984');
  assert.equal(ix.bib[0].title, 'The TeXbook');
  assert.equal(ix.bib[1].line, 7);
});

test('labels: rename reaches definitions, ref lists and hyperref, nothing else', () => {
  const src = '\\label{a}\\ref{a} \\cref{b, a} \\eqref{ab} \\hyperref[a]{x} \\label{ab}';
  const r = renameLabel(src, 'a', 'z');
  assert.equal(r.text, '\\label{z}\\ref{z} \\cref{b, z} \\eqref{ab} \\hyperref[z]{x} \\label{ab}');
  assert.equal(r.count, 4);
});

test('paths: a move repoints input, include and graphics, with or without extension', () => {
  const src = '\\input{chapters/intro}\\include{./chapters/intro.tex}\\input{chapters/introduction}' +
    '\\includegraphics[width=1in]{fig.png}\\includegraphics{fig}\\bibliography{refs,other}';
  assert.equal(rewritePaths(src, 'chapters/intro.tex', 'ch/one.tex').text,
    '\\input{ch/one}\\include{ch/one.tex}\\input{chapters/introduction}' +
    '\\includegraphics[width=1in]{fig.png}\\includegraphics{fig}\\bibliography{refs,other}');
  assert.equal(rewritePaths(src, 'chapters', 'parts').count, 3, 'a folder move carries its contents');
  assert.match(rewritePaths(src, 'fig.png', 'img/fig.png').text, /\{img\/fig\.png\}.*\{img\/fig\}/);
  assert.match(rewritePaths(src, 'refs.bib', 'bib/refs.bib').text, /\\bibliography\{bib\/refs,other\}/);
});

test('search: literal, case-insensitive, one hit per line, capped', () => {
  const files = [{ name: 'a.tex', text: 'Alpha beta\nnothing\nALPHA alpha' }, { name: 'b.tex', text: 'alpha' }];
  assert.deepEqual(searchFiles(files, 'alpha').map(h => [h.file, h.line, h.col]),
    [['a.tex', 1, 0], ['a.tex', 3, 0], ['b.tex', 1, 0]]);
  assert.equal(searchFiles(files, 'a.p').length, 0, 'not a regex');
  assert.equal(searchFiles(files, 'alpha', 2).length, 2);
  assert.equal(searchFiles(files, '').length, 0);
});

import { wordStats } from '../server.js';

test('words: counted in compile order across \\input, split at the top heading level', () => {
  const s = wordStats([
    { name: 'main.tex', text: '\\documentclass{book}\npreamble words here\n\\begin{document}\n' +
      'Opening line.\n\\chapter{One}\none two three % not this\n\\input{ch/two}\n\\end{document}' },
    { name: 'ch/two.tex', text: '\\chapter{Two}\nfour five $x+y$ six\n\\section{Sub}\nseven' },
  ], 'main.tex');
  assert.equal(s.level, 'chapter');
  assert.deepEqual(s.parts.map(p => [p.title, p.file, p.line, p.words]), [
    ['(before the first heading)', 'main.tex', 1, 2],
    ['One', 'main.tex', 5, 3],
    ['Two', 'ch/two.tex', 1, 4],
  ]);
  assert.equal(s.total, 9);
});

/* ── Claude Code transcripts ─────────────────────────────────── */
import { parseTranscript } from '../server.js';

test('transcript: only the conversation survives, with wrappers stripped', () => {
  const line = (o) => JSON.stringify(o);
  const user = (content, extra = {}) => line({ type: 'user', message: { role: 'user', content }, ...extra });
  const bot = (content) => line({ type: 'assistant', message: { role: 'assistant', content } });
  const t = parseTranscript([
    line({ type: 'custom-title', customTitle: 'New session' }),
    line({ type: 'custom-title', customTitle: 'Intro pass' }),
    '{"type":"api-request","params":{}}', 'not json',
    user('RULES\n\n--- DOCUMENT ---\ndoc\n\n--- REQUEST ---\nTighten the intro'),
    bot([{ type: 'tool_use', name: 'Read', input: {} }]),
    user([{ type: 'tool_result', content: 'x' }]),
    bot([{ type: 'text', text: 'First.' }]), bot([{ type: 'text', text: 'Second.' }]),
    user('subagent', { isSidechain: true }), user('<local-command-stdout>x</local-command-stdout>'),
    user('<command-message>init</command-message>\n<command-name>/init</command-name>'),
  ].join('\n'));
  assert.equal(t.title, 'Intro pass');
  assert.deepEqual(t.turns.map(x => [x.role, x.text]), [
    ['user', 'Tighten the intro'], ['assistant', 'First.\n\nSecond.'], ['user', '/init']]);
});
