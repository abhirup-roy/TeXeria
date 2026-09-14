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
