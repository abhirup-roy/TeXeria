# Aether

A local LaTeX editor. Overleaf's workflow, your machine, your Claude subscription.

```bash
node server.js          # → http://localhost:4711
node server.js --selftest
```

Requires: Node 18+, MacTeX/TeX Live (`latexmk`), and the `claude` CLI on `$PATH`.

## What it does

- Split editor / live PDF, drag the divider to resize
- `⌘S` compile · `⌘K` edit the selection with Claude · `✦` chat panel
- Errors from the TeX log land in a click-to-jump bar and highlight the offending line
- Autosave at 1.2s idle; compile stays manual
- pdfLaTeX or XeLaTeX; dark/light

`.tex` files live in `workspace/`. Build output goes to `workspace/.build/`.

## Files

| | |
|---|---|
| `server.js` | Whole backend. Zero dependencies — `node:http`, `latexmk`, `claude -p`. |
| `public/app.js` | Whole frontend. No framework, no build step. |
| `public/style.css` | Theme tokens at the top; change `--accent` to restyle. |
| `public/vendor/` | CodeMirror 5, vendored so the editor works offline. |

## LLM access

Calls the `claude` CLI you already have installed, so it runs on your existing
subscription and there is no API key anywhere in this app.

Anthropic and OpenAI do not offer consumer-subscription OAuth that a third-party
app may use for LLM calls — the CLI is the sanctioned path. To add OpenAI, swap
the `run('claude', ...)` call in `/api/ai` for a `codex` CLI call or an API-key fetch.

## Not built

Bibliography UI, multi-project switching, SyncTeX click-to-source, collaboration.
