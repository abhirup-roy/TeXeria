# Security Policy

## Security Architecture & Trust Boundaries

TeXeria is designed as a **local-first** LaTeX studio that often opens `.tex` documents authored by collaborators or downloaded from external sources. Because LaTeX compilation and AI assistance both touch untrusted text, TeXeria enforces the following boundaries:

1. **Loopback-only server:** The HTTP server binds exclusively to `127.0.0.1` (default port `4711`) and never exposes itself to the local network.
2. **Project path containment (`safe()`):** Every client-supplied file path is resolved against the active project root (`WORK`). Absolute paths, `..` traversal, and dotfiles/dot-directories (such as `.git`, `.texeria-history`, and `.texeria.json`) are rejected before any filesystem operation.
3. **No `--shell-escape` by default:** `latexmk` runs without shell-escape unless explicitly enabled per project after a warning.
4. **No API keys stored:** TeXeria invokes your locally installed AI CLI (`claude`, `codex`, or `agy`) using your existing subscription and stores no credentials.
5. **Prompt-injection & AI tool boundaries:**
   - **Claude (`claude`, default):** Ask and `⌘K` turns run with `--disallowed-tools '*' --strict-mcp-config` (text-only, zero tools). Opt-in **Agent** mode restricts tools to `Read,Edit,Write,Glob,Grep` with no shell and no network, and snapshots the workspace before every turn.
   - **Antigravity (`agy`):** Runs in `--sandbox` with `--disable-slash-commands`, denying shell commands and URL/web tools in both Ask and Agent modes (and denying file writes in Ask mode).
   - **Codex (`codex`):** Runs with `--ignore-user-config`, `web_search="disabled"`, and `sandbox_mode="read-only"` (or `"workspace-write"` in Agent mode). Because Codex cannot disable its shell completely, a read-only shell can still read local files outside the project — **use Claude for documents you did not write yourself**.
6. **Non-destructive AI edits:** Inline `⌘K` proposals render in a widget and never mutate the buffer, disk, or compile output until explicitly accepted.

## Reporting a Vulnerability

If you discover a security vulnerability (such as a path traversal, XSS, command injection, or sandbox escape), please **do not** open a public GitHub issue.

Instead, report it privately via GitHub's **Security Advisories** ("Report a vulnerability" on the repository's Security tab) or by emailing **abhiruproy2002@gmail.com** with:
- A clear description of the issue and potential impact.
- Minimal reproduction steps or a proof-of-concept `.tex` file / request.

We will acknowledge reports promptly and coordinate a fix before public disclosure.
