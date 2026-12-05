// Unit tests for the server's pure logic. `node --test tests/`
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLIS, parseAgyModels, parseLog, parseChktex, findMacros, safe, relName, isWord, buildPrompt, version, setWork } from '../server.js';

setWork('/tmp/proj');

test('parseLog: file:line errors (latexmk -file-line-error)', () => {
  const r = parseLog('./chapters/intro.tex:3: Undefined control sequence.');
  // The whole project-relative path: a bare "intro.tex" cannot be opened from the root.
  assert.deepEqual(r.errors, [{ msg: 'Undefined control sequence.', line: 3, file: 'chapters/intro.tex' }]);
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

test('parseLog: warnings carry the file and line they belong to', () => {
  const r = parseLog([
    '(./main.tex', '(/usr/local/texlive/texmf-dist/tex/latex/base/article.cls', ')',
    "LaTeX Warning: Reference `nope' on page 1 undefined on input line 4.", '',
    '(./chapters/intro.tex',
    'Overfull \\hbox (618.3pt too wide) in paragraph at lines 2--6',
    '[]\\OT1/cmr/m/n/10 some text (with an unbalanced paren', '',
    'Package natbib Warning: Citation `x\' on page 1 undefined', '(natbib)                on input line 9.',
    ')', 'Underfull \\vbox (badness 10000) has occurred while \\output is active', '',
  ].join('\n'));
  assert.deepEqual(r.warnings, [
    { msg: "Reference `nope' on page 1 undefined on input line 4.", line: 4, file: 'main.tex' },
    { msg: 'Overfull \\hbox (618.3pt too wide)', line: 2, file: 'chapters/intro.tex', box: true },
    { msg: "Citation `x' on page 1 undefined on input line 9.", line: 9, file: 'chapters/intro.tex' },
    { msg: 'Underfull \\vbox (badness 10000)', line: null, file: 'main.tex', box: true },
  ]);
});

test('parseChktex: one finding per line, colons in the message kept', () => {
  assert.deepEqual(parseChktex("4:11:2:Non-breaking space (`~') should have been used.\nnoise\n9:1:18:Use either `` or '': not \".\n"), [
    { line: 4, col: 11, n: 2, msg: "Non-breaking space (`~') should have been used." },
    { line: 9, col: 1, n: 18, msg: "Use either `` or '': not \"." },
  ]);
});

test('findMacros: definitions with their bodies, commented ones ignored', () => {
  const m = findMacros([
    '\\newcommand{\\RR}{\\mathbb{R}}', '% \\newcommand{\\gone}{x}',
    '\\newcommand\\norm[1]{\\left\\lVert #1 \\right\\rVert}',
    '\\DeclareMathOperator*{\\argmax}{arg\\,max}', '\\def\\half{\\frac{1}{2}}',
    '\\renewcommand{\\vec}[1]{\\mathbf{#1}}',
  ].join('\n'));
  assert.deepEqual(m.map(x => [x.name, x.line, x.body]), [
    ['RR', 1, '\\mathbb{R}'], ['norm', 3, '\\left\\lVert #1 \\right\\rVert'],
    ['argmax', 4, '\\operatorname*{arg\\,max}'], ['half', 5, '\\frac{1}{2}'], ['vec', 6, '\\mathbf{#1}'],
  ]);
});

test('codex: sandboxed argv, and its JSON events become ours', () => {
  const ask = CLIS.codex.args({ prompt: 'hi', session: null, agent: false });
  assert.deepEqual(ask.slice(0, 1), ['exec']);
  assert.ok(ask.includes('sandbox_mode="read-only"') && ask.includes('--ignore-user-config') && ask.includes('web_search="disabled"'));
  assert.deepEqual(ask.slice(-2), ['--', 'hi'], 'the prompt can never be read as a flag');
  const agent = CLIS.codex.args({ prompt: 'hi', session: 'abc', agent: true });
  assert.deepEqual(agent.slice(0, 3), ['exec', 'resume', 'abc']);
  assert.ok(agent.includes('sandbox_mode="workspace-write"'));

  const seen = [];
  const h = { usage: {}, session: (id) => seen.push(['session', id]), delta: (t, gap) => seen.push(['delta', t, gap]),
    tool: (n, t) => seen.push(['tool', n, t]), fail: (m) => seen.push(['fail', m]), whole: () => {} };
  for (const line of [
    '{"type":"thread.started","thread_id":"t1"}',
    '{"type":"item.completed","item":{"type":"error","message":"a config deprecation, not a failure"}}',
    '{"type":"item.started","item":{"type":"command_execution","command":"/bin/zsh -lc ls"}}',
    '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}',
    '{"type":"turn.failed","error":{"message":"quota"}}',
  ]) CLIS.codex.read(JSON.parse(line), h);
  assert.deepEqual(seen, [['session', 't1'], ['tool', 'Shell', 'ls'], ['delta', 'done', '\n\n'], ['fail', 'quota']]);
});

test('antigravity: sandboxed argv, model/resume, and stream-json events', () => {
  const ask = CLIS.antigravity.args({ prompt: '--- hi', session: null, model: null, agent: false });
  assert.equal(ask[0], '--print=--- hi', 'a prompt starting with - is never parsed as a flag');
  assert.ok(ask.includes('--sandbox') && ask.includes('--disable-slash-commands'));
  assert.ok(!ask.includes('--mode'));
  const askSettings = JSON.parse(ask[ask.indexOf('--settings') + 1]);
  assert.ok(askSettings.permissions.deny.includes('write_file(*)'));
  assert.ok(askSettings.permissions.deny.includes('command(*)'));

  const agent = CLIS.antigravity.args({ prompt: 'edit', session: 'conv-1', model: 'gemini-4-neon-medium', effort: 'high', agent: true });
  assert.ok(agent.includes('--mode') && agent[agent.indexOf('--mode') + 1] === 'accept-edits');
  assert.equal(agent[agent.indexOf('--model') + 1], 'gemini-4-neon-medium');
  assert.equal(agent[agent.indexOf('--effort') + 1], 'high');
  assert.equal(agent[agent.indexOf('--resume') + 1], 'conv-1');
  const agentSettings = JSON.parse(agent[agent.indexOf('--settings') + 1]);
  assert.ok(!agentSettings.permissions.deny.includes('write_file(*)'));
  assert.ok(agentSettings.permissions.deny.includes('command(*)'));

  const seen = [];
  const h = {
    usage: {},
    session: (id) => seen.push(['session', id]),
    delta: (t) => seen.push(['delta', t]),
    tool: (n, t) => seen.push(['tool', n, t]),
    fail: (m) => seen.push(['fail', m]),
    whole: (t) => seen.push(['whole', t]),
  };
  for (const line of [
    '{"event":"init","conversation_id":"c1","init":{"model":"gemini-4-neon-medium"}}',
    '{"event":"step_update","step_update":{"conversation_id":"c1","step_type":"tool","state":"ACTIVE","tool_name":"replace_file_content","tool_info":{"parameters":{"TargetFile":"/tmp/proj/main.tex"}}}}',
    '{"event":"step_update","step_update":{"conversation_id":"c1","step_type":"agent_response","state":"ACTIVE","text_delta":"hello"}}',
    '{"event":"result","result":{"conversation_id":"c1","status":"SUCCESS","response":"hello","num_turns":2}}',
    '{"event":"result","result":{"conversation_id":"c1","status":"ERROR","error":"quota exceeded"}}',
  ]) CLIS.antigravity.read(JSON.parse(line), h);
  assert.equal(h.usage.model, 'gemini-4-neon-medium');
  assert.equal(h.usage.turns, 2);
  assert.deepEqual(seen, [
    ['session', 'c1'],
    ['session', 'c1'],
    ['tool', 'replace_file_content', '/tmp/proj/main.tex'],
    ['session', 'c1'],
    ['delta', 'hello'],
    ['session', 'c1'],
    ['whole', 'hello'],
    ['session', 'c1'],
    ['fail', 'quota exceeded'],
  ]);
});

test('parseAgyModels: parses both tab-delimited piped and spinner-prefixed TTY output', () => {
  const piped = 'gemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-medium\tClaude Opus 5.5 (Medium)\n';
  assert.deepEqual(parseAgyModels(piped), [
    { alias: '', id: 'default' },
    { alias: 'gemini-4-neon-high', id: 'Gemini 4 Neon (High)' },
    { alias: 'claude-opus-5-5-medium', id: 'Claude Opus 5.5 (Medium)' },
  ]);
  const tty = '\r⠋ Fetching available models...\rgemini-4-neon-high             Gemini 4 Neon (High)\nclaude-opus-5-5-medium         Claude Opus 5.5 (Medium)\n';
  assert.deepEqual(parseAgyModels(tty), [
    { alias: '', id: 'default' },
    { alias: 'gemini-4-neon-high', id: 'Gemini 4 Neon (High)' },
    { alias: 'claude-opus-5-5-medium', id: 'Claude Opus 5.5 (Medium)' },
  ]);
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
  assert.throws(() => safe('.texeria-history/config'), /bad filename/);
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

test('search: every match with its line and column, across lines and files, capped', () => {
  const files = [{ name: 'a.tex', text: 'Alpha beta alpha\nnothing\n\nALPHA' }, { name: 'b.tex', text: 'x\nalpha' }];
  assert.deepEqual(searchFiles(files, /alpha/gi).map(h => [h.file, h.line, h.col, h.len]),
    [['a.tex', 1, 0, 5], ['a.tex', 1, 11, 5], ['a.tex', 4, 0, 5], ['b.tex', 2, 0, 5]]);
  assert.deepEqual(searchFiles(files, /alpha/g).map(h => [h.file, h.line]), [['a.tex', 1], ['b.tex', 2]], 'case is honoured');
  assert.equal(searchFiles(files, /alpha/gi, 3).length, 3);
  assert.equal(searchFiles(files, new RegExp('', 'g')).length, 0);
  assert.equal(searchFiles(files, /x*/g).length, 1, 'empty matches are skipped, not looped on');
  // A long line is shown as a window around the match, and `at` finds the match in it.
  const [h] = searchFiles([{ name: 'c.tex', text: `${'z'.repeat(300)}needle${'z'.repeat(300)}` }], /needle/g);
  assert.equal(h.col, 300);
  assert.equal(h.text.slice(h.at, h.at + h.len), 'needle');
  assert.ok(h.text.length <= 200);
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

/* ── SOTA editorial helpers ──────────────────────────────────── */
import {
  formatTex, alignLatexTable, csvToBooktabs, imageDimensions,
  parseBibIdentifier, makeBibKey, formatCrossrefBibtex, parseArxivAtom,
  academicLint, stripTexComments, pruneBibEntries,
} from '../server.js';

test('formatTex: indents environments, preserves verbatim, aligns tables', () => {
  const src = [
    '\\begin{document}',
    '\\begin{itemize}',
    '\\item One',
    '\\begin{tabular}{ll}',
    'A & 1 \\\\',
    'Longer & 22 \\\\',
    '\\end{tabular}',
    '\\end{itemize}',
    '\\begin{verbatim}',
    '  raw   spacing',
    '\\end{verbatim}',
    '\\end{document}',
  ].join('\n');
  const out = formatTex(src);
  assert.ok(out.includes('  \\item One'));
  assert.ok(out.includes('    A      & 1 \\\\'));
  assert.ok(out.includes('    Longer & 22 \\\\'));
  assert.ok(out.includes('  raw   spacing'));
});

test('formatTex: indents display math, spaces sections and document boundaries, and is idempotent', () => {
  const src = [
    '',
    '\\documentclass{article}',
    '\\usepackage{amsmath}',
    '\\begin{document}',
    '\\section{Intro}',
    'First paragraph.',
    '\\subsection{Details}',
    '\\[',
    'E = mc^2',
    '\\]',
    '% comment stays attached',
    '\\section{Next}',
    'Done.',
    '\\end{document}',
  ].join('\n');
  const out = formatTex(src);
  assert.ok(out.startsWith('\\documentclass{article}'), 'strips leading blank lines');
  assert.ok(out.includes('\\usepackage{amsmath}\n\n\\begin{document}'), 'blank line before \\begin{document}');
  assert.ok(out.includes('First paragraph.\n\n\\subsection{Details}'), 'blank line before section heading');
  assert.ok(out.includes('\\[\n  E = mc^2\n\\]'), 'indents multi-line display math');
  assert.ok(out.includes('% comment stays attached\n\\section{Next}'), 'keeps comment attached to heading');
  assert.ok(out.includes('Done.\n\n\\end{document}'), 'blank line before \\end{document}');
  assert.equal(formatTex(out), out, 'formatting is idempotent');
});

test('csvToBooktabs: converts TSV/CSV to booktabs table with numeric alignment', () => {
  const tbl = csvToBooktabs('Method\tScore\nOurs_1\t98.5%\nBase\t91.2%');
  assert.ok(tbl.includes('\\begin{tabular}{lr}'));
  assert.ok(tbl.includes('\\toprule'));
  assert.ok(tbl.includes('Ours\\_1'));
  assert.ok(tbl.includes('98.5\\%'));
  assert.ok(tbl.includes('\\bottomrule'));
});

test('citations: identifier parsing, key generation, Crossref & arXiv formatting', () => {
  assert.deepEqual(parseBibIdentifier('https://doi.org/10.1145/3292500.3330701'), { kind: 'doi', id: '10.1145/3292500.3330701' });
  assert.deepEqual(parseBibIdentifier('https://arxiv.org/abs/1706.03762v5'), { kind: 'arxiv', id: '1706.03762v5' });
  assert.deepEqual(parseBibIdentifier('arXiv:2401.12345'), { kind: 'arxiv', id: '2401.12345' });
  assert.equal(makeBibKey('Vaswani, Ashish and Shazeer, Noam', '2017', 'Attention Is All You Need'), 'vaswani2017attention');

  const cr = formatCrossrefBibtex({
    type: 'proceedings-article',
    author: [{ family: 'Vaswani', given: 'Ashish' }],
    title: ['Attention Is All You Need'],
    'container-title': ['NeurIPS'],
    issued: { 'date-parts': [[2017]] },
    DOI: '10.5555/3295222.3295349',
  });
  assert.equal(cr.key, 'vaswani2017attention');
  assert.ok(cr.bibtex.startsWith('@inproceedings{vaswani2017attention,'));
  assert.ok(cr.bibtex.includes('doi       = {10.5555/3295222.3295349}'));

  const ax = parseArxivAtom('<entry><title>Test Paper</title><author><name>Jane Doe</name></author><published>2025-02-01T00:00:00Z</published><arxiv:primary_category term="cs.CL"/></entry>', '2502.00001v1');
  assert.equal(ax.key, 'doe2025test');
  assert.ok(ax.bibtex.includes('eprint        = {2502.00001}'));
});

test('academicLint: catches TODOs, mixed ref styles, undefined acronyms, unused floats, minted', () => {
  const files = [{
    name: 'main.tex',
    text: [
      '\\usepackage{minted}',
      '% TODO: finish proof',
      'See Figure~\\ref{fig:a} and Fig.~\\ref{fig:a}.',
      'We evaluate RLHF here and RLHF again.',
      '\\label{fig:a}\\label{fig:orphan}',
    ].join('\n'),
  }];
  const idx = indexProject(files);
  const issues = academicLint(files, idx);
  const kinds = new Set(issues.map(i => i.kind));
  assert.ok(kinds.has('todo'));
  assert.ok(kinds.has('arxiv'));
  assert.ok(kinds.has('notation'));
  assert.ok(kinds.has('acronym'));
  assert.ok(kinds.has('unused_label'));
});

test('submission helpers: stripTexComments and pruneBibEntries', () => {
  const stripped = stripTexComments('Hello % comment\n100\\% real\n% full comment\n\\begin{verbatim}\n% keep\n\\end{verbatim}');
  assert.equal(stripped, 'Hello\n100\\% real\n\\begin{verbatim}\n% keep\n\\end{verbatim}');

  const bib = '@string{j = {Journal}}\n@article{used, title={A}}\n@article{unused, title={B}}\n';
  const pruned = pruneBibEntries(bib, new Set(['used']));
  assert.ok(pruned.includes('@string{j'));
  assert.ok(pruned.includes('@article{used'));
  assert.ok(!pruned.includes('@article{unused'));
});

test('imageDimensions: reads PNG and SVG dimensions without dependencies', () => {
  const png = Buffer.alloc(24);
  png.write('PNG', 1, 'ascii');
  png.writeUInt32BE(1280, 16);
  png.writeUInt32BE(720, 20);
  assert.deepEqual(imageDimensions(png, '.png'), { width: 1280, height: 720 });

  const svg = Buffer.from('<svg viewBox="0 0 640 480"></svg>');
  assert.deepEqual(imageDimensions(svg, '.svg'), { width: 640, height: 480 });
});
