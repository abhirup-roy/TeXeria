# Third-Party Licenses & Notices

TeXeria has zero runtime `npm` dependencies and vendors a small set of open-source frontend libraries and fonts in `public/vendor/` so the studio works completely offline. The optional native desktop shell in `desktop/` also uses Rust crates declared in `desktop/Cargo.toml`.

## Vendored Frontend Assets (`public/vendor/`)

| Component | License | Source |
| --- | --- | --- |
| **CodeMirror 5** (`codemirror.js`, `stex.js`, addons & CSS) | MIT License | https://codemirror.net/5/ |
| **PDF.js** (`pdf.js`, `pdf.worker.js`) | Apache License 2.0 | https://github.com/mozilla/pdf.js |
| **KaTeX** (`katex/katex.min.js`, `katex.min.css`, fonts) | MIT License | https://katex.org/ |
| **Archivo** (`fonts/archivo.woff2`) | SIL Open Font License 1.1 | https://github.com/Omnibus-Type/Archivo |
| **JetBrains Mono** (`fonts/jbmono.woff2`) | SIL Open Font License 1.1 | https://www.jetbrains.com/lp/mono/ |

## Optional Desktop Shell Crates (`desktop/Cargo.toml`)

- **tao** — Apache-2.0 / MIT (https://github.com/tauri-apps/tao)
- **wry** — Apache-2.0 / MIT (https://github.com/tauri-apps/wry)
- **cocoa** & **objc** *(macOS target only)* — MIT / Apache-2.0

Each third-party component retains its original copyright and license terms.
