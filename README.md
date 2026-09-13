# Aether

A local LaTeX editor. Overleaf's workflow, your machine, your Claude subscription.

```bash
node server.js          # → http://localhost:4711
node server.js --selftest
```

Requires: Node 18+, MacTeX/TeX Live (`latexmk`), and the `claude` CLI on `$PATH`.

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

**Editing**
- Autocomplete as you type: `\begin{` completes environments *and writes the matching
  `\end{}`*, `\ref{` offers your own `\label{}`s, `\cite{` offers keys from any `.bib`
  in the workspace, `\` offers ~100 common commands. `Ctrl+Space` forces it open.
- Outline dropdown jumps to any `\section`; live word count ignores preamble, math and macros.
- Paste an image straight into the editor — it uploads and inserts a full `figure` block.
- `⌘F` find, `⌘⌥F` replace, `⌘G` next, `⌘L` go to line.
- Autosave at 1.2s idle.

**Compiling**
- `⌘S` to compile, or tick **auto** to recompile 2.5s after you stop typing.
- The PDF pane keeps your scroll position across recompiles.
- Errors from the TeX log land in a click-to-jump bar and highlight the offending line.
  Each one gets a **Fix** button that sends it to Claude and routes the answer through
  the same preview as `⌘K`.
- Compiles are serialised, so two open tabs can't corrupt each other's aux files.
- pdfLaTeX or XeLaTeX; zoom and fit-width; dark/light.

**SyncTeX**
- Click anywhere in the PDF → the cursor jumps to that source line.
- `⌘⇧↵` → the PDF scrolls to your cursor and flashes the spot.

**Claude**
- `⌘K` edits the selection: you get a side-by-side *current vs proposed* preview and
  apply only if you want. Applied as one edit, so `⌘Z` reverts it whole.
- `✦` opens a chat panel with the document as context. Replies stream token by token,
  and the conversation continues across turns — follow-up questions work. Code blocks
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

## Not built

A bibliography manager UI, collaboration, and a desktop wrapper. Spell-check and
document version history are the next obvious gaps.
