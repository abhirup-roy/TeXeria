---
name: TeXeria
description: A local LaTeX editorial studio — warm obsidian surfaces, archival paper light mode, prose-first typography, and calm indigo signals.
colors:
  panel-0: "#111113"
  panel-well: "#0C0C0E"
  panel-1: "#18181B"
  panel-2: "#212126"
  panel-3: "#2A2A31"
  rule: "#27272E"
  rule-hi: "#3A3A44"
  ink: "#F2F0EC"
  ink-2: "#A9A6B0"
  ink-3: "#716E7A"
  live: "#7C8CFF"
  caution: "#F5A623"
  warn: "#F87171"
  ok: "#34D399"
  go-ink: "#FFFFFF"
  doc: "#FFFFFF"
typography:
  micro:
    fontFamily: "Archivo, -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "0.06em"
  chrome:
    fontFamily: "Archivo, -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif"
    fontSize: "12.5px"
    fontWeight: 500
    lineHeight: 1.45
  readout:
    fontFamily: "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace"
    fontSize: "12.5px"
    fontWeight: 500
    lineHeight: 1
    fontFeature: "tabular-nums"
  content:
    fontFamily: "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace"
    fontSize: "14.5px"
    fontWeight: 400
    lineHeight: 1.78
rounded:
  panel: "6px"
  overlay: "10px"
  pill: "999px"
spacing:
  strip: "48px"
  sidebar: "216px"       # default; draggable 180–520
  assistant: "352px"     # default; draggable 300–760
  axis: "11px"
  row: "34px"
---

# Design System: TeXeria — Modern Editorial Studio

## Overview

**Creative North Star: "Modern Editorial Studio"**

TeXeria is a calm, tactile studio for writing academic papers and theses in LaTeX. Rather than a stark cockpit, the interface takes cues from contemporary editorial tools (Linear, Zed, iA Writer): warm obsidian surfaces in dark mode, archival paper tones in light mode, restrained editorial indigo accents, and prose-first syntax highlighting that lets the author's words lead while LaTeX structure recedes gracefully.

**Key Characteristics:**
- Warm obsidian ground (`#111113`) in dark mode; warm archival paper (`#FAF9F6`) in light mode
- Distinct recessed desk surface (`--p0-well` with subtle architectural dot-grid) behind the compiled PDF paper
- Editorial signal set: calm indigo live (`#7C8CFF`), sage emerald confirmed (`#34D399`), warm ochre caution (`#F5A623`), muted coral warning (`#F87171`)
- Disciplined micro-type scale (`11px` micro-labels/badges, `12.5px` chrome, `14.5px` prose/source with `1.78` leading)
- Soft machined radii (`6px` controls/rows, `10px` floating overlays, `999px` status pills)
- Flat docked panes divided by 1px hairlines; layered ambient elevation reserved for floating overlays and the physical PDF sheet
- Decluttered top bar with unified Build/Error status pills, Focus Mode toggle, and primary Compile action
- Inline `⌘K` prompt strip and non-destructive Proposal Widget: generated text never enters the buffer unaccepted

## Surfaces & Themes

### Dark Mode (Warm Obsidian)
- **Editor Ground** (`--p0: #111113`): Calm, low-glare writing canvas.
- **PDF Well** (`--p0-well: #0C0C0E`): Recessed desk surface with a faint dot-grid so white paper sheets float with clear depth.
- **Chrome Surface** (`--p1: #18181B`): Header strip, sidebar, tab bar, PDF bar, assistant column, and dialogs.
- **Elevated / Inset Control** (`--p2: #212126`): Inputs, status pills, segmented active pills, and row hovers.
- **Active / Pressed** (`--p3: #2A2A31`): Pressed buttons and progress tracks.

### Light Mode (Archival Paper)
- **Editor Ground** (`--p0: #FAF9F6`): Warm archival paper that reduces glare during daytime writing.
- **PDF Well** (`--p0-well: #ECE9E2`): Gallery mat tone with subtle dot-grid so the pure white PDF page stands out clearly.
- **Chrome Surface** (`--p1: #F3F1EC`): Warm stone chrome bands.
- **Elevated Control** (`--p2: #FFFFFF`): Crisp controls and active pills.

## Typography

- **UI Chrome:** `Archivo` (self-hosted variable font) — crisp geometric humanist proportions.
- **Source & Readouts:** `JetBrains Mono` (self-hosted variable font) — tabular numerals everywhere values update live.
- **Hierarchy:**
  - **Micro (`11px`, 600):** Badges, `kbd` hints, section labels, and pill captions.
  - **Chrome (`12.5px`, 500):** Buttons, tabs, tree rows, menus, and assistant prose.
  - **Content (`14.5px`, 400, 1.78 line-height):** LaTeX source and proposal diffs, with muted structural syntax so prose reads effortlessly.

## Signature Patterns

- **Unified Status Pills:** `BUILD` and `ERR` sit as compact interactive pills in the top strip (redundant `PG` and `WRD` readouts live in the PDF bar and editor footer). Clicking `ERR` toggles the compile problem bar.
- **Tactile Compile Hairline:** A 2px animated progress bar runs along the top edge of the PDF pane while `latexmk` compiles.
- **Focus Mode (`⌘⇧.`):** Collapses peripheral panels and centers the editor at a comfortable reading measure for uninterrupted long-form writing.
- **Segmented Sidebar Navigation:** Pill-style segmented tabs (`Files`, `Outline`, `History`, `Notes`) and a visual revision timeline in `History`.
- **Inline `⌘K` & Proposal Widget:** Anchored directly to the selection with layered elevation and a clearly labeled `PROPOSED` block that never mutates the buffer until accepted.
