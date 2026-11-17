# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One researcher — the author — writing academic work on their own machine. Two
working rhythms, both first-class:

- **Long documents.** A thesis: many files, chapters split across folders, a
  bibliography that grows over months. Sessions run for hours. Navigation,
  structure and not losing work matter most.
- **Short documents.** Papers and notes: one or two files, a deadline, a tight
  compile–check–fix loop. Getting to a correct PDF quickly matters most.

The same person, the same project folder, different days. The interface serves
both without a mode switch.

## Product Purpose

A local LaTeX editor with Overleaf's ease of use and none of its hosting. Open a
folder of `.tex` files, write, press ⌘S, see the PDF. Claude is available for
writing help without the document ever leaving the machine.

Success is that the author stops opening Overleaf.

## Positioning

Overleaf runs in someone else's cloud and its AI is a paid add-on. A local TeX
install has no editor worth using. Aether is the local option with the hosted
one's ergonomics, and it reaches Claude through the author's own installed CLI —
so it runs on an existing subscription, stores no API key, and sends the document
to no third party beyond that.

## Operating Context

- macOS, MacTeX (`latexmk`, `synctex`), Node, and the `claude` CLI on `$PATH`.
- Runs as `node server.js` on `127.0.0.1:4711`, or as `Aether.app`, a native
  window wrapping the same local server. Both may be open at once on one project.
- A project is any folder containing `.tex` files. Build output goes to
  `.build/`, version history to `.aether-history/`, project settings to
  `.aether.json`.
- Documents are the author's own unpublished research; they stay on disk.

## Capabilities and Constraints

Confirmed functionality, all of which the redesign must preserve:

- Root document per project; compiles the root whatever file is open. Multi-file
  via `\input`/`\include`, including subfolders.
- Editor: syntax highlighting, autocomplete (environments with auto-`\end`,
  `\ref` labels, `\cite` keys from `.bib`, common commands), find and replace,
  outline jump, live word count, spell-check with a per-project dictionary,
  list continuation, image paste to `\includegraphics`.
- PDF: lazy page rendering, selectable text layer, find in PDF, zoom and
  fit-width, scroll position preserved across recompiles.
- SyncTeX both directions, across files.
- Compile: pdfLaTeX or XeLaTeX, manual or on idle, errors parsed to
  click-to-jump rows attributed to the file they occurred in.
- Claude: streaming chat over the whole project with session continuity, ⌘K
  edit-with-preview on a selection, Fix button on compile errors.
- Project-wide search; rename, move and delete from the file tree with
  references rewritten; label rename across files; hover cards for citations
  and references; reference lints; spelling suggestions.
- Comments anchored to quoted text, stored beside the source in
  `.aether-comments.json`, never in it; added from the editor or the PDF, shown
  as PDF margin markers, synced live across windows, and addressable one by one
  through the ⌘K review.
- PDF: working hyperref links with a back stack, link previews, bookmarks,
  page jump, dark pages, follow-cursor.
- Whole-document word count by chapter, with a target.
- Version history per project (git in its own `--git-dir`), with diffs and
  restore. Optimistic concurrency: a stale write is refused, never silently
  applied.

Technical constraints, binding:

- **No build step and no runtime dependencies.** Vanilla JS, vendored CodeMirror 5
  and pdf.js, a zero-dependency Node server. No npm install, no bundler, works
  offline. This governs how the code is written, not how the interface looks.
- Claude runs with `--disallowed-tools '*'`. Document text reaches the model as
  context, so the assistant has no tools at all and can only return text. The
  author reviews every edit before it touches the buffer. This is a deliberate
  prompt-injection boundary, not an oversight. Agent mode is the one opt-in
  exception: file tools only, never a shell or network, snapshotted every turn.
- `node --test tests/` must keep passing. UI tests address elements by id.

## Brand Commitments

The name **Aether**. Nothing else is fixed.

## Evidence on Hand

The working application and its history are the only evidence. There are no
users besides the author, no benchmarks, no testimonials, no pricing, and no
public release. Future work must not invent any.

## Product Principles

1. **The document is the product; the interface is scaffolding.** Chrome earns
   its place or goes.
2. **Never lose work.** Autosave, history and conflict refusal exist because the
   editor writes to real files the author cannot afford to lose.
3. **Local by default.** Nothing leaves the machine except what the author's own
   `claude` CLI sends.
4. **Claude advises, the author decides.** Every AI change is reviewed before it
   lands. No silent edits.
5. **Both rhythms, one interface.** A thesis and a two-page note get the same
   app, without a mode switch.

## Accessibility & Inclusion

No requirement was established for other users. The defect recorded here
previously — no `aria` attributes, no dialog focus management, icon-only controls
without accessible names — was fixed during the Flight Deck rebuild: every icon
control carries an accessible name, all four dialogs are `role="dialog"`
`aria-modal` with a Tab focus trap and focus restored to the opener, status and
find-count are live regions, and focus rings are themed from the palette.
