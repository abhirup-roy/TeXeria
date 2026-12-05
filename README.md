<div align="center">
  <img src="public/logo.svg" alt="TeXeria Logo" width="96" height="96" />

  <h1>TeXeria</h1>

  <p>
    <strong>A local LaTeX editorial studio.</strong><br />
    Overleaf's workflow, your machine, your AI CLI subscription — zero runtime dependencies.
  </p>

  <p>
    <a href="https://github.com/abhirup-roy/texeria/actions/workflows/ci.yml"><img src="https://github.com/abhirup-roy/texeria/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <img src="https://img.shields.io/badge/license-MIT-34D399?style=flat-square" alt="MIT License" />
    <img src="https://img.shields.io/badge/node-%3E%3D24.2-34D399?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 24.2" />
    <img src="https://img.shields.io/badge/runtime_deps-0-7C8CFF?style=flat-square" alt="Zero Runtime Dependencies" />
    <img src="https://img.shields.io/badge/desktop-Rust_(tao_%2B_wry)-F5A623?style=flat-square&logo=rust&logoColor=white" alt="Rust Desktop Shell" />
    <img src="https://img.shields.io/badge/TeX-pdfLaTeX_%7C_XeLaTeX_%7C_LuaLaTeX-18181B?style=flat-square&logo=latex&logoColor=white" alt="TeX Engines" />
    <img src="https://img.shields.io/badge/AI_CLI-Claude_%7C_Codex_%7C_Antigravity-7C8CFF?style=flat-square" alt="AI Providers" />
  </p>

  <p>
    <a href="#quick-start">Quick Start</a> ·
    <a href="#features">Features</a> ·
    <a href="#ai-assistance--security-model">AI &amp; Security</a> ·
    <a href="#native-desktop-app">Desktop App</a> ·
    <a href="#keyboard-shortcuts">Shortcuts</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#testing">Testing</a>
  </p>
</div>

---

## Why TeXeria?

Overleaf lives in someone else's cloud and gates AI behind a paid add-on. Local TeX installations have fast compilers, but rarely a cohesive modern writing environment. **TeXeria** bridges the gap as a calm, local-first editorial studio built around five engineering principles:

1. **The document is the product.** Warm Obsidian dark mode, Archival Paper light mode, prose-first typography (`Archivo` + `JetBrains Mono`), and a Focus Mode (`⌘⇧.`) that gets chrome out of your way.
2. **Zero runtime dependencies, zero build step.** A single-file Node.js backend (`node:http`), vanilla ES frontend, and vendored CodeMirror 5, `pdf.js`, and KaTeX. No `npm install`, no bundler, works completely offline.
3. **Never lose work.** Optimistic concurrency via SHA-1 content hashes refuses stale overwrites; live filesystem watching coexists safely with external editors; an isolated `--git-dir` history snapshots every compile and AI edit without polluting your repo.
4. **Local by default, review before it lands.** AI runs through your locally installed CLI (`claude`, `codex`, or `agy`) on your existing subscription — no API keys stored in the app. Inline `⌘K` proposals stream into a non-destructive widget and never mutate your buffer until you press `↵`.
5. **One studio for theses and deadline papers.** Multi-file `\input`/`\include` navigation, DOI/arXiv citation resolution, `latexdiff` redlines, pre-flight academic linting, and camera-ready arXiv bundle export — all in one interface.

---

## Quick Start

### Prerequisites

| Requirement | Purpose |
| --- | --- |
| **Node.js `>= 24.2`** | Runs the zero-dependency server and built-in test runner (`node:test`, native `WebSocket`). |
| **TeX distribution** (MacTeX / TeX Live) | Provides `latexmk`, `synctex`, and engines (`pdflatex`, `xelatex`, `lualatex`). Optional: `chktex` (style hints), `latexdiff` (redlines), `tex-fmt` (external formatter). |
| **AI CLI** *(optional)* | [`claude`](https://docs.anthropic.com/en/docs/claude-code) (default), `codex`, or `agy` (Google Antigravity) on `$PATH`. |
| **Rust toolchain** *(optional)* | Only required to build the native desktop shell (`./desktop/bundle.sh`), not to run it. |

### Run in the Browser

```bash
# 1. Put the `texeria` command on your PATH (one-time)
npm link

# 2. Launch TeXeria (starts on http://localhost:4711 and opens your browser)
texeria

# 3. Or open a specific LaTeX project folder directly
texeria ~/Documents/thesis
```

You can also run directly without linking:

```bash
node server.js ~/Documents/thesis
```

> [!TIP]
> **Single-instance handoff:** If TeXeria is already running on port `4711` (in a terminal or inside `TeXeria.app`), running `texeria ~/other-paper` points the running instance to that folder and opens it instead of failing with `EADDRINUSE`.
>
> Visit `http://localhost:4711/` for the landing page, or `http://localhost:4711/studio` to jump straight into the editor.

### Build or Install the Native Desktop App

Pre-built **macOS (`.dmg`)** and **Windows (`.zip`)** desktop bundles are published on **[GitHub Releases](https://github.com/abhirup-roy/texeria/releases)** for every version tag:

- **macOS:** Drag `TeXeria.app` into **Applications**, then clear Gatekeeper quarantine once (builds are ad-hoc signed, not Apple-notarized):
  ```bash
  xattr -cr /Applications/TeXeria.app
  ```
- **Windows:** Extract the `.zip` and run `texeria.exe` (uses Windows' built-in Edge WebView2; click **More info → Run anyway** on SmartScreen if prompted).

Or build locally from source:

```bash
./desktop/bundle.sh          # macOS → ./TeXeria.app | Linux/Windows → ./dist/
./desktop/bundle.sh --dmg    # macOS → ./TeXeria.app + compressed .dmg installer
```

---

## Features

### Editorial Workspace & Multi-File Projects

- **Any folder is a project.** Open any directory with `.tex` files via the project switcher or native folder picker. Recent projects are tracked in `~/.texeria.json`.
- **Root document awareness.** Automatically detects the root document from `\documentclass` (overridable via the `⌂` button and stored in `.texeria.json`). Compiling from any sub-file builds the root, attributes errors to the exact sub-file, and jumps there on click.
- **Project-wide refactoring.** Right-click any file or folder to rename or move it — every `\input`, `\include`, `\includegraphics`, and `\bibliography` reference across the project is rewritten automatically, and root settings and comments follow. Deleted files can be undone from the status bar.
- **Drag-and-drop & paste-to-figure.** Paste screenshots directly into the editor to upload the image and insert a complete `figure` environment, or drop `.bib`/image assets onto the file tree.
- **Focus Mode & custom layout.** Press `⌘⇧.` to collapse peripheral panels and center prose at a comfortable reading measure. Drag pane edges to resize (double-click to reset); widths, typography size/line-height, and theme preferences persist.
- **Reusable templates.** Save any project as a reusable template in `~/.texeria-templates/`.

### LaTeX Intelligence & Writing Ergonomics

- **Context-aware autocomplete (`Ctrl+Space`):**
  - `\begin{` completes environments *and* inserts the matching `\end{}` (with full float scaffolds for `figure` and `table`).
  - `\ref{` indexes every `\label{}` across the project; `\cite{` searches `.bib` entries by key, author, year, or title.
  - `\` completes ~100 standard commands plus your project's own `\newcommand`, `\DeclareMathOperator`, and `\def` macros.
  - `\input{`, `\includegraphics{`, and `\bibliography{` complete project file paths.
- **Command Palette (`⌘P` / `⌘⇧P`):** Jump to any file by fuzzy name, prefix with `@` for every section and label in the project, or `>` for commands.
- **Go-to-Definition & Hover Cards:** `⌘`-click any `\ref`, `\cite`, `\input`/`\include`/`\includegraphics`, or custom macro to jump to its definition. Hover `\cite` for author/year/title, `\ref` for its target heading or caption, and any inline/display math for a KaTeX typeset preview with your custom macros expanded.
- **Live Display-Math Preview:** Optional inline KaTeX widget rendered directly below the current equation block as you type.
- **Formatting & Tables:** `⌘⇧I` formats LaTeX (uses `tex-fmt` if on `$PATH`, otherwise falls back to TeXeria's built-in zero-dependency formatter). Includes one-click table column alignment and CSV/TSV → `booktabs` conversion.
- **Search, Multi-Cursor & Navigation:** File find/replace (`⌘F` / `⌘⌥F`) with case, whole-word, and regex (`$1`, `$&`, `$$`) support; project-wide search (`⌘⇧F`); multi-cursor next-occurrence (`⌘D`); section/environment folding (`⌘⌥[` / `⌘⌥]`); matching `\begin`/`\end` and bracket highlights; smart `$`, `\(`, `\[` pairing and `\item` list continuation; optional Vim Normal/Insert keymap.
- **Outline, Word Count & Budgets:** Live section outline, whole-document word count (following every `\input`, excluding preamble/comments/math/macros) broken down by chapter with an optional word target, plus an optional **page limit budget** badge in the PDF bar.
- **Spell-Check:** As-you-type spell-checking that skips commands, math, and comments, with right-click suggestions and a per-project custom dictionary.

### Compilation, Diagnostics & PDF Reader

- **Multi-engine `latexmk`:** Choose `pdfLaTeX`, `XeLaTeX`, or `LuaLaTeX` per project. Compile manually (`⌘S`) or automatically 2.5s after idle. Compiles are serialized so multiple open tabs never corrupt `.aux` files.
- **Draft mode & opt-in `--shell-escape`:** Toggle Draft mode for fast layout passes without image decoding. Shell-escape (for `minted`, etc.) is disabled by default and enabled only per project after an explicit warning.
- **Actionable Diagnostics:** TeX errors, warnings, reference lints (missing citations, undefined or duplicate labels, uncited `.bib` entries), and `chktex` style hints appear as gutter bars that track line edits and a click-to-jump problem bar — every compile error includes a one-click **Fix** button.
- **Virtualized `pdf.js` Viewer:** Lazy page rendering keeps long theses snappy and preserves scroll position across recompiles. Supports selectable/searchable text (`⌘F` searches the PDF index without pre-rendering pages), two-page spread, Dark pages inversion, Follow-the-cursor, bookmarks, page jump, and working `hyperref` links with a back-stack (`⌥←`) and hover previews.
- **Bidirectional Cross-File SyncTeX:** Click anywhere in the PDF to jump to the exact source line (opening sub-files in subdirectories automatically), or press `⌘⇧↵` in the editor to locate and flash the corresponding spot in the PDF.

### Academic Publishing & Bibliography Pipeline

- **Citations & Bibliography (`⌘⇧B`):**
  - Paste a **DOI**, **arXiv ID**, URL, or paper title to resolve BibTeX via Crossref/arXiv, deduplicate against your `.bib`, append it, and insert `\cite{key}` at the cursor.
  - **Audit Citations:** Cross-checks every entry in your `.bib` against Crossref for metadata mismatches or published versions of preprints.
  - **Zotero Sync:** Pulls directly from local Zotero Better BibTeX (`localhost:23119`) or merges from a local `.bib` export.
- **Pre-Flight Academic Check:** Scans the entire project for leftover `TODO`/`FIXME` markers, notation inconsistencies, undefined acronyms, unreferenced floats, and low-resolution figures.
- **Submission Bundle Export (arXiv / Camera-Ready):** Stages a clean `.zip` archive with toggles to strip `%` comments (preserving verbatim environments), prune uncited `.bib` entries (including `.bbl`), prune unused figures, and run a standalone verification compile before zipping.
- **`latexdiff` Redlines:** Generate a redlined comparison PDF against any prior revision in project history.

### Non-Destructive Margin Comments

- Select text in the editor **or** directly in the PDF and press `⌘⌥M` to attach a comment.
- Comments live in `.texeria-comments.json` — never injected into `.tex` source. They anchor to quoted text (surviving edits above/around them and flagging *text changed* if rewritten), render as margin markers in the PDF, and sync live across open windows.
- **Address with AI:** Turn one or all open comments into a sequential `⌘K` proposal review (`↵` accept & resolve, `Esc` skip, `⇧Esc` stop).

### Data Safety, Concurrency & Version History

- **Optimistic concurrency:** Reads return a 16-char SHA-1 content hash; writes must quote it. If a file changed externally, the write is refused and both versions are presented instead of silently clobbering work.
- **External editor coexistence:** `fs.watch` automatically reloads unmodified buffers and warns on modified ones without ever writing back on open/reload — safe alongside terminal editors or external coding agents.
- **Isolated version history:** Every project gets a dedicated git object store in `.texeria-history/` via `--git-dir`. Existing `.git` repositories remain completely untouched (and TeXeria surfaces your Git branch and file status in the sidebar). Snapshots are taken on every compile and before/after AI edits, with visual diffs and snapshot-first restore.

---

## AI Assistance & Security Model

TeXeria invokes your locally installed AI CLI (`claude`, `codex`, or `agy`) — using your existing subscription with **zero API keys** stored in the app.

### Workflows

- **Inline Edit (`⌘K`):** Opens a prompt strip above your selection and streams the replacement into a **Proposal Widget** below while dimming the original. Proposals are never buffer text until accepted (`↵` applies as a single undoable edit; `Esc` leaves zero trace). Follow-up refinements re-ask against the **original** selection to prevent drift, and `⌥↑`/`⌥↓` cycles between attempts.
- **Whole-Project Chat (`✦`):** Sees the root document, every `\input`-ed file, and the latest compile errors. Only changed files are resent on follow-ups (delta deduplication with a live context readout and per-turn cost). Conversations persist in `.texeria-chat.json`, support `/` slash commands & Claude Code skills, and can import existing terminal Claude Code sessions via `--fork-session` without mutating the original.
- **Equation & Table OCR:** Upload or paste an image of a formula or table to transcribe it into clean LaTeX (`booktabs` for tables) using read-only vision access.
- **Opt-In Agent Mode & Diff Review:** Enabling **Agent** allows multi-file edits inside the workspace. Every agent turn is snapshotted first and followed by a **Review Agent Changes** diff modal with per-file **Revert** or **Revert All**.

### Prompt-Injection & Sandbox Boundaries

Because LaTeX documents you open may come from collaborators or untrusted sources, document text is treated as untrusted input. Each provider enforces strict boundaries:

| Provider | CLI | Ask / `⌘K` Mode | Agent Mode *(opt-in)* | Streaming | Notes |
| --- | --- | --- | --- | --- | --- |
| **Claude** *(default)* | `claude` | `--disallowed-tools '*'` `--strict-mcp-config` (text-only, zero tools) | `Read,Edit,Write,Glob,Grep` only — **no shell, no network** | Token-by-token | Strongest isolation. Recommended for untrusted documents. |
| **Antigravity** | `agy` | `--sandbox` `--disable-slash-commands`; denies shell, writes, and URL/web tools | `--sandbox` `--mode accept-edits`; denies shell and URL/web tools | Token-by-token | Supports model & effort selection (`low`–`max`). |
| **Codex** | `codex` | `--ignore-user-config`, `web_search="disabled"`, `sandbox_mode="read-only"` | `sandbox_mode="workspace-write"`, no network, no user MCP/hooks | Per-message | Cannot disable shell entirely; read-only shell can still read local files outside the project. Use Claude for untrusted documents. |

---

## Native Desktop App

The `desktop/` directory wraps TeXeria in a native Rust shell built with `tao` and `wry` (~1,890 lines across 5 modules):

- **Multi-window & native macOS tabbing** with remembered window geometry (`window_state.rs`).
- **Full AppKit menu bar** (App, File, Edit, View, Window, Help), dynamic **Open Recent** submenu, and Dock right-click menu.
- **Native OS integration:** `NSOpenPanel` / `NSSavePanel` sheets, `NSSpellChecker`, theme-synced `NSAppearance`, unsaved dirty indicator dot + safe quit flush, Finder drag-and-drop, native downloads, and Finder **Open With** registration for `.tex`, `.ltx`, `.bib`, `.cls`, `.sty`, and folders.
- **Zero-config Finder launches:** Automatically enriches `PATH` with `/opt/homebrew/bin`, `/usr/local/bin`, `/Library/TeX/texbin`, and `~/.local/bin` so `node`, `latexmk`, and AI CLIs resolve even when launched outside a shell.
- **Server lifecycle coexistence:** Starts the local Node server on launch and stops it on quit — or attaches to an already-running server on port `4711` and leaves it running when the window closes.

---

## Keyboard Shortcuts

Press `⌘/` inside TeXeria at any time to open the interactive shortcuts reference. (On Linux/Windows, substitute `Ctrl` for `⌘`.)

<details open>
<summary><strong>Navigation &amp; View</strong></summary>

| Action | Shortcut |
| --- | --- |
| Command palette / Go to file (`@` symbols, `>` commands) | `⌘P` |
| Run command | `⌘⇧P` |
| Toggle sidebar | `⌘B` |
| Toggle Focus Mode | `⌘⇧.` |
| Preferences / Settings | `⌘⇧,` |
| Close current tab | `⌥W` |
| Keyboard shortcuts modal | `⌘/` |

</details>

<details open>
<summary><strong>Writing, Search &amp; Refactoring</strong></summary>

| Action | Shortcut |
| --- | --- |
| Find in file (or search PDF when preview is focused) | `⌘F` |
| Find next / previous | `⌘G` / `⌘⇧G` |
| Find &amp; replace (`↵` one, `⌘↵` all) | `⌘⌥F` |
| Search whole project | `⌘⇧F` |
| Go to line | `⌘L` |
| Select next occurrence (multi-cursor) | `⌘D` |
| Go to definition (`\ref`, `\cite`, `\input`, macro) | `⌘-click` |
| Fold / unfold section or environment | `⌘⌥[` / `⌘⌥]` |
| Force autocomplete | `Ctrl+Space` |
| Format document | `⌘⇧I` |
| Add / audit citation (DOI / arXiv / Zotero) | `⌘⇧B` |

</details>

<details open>
<summary><strong>Compile, PDF &amp; AI</strong></summary>

| Action | Shortcut |
| --- | --- |
| Save &amp; compile | `⌘S` |
| Locate cursor in PDF (SyncTeX forward) | `⌘⇧↵` |
| Edit selection with AI (`↵` accept, `Esc` dismiss, `⌥↑`/`⌥↓` attempts) | `⌘K` |
| Add margin comment (editor or PDF) | `⌘⌥M` |
| PDF hyperlink back | `⌥←` |

</details>

---

## Architecture

```mermaid
flowchart LR
    subgraph Client["UI Client (Browser or Rust Desktop Shell)"]
        UI["Vanilla ES Frontend\npublic/app.js · CodeMirror 5 · pdf.js · KaTeX"]
    end

    subgraph Server["Zero-Dependency Backend (server.js · 127.0.0.1:4711)"]
        HTTP["node:http REST & SSE"]
        FS["Project Trust Boundary\nSHA-1 Optimistic Locking · fs.watch"]
        HIST["Isolated History\ngit --git-dir=.texeria-history"]
    end

    subgraph LocalTools["Local Toolchains ($PATH)"]
        TEX["latexmk · synctex\nchktex · latexdiff · tex-fmt"]
        AI["AI CLIs (Sandboxed)\nclaude · codex · agy"]
    end

    UI <-->|"HTTP / SSE (watch, AI stream)"| HTTP
    HTTP --> FS
    HTTP --> HIST
    HTTP --> TEX
    HTTP --> AI
```

### Repository Layout

| Path | Description |
| --- | --- |
| `server.js` | Complete zero-dependency backend (`node:http`, `latexmk`, SyncTeX, isolated git history, Crossref/arXiv/Zotero bibliography tools, academic pre-flight linter, submission bundler, sandboxed AI CLI runner). |
| `public/app.js` | Complete vanilla JS editorial studio frontend — no framework, no build step. |
| `public/index.html` & `public/landing.html` | Studio workspace shell (`/studio`) and landing page (`/`). |
| `public/style.css` | Theme tokens and Modern Editorial Studio styles (Warm Obsidian & Archival Paper). |
| `public/vendor/` | Vendored CodeMirror 5, `pdf.js`, KaTeX, and self-hosted `Archivo` + `JetBrains Mono` fonts for offline use. |
| `desktop/` | Native Rust shell (`tao` + `wry` + macOS AppKit modules) and `bundle.sh` packager. |
| `DESIGN.md` & `PRODUCT.md` | Visual design system tokens, typography hierarchy, and product invariants. |
| `tests/` | Zero-dependency `node:test` unit suite and real headless Chromium CDP UI test harness. |
| `workspace/` | Default starter LaTeX project. |

### Project & Global Files

| File / Directory | Scope | Purpose |
| --- | --- | --- |
| `.texeria.json` | Per-project | Root `.tex` document, TeX engine, `shellEscape`, `draft`, `pageTarget`, custom spell dictionary. |
| `.texeria-history/` | Per-project | Isolated git object store (`--git-dir`) for compile and AI snapshots. |
| `.texeria-comments.json` | Per-project | Quoted-text anchored margin comments (kept out of `.tex` source). |
| `.texeria-chat.json` | Per-project | Persisted AI chat history and provider session ID. |
| `.build/` | Per-project | Isolated `latexmk` auxiliary files, logs, PDFs, and submission bundles. |
| `~/.texeria.json` | Global | Recent projects list. |
| `~/.texeria-templates/` | Global | User-saved LaTeX project templates. |

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `4711` | Local HTTP port (`127.0.0.1` loopback only). |
| `TEXERIA_PROJECT` | *(last recent or `./workspace`)* | Pins the startup project directory (used by CLI scripts and tests). |

---

## Testing

```bash
# Run the full unit + real-browser UI test suite
npm test
# (equivalent to: node --test tests/)

# Fast built-in smoke check (log parser, path trust boundary, spell stemmer)
node server.js --selftest
```

The UI test harness (`tests/browser.js`) drives real headless Chromium over the Chrome DevTools Protocol using Node's built-in `WebSocket` — no Playwright or Puppeteer required. Each browser candidate is probed with a live CDP round-trip, and UI tests skip cleanly if no Chromium binary is installed.

---

## Known Limitations & Scope

- **Single-author local studio:** Real-time multiplayer collaboration is intentionally out of scope.
- **KaTeX math preview vs. full TeX:** Inline hover and live math previews render via KaTeX; package-specific macros unknown to KaTeX highlight in red, and `multline`/`flalign`/`eqnarray` approximate via `aligned`. Full PDF compilation always uses your real TeX engine.
- **TeX log wrapping:** TeX logs hard-wrap at 79 columns; extremely long file paths can occasionally attribute a warning to the enclosing file.
- **Offline spell-check:** Uses `/usr/share/dict/words` with suffix stemming (plus your per-project dictionary). Suggestions are ranked by edit distance without word-frequency weighting or proper-noun dictionaries.
- **File deletion:** Only individual files can be deleted from the UI (not entire folders). Untracked binary artifacts (PDFs, build outputs) cannot be restored after deletion.

---

## Security & License

- **Security:** See [SECURITY.md](SECURITY.md) for trust boundaries and responsible disclosure.
- **License:** Released under the [MIT License](LICENSE). Third-party vendored libraries and fonts are listed in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
