# Aether

A local LaTeX editor. Overleaf's workflow, your machine, your Claude subscription.

```bash
node server.js          # → http://localhost:4711
node --test tests/      # unit tests + real-browser UI tests
./desktop/bundle.sh     # → Aether.app (macOS) or dist/ (Linux, Windows)
```

Requires: Node 18+, MacTeX/TeX Live (`latexmk`), and the `claude` CLI on `$PATH`.
The desktop bundle additionally needs a Rust toolchain to build, but not to run.

`Aether.app` starts the server itself and closes it on quit. If a server is already
running on 4711 it attaches to that one instead, and leaves it running when you quit —
so an app window and a terminal session can coexist.

## What it does

**Projects**
- Open any folder with `.tex` files in it — click the project name in the top left.
  Recent projects are remembered in `~/.aether.json`.
- Each project has a **root document**: the file that actually gets compiled, however
  many files you split across. Auto-detected from `\documentclass`, overridable with
  the `⌂` button, stored in the project's own `.aether.json`.
- `\input{}` / `\include{}` work properly: compiling from a sub-file still builds the
  root, errors are reported against the file they really occurred in, and clicking
  one opens that file.

**Not losing work**
- Reads return a content hash and writes must quote it. If the file changed underneath
  — another window, an external editor — the write is refused and you are offered both
  versions rather than one silently winning. A snapshot is taken before any overwrite.
- An external edit to the open file reloads it automatically when you have no unsaved
  changes, and warns you when you do.

**History**
- Every project gets a version history, stored in its own `--git-dir`
  (`.aether-history/`). A project that is already a git repo keeps its own history
  untouched, and no nested repository is created.
- Snapshots are taken on every compile and on both sides of every AI edit.
- The **History** tab lists revisions for the open file; click one for a colour-coded
  diff and a restore button. Restoring snapshots first, so it too can be undone.

**Editing**
- Spell-check as you type, ignoring commands, their braced arguments, math and
  comments. Right-click a flagged word to add it to the project dictionary.
- Autocomplete as you type: `\begin{` completes environments *and writes the matching
  `\end{}`*, `\ref{` offers your own `\label{}`s, `\cite{` offers keys from any `.bib`
  in the workspace, `\` offers ~100 common commands. `Ctrl+Space` forces it open.
- Outline dropdown jumps to any `\section`; live word count ignores preamble, math and macros.
- `⌘B` toggles the file tree. Subfolders work — `chapters/`, `figures/` and so on —
  and creating `chapters/intro.tex` creates the folder.
- Paste an image straight into the editor — it uploads and inserts a full `figure` block.
- `⌘F` find, `⌘⌥F` replace, `⌘G` next, `⌘L` go to line. With the preview focused,
  `⌘F` searches the PDF instead — the index comes from the text content, so a hit on
  page 90 is found without rendering the 89 pages before it.
- `Enter` inside a list writes the next `\item`; on an empty one it ends the list.
- Autosave at 1.2s idle.

**Compiling**
- `⌘S` to compile, or tick **auto** to recompile 2.5s after you stop typing.
- The PDF pane keeps your scroll position across recompiles, and only paints the pages
  you can actually see, so a long document stays responsive.
- PDF text is selectable, copyable and searchable.
- Errors from the TeX log land in a click-to-jump bar and highlight the offending line.
  Each one gets a **Fix** button that sends it to Claude and routes the answer through
  the same preview as `⌘K`.
- Compiles are serialised, so two open tabs can't corrupt each other's aux files.
- pdfLaTeX or XeLaTeX; zoom and fit-width; dark/light.

**SyncTeX**
- Click anywhere in the PDF → the cursor jumps to that source line.
- `⌘⇧↵` → the PDF scrolls to your cursor and flashes the spot.

**Claude**
- `⌘K` edits the selection in place. A prompt strip opens above it; the replacement
  streams in below as a **proposal**, while your original stays put and dims. The
  proposal is a widget, never buffer text — nothing unreviewed is ever in your
  document, saved, or compiled. `↵` accepts as one edit (so `⌘Z` reverts it whole),
  `Esc` leaves no trace.
- Type again to refine: "shorter", "keep my notation". Each refinement re-asks
  against your **original** selection rather than the last proposal, so it cannot
  drift. `⌥↑`/`⌥↓` compares attempts; `↵` accepts whichever is showing.
- `✦` opens a chat panel. The assistant sees the **whole project** — the root document
  and everything it `\input`s — plus the last compile's errors, so "why won't this
  build" is answerable without copy-paste. Replies stream token by token and the
  conversation continues across turns.
- Only files that actually changed are resent, so a follow-up costs a fraction of the
  first message (typically ~1100 characters down to ~260). The assistant header shows
  what each message actually sent and what the dedupe skipped.
- Conversations persist per project in `.aether-chat.json` and come back on reload,
  Claude's own session included, so a follow-up still follows up after a restart. Code blocks
  get an *Insert at cursor* button. **clear** starts a fresh conversation, as does
  switching project.

`.tex` files live in `workspace/`. Build output goes to `workspace/.build/`.

## Files

| | |
|---|---|
| `server.js` | Whole backend. Zero dependencies — `node:http`, `latexmk`, `claude -p`. |
| `public/app.js` | Whole frontend. No framework, no build step. |
| `public/style.css` | Theme tokens at the top; change `--accent` to restyle. |
| `public/vendor/` | CodeMirror 5 and pdf.js, vendored so it all works offline. |
| `desktop/` | ~70 lines of Rust (tao + wry) wrapping it in a native window. |
| `DESIGN.md` | The visual system — tokens, type registers, and the rules the UI is built on. |
| `tests/` | `node:test`. The browser harness drives real headless Chromium over CDP using Node's built-in WebSocket — no dependencies. |

## LLM access

Calls the `claude` CLI you already have installed, so it runs on your existing
subscription and there is no API key anywhere in this app.

The CLI is invoked with `--disallowed-tools '*'`, so the assistant has **no tools at
all** — it can only produce text. Your document is fed to it as context, and a document
can contain anything; an assistant with shell access reading untrusted text is not a
combination worth having.

Anthropic and OpenAI do not offer consumer-subscription OAuth that a third-party
app may use for LLM calls — the CLI is the sanctioned path. To add OpenAI, swap
the `run('claude', ...)` call in `/api/ai` for a `codex` CLI call or an API-key fetch.

## Tests

`node --test tests/` runs everything. The UI tests need a Chromium-based browser and
skip cleanly without one; each candidate is probed with a real CDP round-trip, because
some builds accept the debugging socket and then ignore every command.

Every UI test is a regression that actually shipped: a stale element reference that
killed the whole script, unpainted page placeholders collapsing under flexbox, lazy
rendering, compiling the root rather than the open file, the write-conflict path, and
spell-check.

## Not built

A bibliography manager UI, collaboration, and Windows/Linux bundles (the Rust
wrapper is cross-platform; only `bundle.sh` is macOS-specific).

Spell-check uses `/usr/share/dict/words` with suffix stemming. It has no proper
noun list and no suggestions — just flag and *add to dictionary*.
