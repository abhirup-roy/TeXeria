# Product

<!-- impeccable:product-schema 1 -->

## Platform

web (with optional native desktop shell via Rust `tao` + `wry`)

## Users

Researchers, students, and technical authors writing academic work in LaTeX on their own machines. Two working rhythms, both first-class:

- **Long documents.** Theses and monographs: many files, chapters split across folders, a bibliography that grows over months. Sessions run for hours. Navigation, structure, and not losing work matter most.
- **Short documents.** Conference papers and notes: tight page limits, camera-ready deadlines, a fast compile–check–fix loop. Getting to a clean, submission-ready PDF quickly matters most.

The same author, the same studio, different days. The interface serves both without a mode switch.

## Product Purpose

A local LaTeX editorial studio with Overleaf's ease of use and none of its cloud lock-in. Open any folder of `.tex` files, write, press `⌘S`, see the PDF. AI assistance runs through the author's own installed CLI (`claude`, `codex`, or `agy`) without storing API keys or sending documents to any third-party service beyond the user's chosen CLI.

Success is that the author stops opening Overleaf.

## Positioning

Overleaf runs in someone else's cloud and gates AI behind a paid add-on. A local TeX installation is fast and private, but lacks a cohesive modern writing studio. TeXeria combines local TeX speed and privacy with modern editorial ergonomics — and uses the user's existing AI CLI subscription with strict prompt-injection boundaries.

## Operating Context

- Local-first on macOS (primary desktop bundle `TeXeria.app`), Linux, and Windows (`dist/`).
- Requires Node.js `>=24.2`, a TeX distribution (`latexmk`, `synctex`), and optionally `claude`, `codex`, or `agy` on `$PATH`.
- Runs as `texeria` / `node server.js` on `127.0.0.1:4711`, or as `TeXeria.app`, a native window wrapping the same local server. Terminal sessions and desktop windows coexist cleanly.
- A project is any folder containing `.tex` files. Build output goes to `.build/`, isolated version history to `.texeria-history/`, comments to `.texeria-comments.json`, chat history to `.texeria-chat.json`, and project settings to `.texeria.json`.

## Capabilities and Constraints

Confirmed functionality that future changes must preserve:

- **Projects & Multi-file:** Root document per project (auto-detected from `\documentclass`, overridable); compiles the root whatever file is open; `\input`/`\include` across subfolders; project-wide search; file rename/move with reference rewriting; label rename across files; undoable file deletion; reusable project templates (`~/.texeria-templates/`).
- **Editor & Intelligence:** Syntax highlighting, context-aware autocomplete (environments with auto-`\end`, `\ref` labels, `\cite` keys by key/author/year/title, custom macros, project file paths, float scaffolds), `⌘P`/`⌘⇧P` command palette, `⌘`-click Go-to-Definition, multi-cursor (`⌘D`), find & replace, outline jump, whole-document chapter word count with target, page-limit budget, spell-check with project dictionary, list continuation, image paste to `\includegraphics`, KaTeX hover and live display-math preview with project macros, section/environment folding, `\begin`/`\end` and bracket matching, formatting (`tex-fmt` or built-in zero-dep formatter), table column alignment & CSV/TSV → `booktabs`, Focus Mode (`⌘⇧.`), optional Vim keymap, and gutter bars for compile errors, reference lints, and `chktex` hints.
- **Academic Publishing & Bibliography:** Citations modal (`⌘⇧B`) for DOI/arXiv/Crossref resolution, Crossref bibliography auditing, and Zotero Better BibTeX sync; Pre-Flight Academic Check (TODOs, notation, acronyms, unused floats, figure resolution); camera-ready arXiv `.zip` submission bundler (comment stripping, `.bib` & figure pruning, standalone compile verification); `latexdiff` redline PDFs.
- **PDF & SyncTeX:** Virtualized lazy `pdf.js` rendering, selectable/searchable text layer, two-page spread, Dark pages, Follow-the-cursor, zoom/fit-width, scroll position preservation, working `hyperref` links with back-stack (`⌥←`) and hover previews, bookmarks, page jump, and bidirectional cross-file SyncTeX.
- **Compiling:** `pdfLaTeX`, `XeLaTeX`, or `LuaLaTeX` per project; manual (`⌘S`) or idle auto-compile; Draft mode; serialized compiles; opt-in per-project `--shell-escape`; parsed errors/warnings with click-to-jump and one-click AI Fix.
- **Comments:** Anchored to quoted text in `.texeria-comments.json` (never in `.tex`), added from editor or PDF (`⌘⌥M`), shown as PDF margin markers, synced across windows, addressable through `⌘K` review.
- **AI Assistance:** Whole-project delta-deduplicated streaming chat with persistent sessions, Claude Code session import (`--fork-session`), `/` slash commands, inline `⌘K` non-destructive Proposal Widget with refinement against the original selection, equation/table image OCR, and opt-in Agent mode with pre-turn snapshots and post-turn multi-file diff review.
- **Data Safety & History:** Isolated per-project git history (`.texeria-history/` via `--git-dir`) with diffs and snapshot-first restore; read-only Git branch/status awareness; SHA-1 optimistic concurrency (refuses stale writes); `fs.watch` live reload without spurious write-backs.

Technical constraints, binding:

- **No build step and no runtime dependencies.** Vanilla JS, vendored CodeMirror 5, `pdf.js`, and KaTeX, and a zero-dependency Node server. No `npm install`, no bundler, works offline.
- **Strict AI prompt-injection boundaries:**
  - **Claude (`claude`, default):** `--disallowed-tools '*' --strict-mcp-config` in Ask/`⌘K` mode; opt-in Agent mode grants file tools only (`Read,Edit,Write,Glob,Grep`) with no shell and no network.
  - **Antigravity (`agy`):** `--sandbox --disable-slash-commands`, denying shell and URL/web tools in all modes (and file writes in Ask mode).
  - **Codex (`codex`):** Runs in Codex's sandbox (`read-only` / `workspace-write`) with `--ignore-user-config` and `web_search="disabled"`; documented as a weaker boundary since its read-only shell can read outside the project.
  - Every inline edit is reviewed before it lands; every agent turn is snapshotted and reviewable via diff.
- `node --test tests/` and `node server.js --selftest` must keep passing. UI tests address elements by `id`.

## Brand Commitments

The name **TeXeria** and the Modern Editorial Studio visual system documented in `DESIGN.md`.

## Product Principles

1. **The document is the product; the interface is scaffolding.** Chrome earns its place or goes.
2. **Never lose work.** Autosave, isolated history, and conflict refusal exist because the editor writes to real research files the author cannot afford to lose.
3. **Local by default.** Nothing leaves the machine except what the author's chosen AI CLI sends (or explicit Crossref/arXiv citation lookups).
4. **AI advises, the author decides.** Every inline change is reviewed before it lands; every agent turn is snapshotted and revertible.
5. **Both rhythms, one interface.** A thesis and a two-page deadline note get the same studio, without a mode switch.

## Accessibility & Inclusion

Every icon control carries an accessible name, all modal dialogs use `role="dialog"` `aria-modal="true"` with a Tab focus trap and focus restoration to the opener, status and find-count readouts are ARIA live regions, and focus rings are themed from the palette.
