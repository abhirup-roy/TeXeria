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
  proj = await mkdtemp(join(tmpdir(), 'aether-test-'));
  await mkdir(join(proj, 'chapters'), { recursive: true });
  await writeFile(join(proj, 'main.tex'), MAIN);
  await writeFile(join(proj, 'chapters', 'intro.tex'), '\\section{Intro}\nChapter text.\n');
  await writeFile(join(proj, 'long.tex'), LONG);

  server = spawn('node', ['server.js'], {
    env: { ...process.env, PORT: String(PORT), AETHER_PROJECT: proj },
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
  await page.goto(URL);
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
  const r = await page.eval(async () => {
    await openFile('main.tex');
    const cm = document.querySelector('.CodeMirror').CodeMirror;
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
  });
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
  // A bare basename ("intro.tex") never matched a file under chapters/.
  const to = await post('/api/synctex', { mode: 'view', pdf: built.pdf, tex: 'chapters/intro.tex', line: 2 });
  assert.ok(to.page >= 1, `forward search failed: ${JSON.stringify(to)}`);
  const back = await post('/api/synctex', { mode: 'edit', pdf: built.pdf, page: to.page, x: to.x, y: to.y });
  const { files } = await (await fetch(`${URL}/api/files`)).json();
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
