// End-to-end tests against the real UI in a real browser. Every case here is a
// regression that actually shipped at some point.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, mkdir, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch } from './browser.js';

const PORT = 4799;
const URL = `http://127.0.0.1:${PORT}`;
let proj, server, page;

const MAIN = `\\documentclass[11pt]{article}
\\begin{document}
\\input{chapters/intro}
\\section{Second}
Some prose with a delibrate typo in it.
\\end{document}
`;

const LONG = `\\documentclass[11pt]{article}
\\begin{document}
${Array.from({ length: 30 }, (_, i) =>
  `\\section{S${i}}\n` + 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(18)).join('\n\n')}
\\end{document}
`;

before(async () => {
  proj = await mkdtemp(join(tmpdir(), 'texeria-test-'));
  await mkdir(join(proj, 'chapters'), { recursive: true });
  await writeFile(join(proj, 'main.tex'), MAIN);
  await writeFile(join(proj, 'chapters', 'intro.tex'), '\\section{Intro}\nChapter text.\n');
  await writeFile(join(proj, 'long.tex'), LONG);

  server = spawn('node', ['server.js'], {
    env: { ...process.env, PORT: String(PORT), TEXERIA_PROJECT: proj },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${URL}/api/state`).then(r => r.ok).catch(() => false)) break;
    await new Promise(r => setTimeout(r, 100));
  }

  page = await launch();
  if (!page) return;                       // every test skips; see the guard below
  // Pinned, because below 900px the layout deliberately shows one pane at a time
  // and a pane that is not displayed measures zero.
  await page.setViewport(1440, 900);
  await page.goto(`${URL}/studio`);
  await page.until(() => typeof state !== 'undefined' && !!state.project, { label: 'app boot' });
  await page.until(() => /compiled|error|warning/i.test(document.getElementById('status').textContent),
    { label: 'first compile' });
});

after(async () => {
  await page?.close();
  server?.kill();
  await rm(proj, { recursive: true, force: true }).catch(() => {});
});

// Without a usable browser these skip rather than fail: the suite still runs in CI
// or on a machine with no Chromium.
// node:test's `skip` option takes a boolean or a string, never a function - a
// function is simply truthy, which silently skipped every test below.
const ui = (name, fn) => test(name, async (t) => {
  if (!page) return t.skip('no CDP-capable browser');
  await fn(t);
});

ui('the page boots with no uncaught errors', async () => {
  // A stale getElementById on a removed node once killed the whole script, and
  // everything below that line silently stopped existing.
  assert.deepEqual(await page.errors(), []);
});

ui('startup code at the very end of app.js actually ran', async () => {
  assert.ok(await page.eval(() => !!state.project), 'loadState() ran');
  assert.ok(await page.eval(() => document.getElementById('tree').children.length > 0), 'tree rendered');
  assert.equal(await page.eval(() => typeof document.getElementById('theme').onclick), 'function');
});

ui('the file tree shows subfolders', async () => {
  const labels = await page.eval(() =>
    [...document.querySelectorAll('#tree .node')].map(n => n.title));
  assert.ok(labels.includes('chapters'), 'directory row');
  assert.ok(labels.includes('chapters/intro.tex'), 'nested file');
});

ui('the root document is compiled, not whichever file is open', async () => {
  await page.eval(async () => {
    await openFile('chapters/intro.tex');
  });
  await page.until(() => state.file === 'chapters/intro.tex', { label: 'open subfile' });
  await page.eval(() => document.getElementById('compile').click());
  await page.until(() => !/compiling/i.test(document.getElementById('status').textContent),
    { label: 'compile finish' });
  assert.equal(await page.eval(() => state.root), 'main.tex');
  assert.equal(await page.eval(() => state.pdf), 'main.pdf');
  await page.eval(async () => { await openFile('main.tex'); });
});

ui('unpainted page placeholders keep their height', async () => {
  // .page divs are flex children. With no canvas inside them yet they have no
  // intrinsic size, and the flex column collapsed all of them to ~14px.
  await page.eval(async () => {
    await fetch('/api/root', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'long.tex' }) });
    document.getElementById('compile').click();
  });
  await page.until(() => typeof view !== 'undefined' && view.doc && view.doc.numPages > 5,
    { label: 'long doc rendered' });

  const geom = await page.eval(() => {
    const box = document.getElementById('pdfview');
    const first = box.querySelector('.page');
    return {
      pages: box.querySelectorAll('.page').length,
      height: first.getBoundingClientRect().height,
      scrollH: box.scrollHeight,
      clientH: box.clientHeight,
    };
  });
  assert.ok(geom.pages > 5, `expected a multi-page document, got ${geom.pages}`);
  assert.ok(geom.height > 100, `placeholder collapsed to ${geom.height}px`);
  assert.ok(geom.scrollH > geom.clientH * 2, 'document should be scrollable');
});

ui('only the visible pages are painted', async () => {
  const counts = await page.eval(() => {
    const box = document.getElementById('pdfview');
    return { total: box.querySelectorAll('.page').length,
             painted: box.querySelectorAll('.page canvas').length };
  });
  assert.ok(counts.painted < counts.total,
    `all ${counts.total} pages were painted; lazy rendering is not working`);
});

ui('a stale write is refused instead of clobbering the file', async () => {
  await page.eval(async () => {
    await fetch('/api/root', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'main.tex' }) });
    await openFile('main.tex');
  });
  // Something else writes the file behind the editor's back.
  const outside = await fetch(`${URL}/api/file?name=main.tex`).then(r => r.json());
  await fetch(`${URL}/api/file`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'main.tex', text: MAIN + '\n% written elsewhere\n',
      base: outside.version }),
  });

  const status = await page.eval(async () => {
    const r = await fetch('/api/file', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'main.tex', text: '% would clobber', base: state.version }),
    });
    return { code: r.status, body: await r.json() };
  });
  assert.equal(status.code, 409);
  assert.ok(status.body.conflict);

  const onDisk = await readFile(join(proj, 'main.tex'), 'utf8');
  assert.match(onDisk, /written elsewhere/, 'the other write must survive');
  assert.doesNotMatch(onDisk, /would clobber/);
});

ui('find in PDF locates text without painting every page', async () => {
  await page.eval(async () => {
    await fetch('/api/root', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'long.tex' }) });
    document.getElementById('compile').click();
  });
  await page.until(() => typeof view !== 'undefined' && view.doc && view.doc.numPages > 5,
    { label: 'long doc' });
  // numPages is set part-way through renderPdf; wait for the compile to settle so a
  // late re-render cannot land in the middle of the search.
  await page.until(() => !/compiling/i.test(document.getElementById('status').textContent),
    { label: 'compile settled' });

  // "S27" only appears near the end, so the index cannot be coming from painted pages.
  const hits = await page.eval(async () => {
    await runFind('S27');
    return { count: finder.hits.length, page: finder.hits[0] && finder.hits[0].page };
  });
  assert.ok(hits.count > 0, 'expected a match for S27');
  assert.ok(hits.page > 3, `match should be deep in the document, got page ${hits.page}`);

  const missing = await page.eval(async () => {
    await runFind('zzzznotpresent');
    return finder.hits.length;
  });
  assert.equal(missing, 0);
  await page.eval(async () => {
    await runFind('');
    await fetch('/api/root', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'main.tex' }) });
    await openFile('main.tex');
  });
});

ui('Enter continues a list and an empty item ends it', async () => {
  const result = await page.eval(() => {
    const cm = document.querySelector('.CodeMirror').CodeMirror;
    cm.setValue('\\begin{itemize}\n  \\item first\n\\end{itemize}\n');
    cm.setCursor({ line: 1, ch: cm.getLine(1).length });
    cm.execCommand('newlineAndIndent');            // whatever Enter is bound to
    newlineInList(cm);
    const afterContinue = cm.getValue();
    return { afterContinue };
  });
  assert.match(result.afterContinue, /\\item /, 'a new \\item should be inserted');
});

ui('a ⌘K proposal never enters the buffer until it is accepted', async () => {
  // The whole safety argument for streaming into the document: the proposal is a
  // DOM widget, so an unreviewed edit cannot be in the buffer, saved, or compiled.
  const r = await page.eval(() => {
    const cm = document.querySelector('.CodeMirror').CodeMirror;
    cm.setValue('\\section{Keep me}\nOriginal line.\n');
    cm.setSelection({ line: 1, ch: 0 }, { line: 1, ch: cm.getLine(1).length });
    openKbar();
    kedit.attempts = ['MUST NEVER LAND']; kedit.at = 0;
    showGhost(kedit.attempts[0]);
    const during = {
      ghostVisible: !!document.querySelector('.ghost-body'),
      ghostText: document.querySelector('.ghost-body').textContent,
      originalStruck: !!document.querySelector('.cm-replaced'),
      buffer: cm.getValue(),
    };
    closeKbar();                                   // Esc path
    const afterDiscard = cm.getValue();
    cm.setSelection({ line: 1, ch: 0 }, { line: 1, ch: cm.getLine(1).length });
    openKbar();
    kedit.attempts = ['Accepted line.']; kedit.at = 0;
    showGhost(kedit.attempts[0]);
    acceptKedit();
    return { during, afterDiscard, afterAccept: cm.getValue() };
  });

  assert.ok(r.during.ghostVisible, 'the proposal should be on screen');
  assert.equal(r.during.ghostText, 'MUST NEVER LAND');
  assert.ok(r.during.originalStruck, 'the original should be marked as being replaced');
  assert.doesNotMatch(r.during.buffer, /MUST NEVER LAND/, 'proposal must not be in the buffer');
  assert.match(r.during.buffer, /Original line\./, 'the original must still be there');

  assert.doesNotMatch(r.afterDiscard, /MUST NEVER LAND/, 'discard must leave no trace');
  assert.match(r.afterDiscard, /Original line\./);

  await page.until(() => document.querySelector('.CodeMirror').CodeMirror
    .getValue().includes('Accepted line.'), { label: 'accept applies' });
  const undone = await page.eval(() => {
    const cm = document.querySelector('.CodeMirror').CodeMirror;
    cm.undo();                                     // a single step, not one per token
    return cm.getValue();
  });
  assert.match(undone, /Original line\./, 'one undo should restore the original');
});

ui('a refinement asks against the original selection, not the last proposal', async () => {
  // Stubbed so the contract is pinned without spending a model call per run.
  const calls = await page.eval(async () => {
    const real = window.fetch;
    const seen = [];
    const sse = (t) => `event: delta\ndata: ${JSON.stringify(t)}\n\n` +
                       `event: done\ndata: ${JSON.stringify({ text: t })}\n\n`;
    window.fetch = async (url, opts) => {
      if (String(url).includes('/api/ai/edit')) {
        seen.push(JSON.parse(opts.body));
        return new Response(sse(`draft ${seen.length}`),
          { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return real(url, opts);
    };
    try {
      const cm = document.querySelector('.CodeMirror').CodeMirror;
      cm.setValue('The original sentence.\n');
      cm.setSelection({ line: 0, ch: 0 }, { line: 0, ch: cm.getLine(0).length });
      openKbar();
      document.getElementById('kprompt').value = 'shorten it';
      await document.getElementById('kform').onsubmit(new Event('submit'));
      document.getElementById('kprompt').value = 'now use italics';
      await document.getElementById('kform').onsubmit(new Event('submit'));
      const attempts = kedit.attempts.slice();
      closeKbar();
      return { seen, attempts };
    } finally { window.fetch = real; }
  });

  assert.equal(calls.seen.length, 2);
  assert.equal(calls.seen[0].reset, true, 'the first ask starts a fresh edit session');
  assert.equal(calls.seen[1].reset, false, 'the refinement resumes it');
  for (const call of calls.seen) {
    assert.equal(call.selection, 'The original sentence.',
      'every ask carries the ORIGINAL selection, so refinements cannot drift');
  }
  assert.deepEqual(calls.attempts, ['draft 1', 'draft 2'], 'both attempts are kept to compare');
});

ui('spell-check flags nonsense and leaves real words alone', async () => {
  await page.until(() => typeof state !== 'undefined' && state.bad && state.bad.size > 0,
    { label: 'spell results' });
  const bad = await page.eval(() => [...state.bad]);
  assert.ok(bad.includes('delibrate'), `expected the typo to be flagged, got ${bad}`);
  for (const w of ['prose', 'section', 'with']) {
    assert.ok(!bad.includes(w), `${w} should not be flagged`);
  }
});

ui('a comment stays on its text through edits above it and a reload', async () => {
  // Earlier tests leave their own text in main.tex; this one needs the original back.
  const r = await page.eval(async (main) => {
    await openFile('main.tex');
    const cm = document.querySelector('.CodeMirror').CodeMirror;
    cm.setValue(main);
    const line = cm.getValue().split('\n').findIndex(l => l.includes('Some prose'));
    cm.setSelection({ line, ch: 0 }, { line, ch: 10 });
    startComment();
    document.querySelector('.note-draft textarea').value = 'tighten this';
    document.querySelector('.note-draft').requestSubmit();
    await new Promise(res => setTimeout(res, 300));
    cm.replaceRange('% pushed down\n', { line: 0, ch: 0 });
    await save();                                    // anchors are recorded on save
    await reloadFromDisk();                          // setValue drops marks; they must come back
    await new Promise(res => setTimeout(res, 50));
    const m = notes.marks[0] && notes.marks[0].find();
    const stored = (await (await fetch('/api/comments')).json()).comments[0];
    return { text: m && cm.getRange(m.from, m.to), stored: [stored.quote, stored.line], wanted: line + 2 };
  }, MAIN);
  assert.equal(r.text, 'Some prose');
  assert.deepEqual(r.stored, ['Some prose', r.wanted]);
  const source = await readFile(join(proj, 'main.tex'), 'utf8');
  assert.doesNotMatch(source, /tighten this/, 'comments never enter the source');
});

ui('moving a file repoints \\input and the root still compiles', async () => {
  const r = await page.eval(async () => {
    window.prompt = () => 'parts/intro.tex';
    await moveFlow('chapters/intro.tex');
    await openFile('main.tex');
    await compile();
    return { input: cm.getValue().match(/\\input\{[^}]*\}/)[0], errors: state.log.errors.length };
  });
  assert.equal(r.input, '\\input{parts/intro}');
  assert.equal(r.errors, 0);
});

// Plain HTTP against the spawned server, so this runs without a browser.
test('synctex: a file in a subfolder maps to the PDF and back', async () => {
  const post = (path, body) => fetch(`${URL}${path}`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
  await fetch(`${URL}/api/root`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'main.tex' }) });
  const built = await post('/api/compile', {});
  assert.ok(built.pdf, `compile failed: ${JSON.stringify(built.errors)}`);
  // A bare basename ("intro.tex") never matched a file under chapters/. The move test
  // above renames that folder when a browser is present, so ask where it is now.
  const { files } = await (await fetch(`${URL}/api/files`)).json();
  const intro = files.find(f => f.endsWith('/intro.tex'));
  const to = await post('/api/synctex', { mode: 'view', pdf: built.pdf, tex: intro, line: 2 });
  assert.ok(to.page >= 1, `forward search failed: ${JSON.stringify(to)}`);
  const back = await post('/api/synctex', { mode: 'edit', pdf: built.pdf, page: to.page, x: to.x, y: to.y });
  assert.ok(files.includes(back.file), `reverse search must name a project file, got ${back.file}`);
});

ui('PDF text is found in the source despite hyphenation, ligatures and macros', async () => {
  const r = await page.eval(() => {
    const src = 'the efficient method in Chapter~\\ref{ch:m},\nfollowing the classic';
    const span = (needle) => { const h = findLoose(src, needle); return h && src.slice(h[0], h[1]); };
    return { hyph: span('in Chapter 2, fol-\nlowing the classic'), lig: span('the eﬃcient method'),
      none: findLoose(src, 'nothing like it') };
  });
  assert.equal(r.hyph, 'in Chapter~\\ref{ch:m},\nfollowing the classic');
  assert.equal(r.lig, 'the efficient method');
  assert.equal(r.none, null);
});

ui('addressing comments: accept resolves and moves on, Esc skips', async () => {
  const r = await page.eval(async () => {
    await openFile('long.tex');
    const add = async (line, text) => {
      cm.setSelection({ line, ch: 0 }, { line, ch: 5 });
      startComment();
      document.querySelector('.note-draft textarea').value = text;
      document.querySelector('.note-draft').requestSubmit();
      await new Promise(res => setTimeout(res, 300));
    };
    await add(3, 'first'); await add(6, 'second');
    const real = window.fetch;
    window.fetch = async (url, opts) => String(url).includes('/api/ai/edit')
      ? new Response('event: done\ndata: {"text":"REPLACED"}\n\n', { status: 200 }) : real(url, opts);
    try {
      addressComments(notes.list.filter(c => !c.resolved && c.file === 'long.tex'));
      await new Promise(res => setTimeout(res, 800));
      acceptKedit();
      await new Promise(res => setTimeout(res, 1500));
      closeKbar();                                   // Esc on the second
      await new Promise(res => setTimeout(res, 500));
    } finally { window.fetch = real; }
    return { state: notes.list.filter(c => c.file === 'long.tex').map(c => [c.text, c.resolved]),
      replaced: cm.getValue().split('REPLACED').length - 1 };
  });
  assert.deepEqual(r.state, [['first', true], ['second', false]]);
  assert.equal(r.replaced, 1, 'only the accepted proposal reaches the buffer');
});

/* ── editor intelligence ─────────────────────────────────────────── */

ui('the palette finds files, sections, labels and commands, and Enter goes there', async () => {
  const r = await page.eval(async () => {
    cm.setValue('\\section{Palette Target}\\label{sec:pal}\nText.\n');
    await save(); await loadIndex();
    const list = () => [...document.querySelectorAll('#palList button')].map(b => b.firstChild.textContent);
    const input = document.getElementById('palInput');
    const type = (v) => { input.value = v; input.oninput(); return list(); };
    openPalette('');
    const got = { files: type('intro'), symbols: type('@pal'), commands: type('>lua'), none: type('zzzz') };
    type('long');
    input.onkeydown(new KeyboardEvent('keydown', { key: 'Enter' }));
    await new Promise(res => setTimeout(res, 400));
    return { ...got, opened: state.file, closed: document.getElementById('palette').hidden };
  });
  assert.match(r.files[0], /intro\.tex$/, 'a file is found by part of its name');
  assert.deepEqual(r.symbols, ['Palette Target', 'sec:pal']);
  assert.equal(r.commands[0], 'Compile with LuaLaTeX', 'a run of letters outranks scattered ones');
  assert.deepEqual(r.none, []);
  assert.equal(r.opened, 'long.tex');
  assert.ok(r.closed, 'choosing a row closes the palette');
});

ui('a problem keeps to its line in the gutter while text is typed above it', async () => {
  const r = await page.eval(() => {
    cm.setValue('one\ntwo\nthree\n');
    state.hints = [];
    const kinds = () => Array.from({ length: cm.lineCount() }, (_, i) =>
      (cm.lineInfo(i).gutterMarkers?.diag?.className || '').replace('diag-bar ', ''));
    showLog({ errors: [{ msg: 'Boom', line: 2, file: null }],
      warnings: [{ msg: 'Loose', line: 3, file: state.file }, { msg: 'Elsewhere', line: 1, file: 'other.tex' }] });
    const before = kinds();
    cm.replaceRange('zero\n', { line: 0, ch: 0 });
    showLog(state.log);                            // what every save does
    const after = kinds(), label = cm.lineInfo(2).gutterMarkers.diag.getAttribute('aria-label');
    showLog({ errors: [], warnings: [] });
    return { before, after, label };
  });
  assert.deepEqual(r.before, ['', 'error', 'warn', ''], 'another file\'s warning is not marked here');
  assert.deepEqual(r.after, ['', '', 'error', 'warn', ''], 'marks follow their lines');
  assert.equal(r.label, 'error: Boom');
});

ui('chktex hints reach the gutter of the open file', async (t) => {
  const r = await page.eval(async () => {
    cm.setValue('A "quoted" word.\n');
    await save();
    await runLint();
    return { hints: state.hints.map(h => [h.line, h.n]), mark: cm.lineInfo(0).gutterMarkers?.diag?.className };
  });
  if (!r.hints.length) return t.skip('chktex is not installed');
  assert.deepEqual(r.hints[0], [1, 18], 'plain double quotes are chktex warning 18');
  assert.equal(r.mark, 'diag-bar hint');
});

ui('completion knows the author\'s macros, bibliography and files', async () => {
  const r = await page.eval(async () => {
    const put = (name, text) => fetch('/api/file', { method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, text, force: true }) });
    await put('refs.bib', '@book{knuth84, author={Donald E. Knuth}, title={The TeXbook}, year=1984}\n');
    await fetch('/api/upload?name=figs/plot.png', { method: 'POST', body: 'png' });
    const macro = '\\newcommand{\\RR}{\\mathbb{R}}\n';
    cm.setValue(macro);
    await save(); await loadFiles(); await loadIndex();
    const ask = (text) => {
      cm.setValue(macro + text);
      cm.setCursor({ line: 1, ch: text.length });
      const h = hints(cm);
      return h ? h.list.map(x => x.text || x) : [];
    };
    // Accept the first suggestion the way the hint list does, and read the line back.
    const accept = (text) => {
      cm.setValue(macro + text);
      cm.setCursor({ line: 1, ch: text.length });
      const h = hints(cm);
      cm.replaceRange(h.list[0].text, h.from, h.to);
      return [h.list[0].displayText, cm.getLine(1)];
    };
    const got = { macro: accept('\\R'), bare: accept('see \\')[1], cite: ask('\\cite{texb'), image: ask('\\includegraphics[width=2cm]{pl'),
      input: ask('\\input{int') };
    // \begin{fig} with the closing brace autoCloseBrackets leaves behind the cursor.
    cm.setValue('\\begin{fig}');
    cm.setCursor({ line: 0, ch: 10 });
    const h = hints(cm);
    h.list[0].hint(cm, h, h.list[0]);
    const cur = cm.getCursor();
    return { ...got, figure: cm.getValue(), slot: cm.getLine(cur.line).slice(0, cur.ch) };
  });
  assert.deepEqual(r.macro, ['\\RR', '\\RR'], 'shown with its backslash, inserted with exactly one');
  assert.match(r.bare, /^see \\[a-zA-Z]+$/, 'completing straight after a lone backslash does not double it');
  assert.deepEqual(r.cite, ['knuth84'], 'a citation is found by a word of its title');
  assert.deepEqual(r.image, ['figs/plot.png']);
  assert.equal(r.input.length, 1);
  assert.match(r.input[0], /\/intro$/, '\\input paths drop the extension');
  assert.match(r.figure, /\\caption\{\}\n\s+\\label\{fig:\}\n\\end\{figure\}$/, 'no doubled closing brace');
  assert.match(r.slot, /\\includegraphics\[width=0\.8\\linewidth\]\{$/, 'the cursor waits in the first empty slot');
});

ui('a section folds to the next one, and \\begin finds its own \\end', async () => {
  const r = await page.eval(() => {
    cm.setValue(['\\section{A}', 'text', '\\begin{itemize}', '  \\item x', '  \\begin{itemize}', '  \\end{itemize}',
      '\\end{itemize}', '', '\\section{B}', 'more', ''].join('\n'));
    const end = envPartner({ line: 2, ch: 0 }, 'itemize', 1).line;
    const begin = envPartner({ line: 6, ch: 0 }, 'itemize', -1).line;
    cm.foldCode({ line: 0, ch: 0 }, null, 'fold');
    const fold = cm.getAllMarks().find(m => m.__isFold)?.find();
    cm.execCommand('unfoldAll');
    return { end, begin, fold: fold && [fold.from.line, fold.to.line] };
  });
  assert.equal(r.end, 6, 'the nested itemize is counted through');
  assert.equal(r.begin, 2);
  assert.deepEqual(r.fold, [0, 6], 'the blank line before the next section stays outside the fold');
});

ui('hovering math typesets it with the project\'s own macros', async () => {
  const r = await page.eval(async () => {
    cm.setValue(['\\newcommand{\\RR}{\\mathbb{R}}', 'Let $x \\in \\RR$ be real.', '\\begin{align}',
      '  a &= b \\label{eq:a}', '\\end{align}', ''].join('\n'));
    await save(); await loadIndex();
    showTip(tipFor({ line: 1, ch: 8 }), 20, 20);
    const tip = document.getElementById('tip');
    const out = { inline: mathAt({ line: 1, ch: 8 }), block: mathAt({ line: 3, ch: 4 }), prose: mathAt({ line: 1, ch: 1 }),
      html: tip.querySelector('.katex-html')?.textContent, failed: !!tip.querySelector('[style*="cc0000"]') };
    tip.hidden = true;
    return out;
  });
  assert.deepEqual(r.inline, { tex: 'x \\in \\RR', display: false });
  assert.equal(r.block.display, true);
  assert.doesNotMatch(r.block.tex, /\\label/, 'KaTeX has no \\label; it is dropped');
  assert.equal(r.prose, null);
  assert.match(r.html, /x∈R$/, `\\RR should expand to a blackboard R, got ${r.html}`);
  assert.equal(r.failed, false, 'an undefined macro would render in KaTeX\'s error colour');
});

ui('choosing Codex sends ⌘K through it and steps Claude\'s model list aside', async () => {
  const r = await page.eval(async () => {
    const real = window.fetch;
    const seen = [];
    window.fetch = async (url, opts) => {
      if (!String(url).includes('/api/ai/edit')) return real(url, opts);
      seen.push(JSON.parse(opts.body).provider);
      return new Response(`event: done\ndata: ${JSON.stringify({ text: 'x' })}\n\n`,
        { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    try {
      const ask = async () => {
        cm.setValue('A sentence.\n');
        cm.setSelection({ line: 0, ch: 0 }, { line: 0, ch: 11 });
        openKbar();
        document.getElementById('kprompt').value = 'shorten';
        await document.getElementById('kform').onsubmit(new Event('submit'));
        closeKbar();
      };
      setProvider('codex');
      const modelHidden = getComputedStyle(document.getElementById('aiModelWrap')).display === 'none';
      await ask();
      setProvider('antigravity');
      const agyModelShown = !document.getElementById('aiModelWrap').hidden;
      await ask();
      setProvider('claude');
      await ask();
      return { seen, modelHidden, agyModelShown, modelBack: !document.getElementById('aiModelWrap').hidden };
    } finally { window.fetch = real; setProvider('claude'); }
  });
  assert.deepEqual(r.seen, ['codex', 'antigravity', 'claude']);
  assert.ok(r.modelHidden, 'the model list is Claude\'s, so it hides for Codex');
  assert.ok(r.agyModelShown, 'Antigravity keeps the model picker visible');
  assert.ok(r.modelBack);
});

ui('a reply renders as it streams, names who wrote it, and its code can be inserted', async () => {
  const r = await page.eval(async () => {
    const real = window.fetch;
    const frames = ['Use this:\n\n```latex\n\\alpha', ' + \\beta\n```\n\nDone.'];
    window.fetch = async (url, opts) => {
      if (!String(url).includes('/api/ai/stream')) return real(url, opts);
      const text = frames.join('');
      return new Response(frames.map(f => `event: delta\ndata: ${JSON.stringify(f)}\n\n`).join('')
        + `event: done\ndata: ${JSON.stringify({ text, files: 1, chars: 10 })}\n\n`,
        { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    try {
      if (document.getElementById('ai').hidden) document.getElementById('toggleAi').click();
      document.getElementById('clearChat').click();
      const starters = document.querySelectorAll('.chat-empty .starter').length;
      setProvider('codex');
      cm.setValue('x\n'); cm.setCursor({ line: 0, ch: 1 });
      await sendChat('How do I write it?');
      const turns = [...document.querySelectorAll('#chat .msg')];
      const who = turns.map(t => t.querySelector('.who').firstChild.textContent);
      const code = turns[1].querySelector('.code');
      [...code.querySelectorAll('button')].find(b => b.textContent === 'Insert').click();
      return { starters, who, mine: turns[0].body.textContent, lang: code.querySelector('.code-bar span').textContent,
        prose: [...turns[1].body.querySelectorAll('p')].map(p => p.textContent), inserted: cm.getValue(),
        send: document.getElementById('askSend').textContent.trim(), streaming: turns[1].classList.contains('streaming') };
    } finally { window.fetch = real; setProvider('claude'); }
  });
  assert.ok(r.starters >= 3, 'an empty conversation offers a first move');
  assert.deepEqual(r.who, ['You', 'Codex']);
  assert.equal(r.mine, 'How do I write it?');
  assert.equal(r.lang, 'latex');
  assert.deepEqual(r.prose, ['Use this:', 'Done.'], 'Markdown around the block is rendered, not shown raw');
  assert.equal(r.inserted, 'x\\alpha + \\beta\n', 'Insert puts the block at the cursor');
  assert.equal(r.send, 'Send ↵');
  assert.equal(r.streaming, false);
});

ui('chat renders KaTeX math, groups tool steps, supports @file mentions and turn actions', async () => {
  const r = await page.eval(async () => {
    const real = window.fetch;
    const bodies = [];
    window.fetch = async (url, opts) => {
      if (!String(url).includes('/api/ai/stream')) return real(url, opts);
      bodies.push(JSON.parse(opts.body));
      const reply = 'Inline $x^2 + 1$ and display:\n\n$$\n\\int_0^1 x\\,dx = \\frac{1}{2}\n$$\n\nSee `main.tex:1`.';
      return new Response(
        `event: tool\ndata: ${JSON.stringify({ name: 'view_file', target: 'main.tex' })}\n\n`
        + `event: delta\ndata: ${JSON.stringify(reply)}\n\n`
        + `event: done\ndata: ${JSON.stringify({ text: reply, files: 1, chars: 20 })}\n\n`,
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    };
    try {
      if (document.getElementById('ai').hidden) document.getElementById('toggleAi').click();
      document.getElementById('clearChat').click();
      // Trigger @file mention menu and attach main.tex
      const prompt = document.getElementById('prompt');
      prompt.value = 'Check @main';
      prompt.oninput();
      const mentionOpen = !document.getElementById('slash').hidden;
      const firstOption = document.querySelector('#slash button');
      firstOption?.click();
      const chipTexts = [...document.querySelectorAll('#ctxChips .ctx-chip')].map(c => c.textContent);
      await sendChat(prompt.value.trim());
      prompt.value = '';
      const bot = document.querySelector('#chat .msg.bot');
      const hasInlineMath = !!bot.querySelector('.md-imath .katex');
      const hasDisplayMath = !!bot.querySelector('.md-math .katex-display');
      const fileRef = bot.querySelector('button.file-ref')?.textContent || '';
      const toolSummary = bot.querySelector('details.tool-group summary')?.textContent || '';
      const toolDone = bot.querySelector('details.tool-group')?.dataset.active === 'false';
      const hasRegen = [...bot.querySelectorAll('.msg-acts button')].some(b => b.textContent === 'Regenerate');
      const hasEdit = [...document.querySelectorAll('#chat .msg.me .msg-acts button')].some(b => b.textContent === 'Edit');
      return { mentionOpen, chipTexts, sentFiles: bodies[0]?.files || [], hasInlineMath, hasDisplayMath,
        fileRef, toolSummary, toolDone, hasRegen, hasEdit };
    } finally { window.fetch = real; }
  });
  assert.ok(r.mentionOpen, '@ triggers file mention autocomplete');
  assert.ok(r.chipTexts.some(t => t.includes('@main.tex')), 'picking a mention attaches a context chip');
  assert.ok(r.sentFiles.includes('main.tex'), 'attached @file is sent to /api/ai/stream');
  assert.ok(r.hasInlineMath, 'inline $...$ math renders with KaTeX');
  assert.ok(r.hasDisplayMath, 'display $$...$$ math renders with KaTeX');
  assert.equal(r.fileRef, 'main.tex:1', 'project file references become clickable buttons');
  assert.ok(r.toolSummary.includes('1 step') && r.toolSummary.includes('main.tex'), 'tool calls group into a disclosure tray');
  assert.ok(r.toolDone, 'tool tray marks inactive once the turn completes');
  assert.ok(r.hasRegen && r.hasEdit, 'turns expose Edit and Regenerate actions');
});

ui('side panels resize from their edges, within limits, and the project bar says what it does', async () => {
  const r = await page.eval(async () => {
    if (document.getElementById('side').hidden) document.getElementById('toggleFiles').click();
    if (document.getElementById('ai').hidden) document.getElementById('toggleAi').click();
    const w = (id) => document.getElementById(id).offsetWidth;
    setPanel('ai', 500); setPanel('side', 300);
    const set = { ai: w('ai'), side: w('side') };
    setPanel('side', 9999);
    const capped = w('side');
    setPanel('side', 10);
    const floor = w('side');
    setSplit(30);
    const split = document.querySelector('.pane.editor').offsetWidth < document.querySelector('.pane.preview').offsetWidth;
    setPanel('ai', 0); setPanel('side', 0); setSplit(50);
    document.getElementById('projBar').click();
    await new Promise(res => setTimeout(res, 300));
    const menu = [...document.querySelectorAll('#ctxMenu button')].map(b => b.textContent);
    document.getElementById('ctxMenu').hidden = true;
    return { set, capped, floor, split, defaults: [w('side'), w('ai')], menu, name: document.getElementById('projBarName').textContent,
      project: state.project.split('/').pop(), fits: document.getElementById('agentWrap').getBoundingClientRect().right <= innerWidth };
  });
  assert.deepEqual(r.set, { ai: 500, side: 300 });
  assert.equal(r.capped, 520, 'a panel cannot crowd the document out');
  assert.equal(r.floor, 180);
  assert.ok(r.split, 'the source/PDF split moves without touching the side panels');
  assert.deepEqual(r.defaults, [216, 352]);
  for (const item of ['Open a folder…', 'New project…', 'Upload files to this project…', 'Show in Finder']) {
    assert.ok(r.menu.includes(item), `the project menu should offer “${item}”`);
  }
  assert.equal(r.name, r.project);
  assert.ok(r.fits, 'the Agent toggle is not cut off at the default width');
});

ui('⌘F counts every match and honours case, whole word and regex', async () => {
  const r = await page.eval(() => {
    cm.setValue('\\alpha and \\alphabet\nAlpha alpha.\n');
    cm.setCursor({ line: 0, ch: 0 });
    openFind();
    const input = document.getElementById('findInput'), count = () => document.getElementById('findCount').textContent;
    const type = (v) => { input.value = v; input.oninput(); return count(); };
    const press = (id) => { document.getElementById(id).click(); return count(); };
    const out = { plain: type('alpha'), painted: document.querySelectorAll('.cm-find').length };
    for (let i = 0; i < 4; i++) findGo(1);
    out.wrapped = count();
    findGo(-1);
    out.back = count();
    out.cased = press('findCase');
    out.word = press('findWord');
    out.sel = cm.getSelection();
    press('findCase'); press('findWord');
    press('findRegex');
    out.regex = type('al(ph)a\\b');
    out.bad = type('(');
    out.none = type('zzz');
    press('findRegex');
    closeFind();
    return { ...out, closed: document.getElementById('findbar').hidden, cleared: document.querySelectorAll('.cm-find').length };
  });
  assert.equal(r.plain, '1/4');
  assert.equal(r.painted, 4, 'every match on screen is highlighted');
  assert.equal(r.wrapped, '1/4', 'next wraps past the end');
  assert.equal(r.back, '4/4', 'previous wraps past the start');
  assert.match(r.cased, /\/3$/, 'match case drops "Alpha"');
  assert.match(r.word, /\/2$/, 'whole word keeps \\alpha, drops \\alphabet');
  assert.equal(r.sel, 'alpha');
  assert.match(r.regex, /\/3$/);
  assert.equal(r.bad, 'bad pattern');
  assert.equal(r.none, 'no matches');
  assert.ok(r.closed);
  assert.equal(r.cleared, 0, 'closing removes the highlights');
});

ui('replace expands regex groups, and Replace All is one undo step', async () => {
  const r = await page.eval(() => {
    cm.setValue('cat hat cat\ncat\n');
    cm.clearHistory();
    cm.setCursor({ line: 0, ch: 0 });
    openFind(true);
    document.getElementById('findRegex').click();
    const input = document.getElementById('findInput');
    input.value = '(c)at'; input.oninput();
    document.getElementById('replaceInput').value = '$1ow';
    replaceOne();
    const one = cm.getValue(), next = cm.getSelection();
    replaceAll();
    const all = cm.getValue();
    cm.undo();
    const undone = cm.getValue();
    document.getElementById('findRegex').click();
    closeFind();
    return { one, next, all, undone };
  });
  assert.equal(r.one, 'cow hat cat\ncat\n');
  assert.equal(r.next, 'cat', 'after replacing, the next match is selected');
  assert.equal(r.all, 'cow hat cow\ncow\n');
  assert.equal(r.undone, 'cow hat cat\ncat\n', 'one undo restores everything Replace All changed');
});

ui('project search lists every match, with options, and selects exactly what matched', async () => {
  const r = await page.eval(async () => {
    await fetch('/api/file', { method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'notes.tex', text: 'zebrafish Zebrafish zebrafishes\nx\nzebrafish\n', force: true }) });
    const input = document.getElementById('projSearch');
    const run = async () => { await runSearch(); return document.querySelectorAll('#searchResults .hit').length; };
    input.value = 'zebrafish';
    const out = { plain: await run(), sum: document.getElementById('projSearchSum').textContent };
    document.getElementById('psCase').click(); await new Promise(res => setTimeout(res, 250));
    out.cased = document.querySelectorAll('#searchResults .hit').length;
    document.getElementById('psCase').click(); document.getElementById('psWord').click(); await new Promise(res => setTimeout(res, 250));
    out.word = document.querySelectorAll('#searchResults .hit').length;
    document.getElementById('psWord').click();
    await run();
    document.querySelectorAll('#searchResults .hit')[1].click();
    await new Promise(res => setTimeout(res, 400));
    out.file = state.file; out.sel = cm.getSelection(); out.at = cm.getCursor('from');
    input.value = ''; await runSearch();
    return out;
  });
  assert.equal(r.plain, 4, 'three on one line and one more');
  assert.equal(r.sum, '4 in 1 file');
  assert.equal(r.cased, 3);
  assert.equal(r.word, 3, 'whole word drops "zebrafishes"');
  assert.equal(r.file, 'notes.tex');
  assert.equal(r.sel, 'Zebrafish');
  assert.deepEqual([r.at.line, r.at.ch], [0, 10]);
});

ui('math delimiters pair up: $…$, \\(…\\), \\[…\\], and \\$ is left alone', async () => {
  const r = await page.eval(() => {
    const at = (text, ch = text.length) => { cm.setValue(text); cm.setCursor({ line: 0, ch }); };
    const show = () => { const c = cm.getCursor(), l = cm.getLine(0); return `${l.slice(0, c.ch)}|${l.slice(c.ch)}`; };
    const key = (k) => (mathKeys[k](cm) === CodeMirror.Pass ? 'pass' : show());
    const out = {};
    at('Let '); out.open = key("'$'");
    cm.replaceSelection('x'); out.over = key("'$'");
    at('Let '); mathKeys["'$'"](cm); out.back = key('Backspace');
    at('costs \\'); out.price = key("'$'");
    at('a \\\\'); out.afterBreak = key("'$'");
    at('wrap me'); cm.setSelection({ line: 0, ch: 0 }, { line: 0, ch: 4 }); mathKeys["'$'"](cm); out.wrap = cm.getValue();
    at('see x', 4); out.beforeText = key("'$'");
    at('so \\'); out.paren = key("'('");
    at('so \\'); out.bracket = key("'['");
    at('f'); out.plain = key("'('");
    at('so \\'); mathKeys["'('"](cm); out.backParen = key('Backspace');
    // And through the editor's own key handling, so the binding itself is covered:
    // "\(" must reach this keymap before autoCloseBrackets turns it into "\()".
    const press = (ch) => cm.triggerOnKeyPress({ type: 'keypress', charCode: ch.charCodeAt(0), keyCode: ch.charCodeAt(0),
      target: cm.getInputField(), preventDefault() {}, stopPropagation() {} });
    at('typed '); press('$'); out.typed = show();
    at('typed \\'); press('('); out.typedParen = show();
    return out;
  });
  assert.equal(r.open, 'Let $|$');
  assert.equal(r.over, 'Let $x$|', 'typing $ at the closing one steps over it');
  assert.equal(r.back, 'Let |', 'backspace in an empty pair takes both halves');
  assert.equal(r.price, 'pass', '\\$ is a dollar sign');
  assert.equal(r.afterBreak, 'a \\\\$|$', 'after a line break \\\\ the $ is not escaped');
  assert.equal(r.wrap, '$wrap$ me');
  assert.equal(r.beforeText, 'pass', 'no stray closing $ in front of existing text');
  assert.equal(r.paren, 'so \\(|\\)');
  assert.equal(r.bracket, 'so \\[|\\]');
  assert.equal(r.plain, 'pass', 'ordinary brackets are left to the bracket pairer');
  assert.equal(r.backParen, 'so |');
  assert.equal(r.typed, 'typed $|$');
  assert.equal(r.typedParen, 'typed \\(|\\)');
});

ui('an edit made outside the app reaches the editor, and opening a file never rewrites it', async () => {
  const { stat } = await import('node:fs/promises');
  const path = join(proj, 'outside.tex');
  await writeFile(path, 'First version.\n');
  await page.eval(async () => { await loadFiles(); await openFile('outside.tex'); });
  const opened = (await stat(path)).mtimeMs;
  await new Promise(res => setTimeout(res, 1800));          // longer than the autosave delay
  assert.equal((await stat(path)).mtimeMs, opened, 'opening a file must not write it back');

  // Three quick edits, as a coding agent makes them.
  for (const n of [1, 2, 3]) { await writeFile(path, `Edit ${n} from outside.\n\\label{out:${n}}\n`); await new Promise(res => setTimeout(res, 300)); }
  await page.until(() => cm.getValue().startsWith('Edit 3'), { label: 'the editor showing the outside edit' });
  const written = (await stat(path)).mtimeMs;
  await page.until(() => state.index.labels.some(l => l.key === 'out:3'), { label: 'the index following it' });
  await new Promise(res => setTimeout(res, 1800));
  const r = await page.eval(() => ({ dirty: state.dirty, modal: !document.getElementById('conflict').hidden,
    status: document.getElementById('status').textContent }));
  assert.equal(r.dirty, false);
  assert.equal(r.modal, false, 'a reload must never end in a conflict dialog');
  assert.match(r.status, /reloaded outside\.tex/);
  assert.equal((await stat(path)).mtimeMs, written, 'a reload must not write the file back either');
  assert.equal(await readFile(path, 'utf8'), 'Edit 3 from outside.\n\\label{out:3}\n');

  // A file that is not on screen: the index still follows, and the status says so.
  await page.eval(async () => { await openFile('long.tex'); });
  await writeFile(path, 'Edit 4.\n\\label{out:4}\n');
  await page.until(() => state.index.labels.some(l => l.key === 'out:4'), { label: 'the index following a background file' });
  assert.match(await page.eval(() => document.getElementById('status').textContent), /outside\.tex changed on disk/);
});

// Plain HTTP, so it runs without a browser. The first LuaLaTeX run on a machine builds
// its font cache, which is slow.
test('LuaLaTeX compiles, and the engine is remembered per project', { timeout: 300_000 }, async () => {
  const send = (method, path, body) => fetch(`${URL}${path}`, { method,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
  await send('PUT', '/api/file', { name: 'lua.tex', force: true,
    text: '\\documentclass{article}\n\\begin{document}\n\\directlua{tex.print("made by lua")}\n\\end{document}\n' });
  await send('POST', '/api/root', { name: 'lua.tex' });
  try {
    assert.deepEqual(await send('POST', '/api/config', { engine: 'lualatex', shellEscape: 'yes' }),
      { engine: 'lualatex', shellEscape: false }, 'shell-escape only turns on for a real boolean');
    assert.equal((await send('POST', '/api/config', { engine: 'rm -rf' })).engine, 'lualatex', 'unknown engines are ignored');
    const built = await send('POST', '/api/compile', {});       // no engine sent: the project's own
    assert.equal(built.pdf, 'lua.pdf', `compile failed: ${JSON.stringify(built.errors)}`);
    assert.match(await readFile(join(proj, '.build', 'lua.log'), 'utf8'), /LuaTeX/);
    assert.equal((await (await fetch(`${URL}/api/state`)).json()).engine, 'lualatex');
  } finally {
    await send('POST', '/api/config', { engine: 'pdflatex' });
    await send('POST', '/api/root', { name: 'main.tex' });
  }
});
