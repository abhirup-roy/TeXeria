---
name: Aether
description: A local LaTeX instrument — an anti-glare graphite panel where the document is the only bright surface.
colors:
  panel-0: "#0F1216"
  panel-1: "#161A20"
  panel-2: "#1C222A"
  panel-3: "#242C36"
  rule: "#29313B"
  rule-hi: "#3B4756"
  ink: "#DCE4EC"
  ink-2: "#9BABBA"
  ink-3: "#7C8CA0"
  live: "#4FD1E0"
  caution: "#FFB020"
  warn: "#FF6257"
  ok: "#4ADE80"
  go-ink: "#07131A"
  doc: "#FFFFFF"
typography:
  chrome:
    fontFamily: "Archivo, -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1.45
    letterSpacing: "normal"
    fontFeature: "'tnum' 1, 'cv05' 1"
  chrome-label:
    fontFamily: "Archivo, -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "0.14em"
  chrome-ident:
    fontFamily: "Archivo, -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 700
    lineHeight: 1.45
    letterSpacing: "0.13em"
  readout:
    fontFamily: "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace"
    fontSize: "16px"
    fontWeight: 500
    lineHeight: 1
    fontFeature: "tabular-nums"
  content:
    fontFamily: "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.75
rounded:
  panel: "3px"
  focus: "2px"
  overlay: "4px"
spacing:
  strip: "44px"
  sidebar: "216px"
  assistant: "352px"
  axis: "11px"
  row: "33px"
components:
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.ink-2}"
    typography: "{typography.chrome}"
    rounded: "{rounded.panel}"
    padding: "0 9px"
    height: "28px"
  button-ghost-hover:
    backgroundColor: "{colors.panel-2}"
    textColor: "{colors.ink}"
  button-ghost-on:
    backgroundColor: "{colors.live}"
    textColor: "{colors.live}"
  button-go:
    backgroundColor: "{colors.live}"
    textColor: "{colors.go-ink}"
    typography: "{typography.chrome}"
    rounded: "{rounded.panel}"
    padding: "0 12px"
    height: "30px"
  annunciator-tile:
    backgroundColor: "{colors.panel-2}"
    textColor: "{colors.ink-2}"
    typography: "{typography.readout}"
    rounded: "{rounded.panel}"
    padding: "3px 10px"
    width: "86px"
    height: "38px"
  annunciator-tile-lit:
    textColor: "{colors.live}"
  annunciator-tile-caution:
    textColor: "{colors.caution}"
  annunciator-tile-warn:
    textColor: "{colors.warn}"
  input-field:
    backgroundColor: "{colors.panel-2}"
    textColor: "{colors.ink}"
    typography: "{typography.chrome}"
    rounded: "{rounded.panel}"
    padding: "8px 10px"
  select-field:
    backgroundColor: "{colors.panel-2}"
    textColor: "{colors.ink-2}"
    typography: "{typography.chrome}"
    rounded: "{rounded.panel}"
    padding: "0 25px 0 8px"
    height: "28px"
  nav-tab:
    backgroundColor: "transparent"
    textColor: "{colors.ink-3}"
    typography: "{typography.chrome-label}"
    padding: "0 6px"
    height: "34px"
  nav-tab-on:
    textColor: "{colors.live}"
  tree-node:
    backgroundColor: "transparent"
    textColor: "{colors.ink-2}"
    typography: "{typography.chrome}"
    rounded: "{rounded.panel}"
    padding: "5px 8px"
  tree-node-on:
    textColor: "{colors.live}"
  dialog-card:
    backgroundColor: "{colors.panel-1}"
    textColor: "{colors.ink}"
    typography: "{typography.chrome}"
    rounded: "{rounded.overlay}"
    padding: "18px"
    width: "min(560px, 92vw)"
  prompt-strip:
    backgroundColor: "{colors.panel-1}"
    textColor: "{colors.ink}"
    typography: "{typography.chrome}"
    rounded: "{rounded.overlay}"
    padding: "7px 8px 7px 10px"
  proposal-widget:
    backgroundColor: "#4fd1e01f"
    textColor: "{colors.ink}"
    typography: "{typography.content}"
    rounded: "{rounded.panel}"
    padding: "3px 10px 8px"
  proposal-widget-tag:
    textColor: "{colors.live}"
    typography: "{typography.chrome-label}"
    padding: "5px 10px 0"
  segmented-control-end:
    backgroundColor: "transparent"
    textColor: "{colors.ink-2}"
    typography: "{typography.chrome}"
    rounded: "{rounded.panel}"
    padding: "0 9px"
    height: "28px"
  context-readout:
    backgroundColor: "transparent"
    textColor: "{colors.ink-3}"
    typography: "{typography.chrome}"
---

# Design System: Aether

## Overview

**Creative North Star: "The Flight Deck"**

Aether is a glass-cockpit instrument for writing LaTeX. The whole application is
one anti-glare graphite panel, and the compiled PDF is the only bright object in
the room — the same relationship a night-flying cockpit has to the world outside
the canopy. Nothing on screen is decoration. Every mark is either a surface that
holds something, a hairline that divides two regions, or a live readout you could
act on.

Density is high and deliberately so: a 44px status strip, 33–34px chrome rows, a
26px edit bar. The author sits with this for hours, so the chrome compresses to
leave the document its space, and it earns legibility from weight, case and
tracking rather than from size. Rank in the chrome is never signalled by making
something bigger. The one place scale changes is where the register changes —
from chrome to instrument readout, or from chrome to the author's own source text.

The world's grammar is instrument grammar. State changes happen in place: a tile
lights, a colour resolves, a count settles. Nothing slides in, nothing bounces,
no spinner travels across the screen. The single element permitted to travel is
the position-axis marker, because the thing it reports — where you are in a
continuous document — is itself continuous.

**Key Characteristics:**
- Anti-glare graphite ground; the document page is the only white surface
- Avionics signal set: cyan live, amber caution, red warning, green confirmed
- Signal colour only where something is live or actionable, never as decoration
- One chrome type size (13px); rank from weight, case and letterspacing
- Hairline graticule rules divide every region; 1px borders, 3px radius
- Tabular numerals everywhere a number can change
- No elevation on bordered surfaces; the paper page is the single exception
- State changes resolve in place over 140ms; only the position marker travels
- Model proposals render as bordered, state-labelled widgets beside the buffer;
  the buffer holds only text the author accepted

## Colors

A graphite instrument ground carrying a four-signal avionics set, plus one pure
white reserved entirely for paper.

### Primary
- **Instrument Cyan** (`{colors.live}`): the live/informational signal. It marks
  the compile action (the only filled control in the strip), a lit BUILD tile, the
  active file, the active sidebar tab, the caret, the focus ring, the position-axis
  marker, and the border of a focused field. Cyan on screen means *this is live,
  or pressing it does something.*

### Secondary
- **Caution Amber** (`{colors.caution}`): a compile finished with warnings, an
  unsaved-tab dot, a search match in the PDF, brackets and numerals in the source.
- **Warning Red** (`{colors.warn}`): errors — the ERR tile above zero, the error
  line's inset bar in the editor, error rows in the problem bar, misspellings.
- **Confirmed Green** (`{colors.ok}`): a zero-error result, strings in the source,
  additions in a diff. Green never appears as an idle decoration; it only reports
  something that came back clean.

### Neutral
- **Panel Ground** (`{colors.panel-0}`): the deepest surface — the app body, the
  editor field, the PDF well, code blocks inside the assistant.
- **Panel Raised** (`{colors.panel-1}`): chrome bands and side surfaces — status
  strip, sidebar, file tabs, edit bar, PDF bar, assistant column, dialog cards.
- **Panel Inset** (`{colors.panel-2}`): recessed controls and hover states — the
  annunciator cell at rest, select and text inputs, row hover.
- **Panel Pressed** (`{colors.panel-3}`): the active/pressed state of a control.
- **Graticule** (`{colors.rule}`): the hairline that divides every region, and the
  default 1px control border.
- **Graticule Bright** (`{colors.rule-hi}`): the emphasised hairline — hovered
  control borders, dialog and menu edges, the scrollbar thumb under the cursor.
- **Readout Ink** (`{colors.ink}`): primary text — source code, active tab, values.
- **Secondary Ink** (`{colors.ink-2}`): supporting chrome text and assistant prose.
- **Dim Ink** (`{colors.ink-3}`): labels, placeholders, at-rest tile labels, hints.
- **Panel Text on Signal** (`{colors.go-ink}`): the near-black used for text sitting
  on a filled cyan control, so the filled state stays the darkest text on screen.
- **Paper** (`{colors.doc}`): the PDF page, and nothing else.

### Named Rules

**The Signal Discipline Rule.** Cyan, amber, red and green appear only on an
element that is live or actionable. Never a decorative accent, never a border for
its own sake, never a brand flourish. Audit test: point at any coloured pixel and
name what it reports or what pressing it does. If you cannot, it is decoration and
must come out.

**The One Bright Surface Rule.** The compiled page is the only pure white object
in the interface. No card, no panel, no modal may go white; raised chrome climbs
the graphite ladder (`panel-1` → `panel-2` → `panel-3`) instead.

**The Dimmed-Signal Rule.** When a signal colour needs to fill an area rather than
mark a stroke, it is used at ~12% alpha (`--live-dim`, `--caution-dim`,
`--warn-dim`) with a matching border mixed at 26–42%. Full-strength signal is
reserved for strokes, text and one filled primary control.

**The Light Rendition Rule.** The light theme is the same instrument under daylight,
not a second palette: the graphite ladder inverts and the signals *darken* to hold
contrast against a light ground (cyan deepens to a teal, green to a forest, amber
to a brass). Signal roles never swap, and no signal is re-hued between themes.

## Typography

**Chrome Font:** Archivo (variable 100–900, self-hosted, with system-ui fallbacks)
**Readout / Content Font:** JetBrains Mono (variable 100–800, self-hosted, with
ui-monospace fallbacks)

**Character:** Archivo is a neutral grotesque with tight, even colour that survives
being set small, all-caps and letterspaced — the face on a panel label. JetBrains
Mono carries every number and every character the author typed, so the two faces
split cleanly: Archivo is the instrument's own voice, the mono is data.

### Hierarchy

Three registers, and only three:

- **Chrome** (Archivo, 500, 13px, 1.45): every chrome element without exception —
  buttons, tabs, tree rows, status text, hints, dialog body copy, assistant prose.
- **Chrome Label** (Archivo, 600, 13px, 0.14em, uppercase): annunciator labels,
  sidebar tabs, section headings inside dialogs, the assistant header, the FIX
  action. Same size as chrome; rank comes entirely from weight, case and tracking.
- **Chrome Ident** (Archivo, 700, 13px, 0.13em, uppercase): the product mark and
  project path at the far left of the strip — the highest-ranked chrome text, still
  13px.
- **Readout** (JetBrains Mono, 500, 16px, 1, tabular): the instrument's data layer —
  annunciator values, page counters, zoom, match counts, word counts. This is the
  one step up in size in the entire interface, and it exists because a number you
  read across a desk is not chrome.
- **Content** (JetBrains Mono, 400, 14px, 1.75): the author's own text — the editor
  buffer, code blocks in the assistant, diff panes. Set at reading measure with a
  generous 1.75 leading for long sessions.

The readout register is for a value sitting in its own cell that you read across a
desk — an annunciator value, a page counter, a zoom. Numerals inside a chrome
sentence (the edit bar's word and spelling counts, the assistant's context readout)
stay at chrome size and take tabular numerals only; they are chrome that happens to
contain a number, not the instrument's data layer.

### Named Rules

**The One Chrome Size Rule.** Every chrome element is 13px. Rank is expressed by
weight (500 → 600 → 700), by case, and by letterspacing (0 → 0.11em → 0.14em) —
never by a size ramp. A new chrome element that wants to be bigger is asking for
the wrong thing; give it weight and caps instead.

**The Three Registers Rule.** Size changes only when the register changes: 13px
chrome, 16px mono readout, 14px mono content. There is no fourth size, and no
gradient between them. A number the machine reports is a readout; a character the
author typed is content; everything else is chrome.

**The Tabular Numeral Rule.** Every numeral that can change while the author
watches is tabular (`font-variant-numeric: tabular-nums`, applied globally via
`"tnum" 1` and per-element on every readout). Digits must not shift the layout
when a build timer ticks or a word count rolls over.

## Layout

The application is a full-height flex column that never scrolls as a whole: a
fixed 44px status strip, then a CSS grid filling the remaining height. The grid's
columns are the panes, separated not by gaps but by the surfaces themselves — the
grid's background is the graticule colour, so the 1px seams between panes are the
grid showing through.

Column sets are declared per state rather than computed: editor + axis + PDF at
rest, with a 216px sidebar prepended when files are shown and a 352px assistant
column appended when the assistant is open. The axis column is a fixed 11px
gutter carrying a 2px rule; it is the drag handle for resizing as well as the
position indicator.

Internal rhythm is tight and instrument-scaled: chrome rows at 33–34px, the edit
bar at 26px, annunciator cells at 86×38px, controls at 28px (30px for the primary
action). Horizontal padding runs 4–12px in chrome bands and 12–18px in reading
surfaces; the assistant chat and dialogs are the only places padding reaches 14–18px.

Responsive behaviour collapses by priority rather than by reflow. Below 900px the
grid becomes a single column: the sidebar, axis and PDF pane are removed from the
layout and a Source/PDF pane-swap control appears in the strip; the optional
controls (engine select, root, theme, assistant, auto) and two annunciator tiles
are dropped so the compile action survives at every width. Below 420px a third
tile drops and the tiles narrow to 74px. The editor pane additionally declares its
own container query (`container-type: inline-size`), so the keyboard-hint strip
and spell state yield at 620px and 440px of *pane* width rather than viewport width.

**The Compile Survives Rule.** When width runs out, everything optional yields
before the primary action. The compile button is the last control standing.

## Elevation & Depth

This system is flat by construction. Depth comes from a four-step graphite
ladder and 1px hairlines, never from shadow. Bordered surfaces — tiles, buttons,
inputs, dialog cards, menus, panes — carry **no** `box-shadow` at any state; the
hairline plus the tonal step is the entire depth vocabulary. Hover raises a
surface by moving it one rung up the ladder and brightening its hairline, not by
lifting it.

There is exactly one exception, and it is a material argument rather than a style
choice: the PDF page is paper, it has no border, and it floats in a well. It
carries a shadow so it reads as a physical sheet.

### Shadow Vocabulary
- **Paper** (`box-shadow: 0 2px 4px #0006, 0 14px 30px #0008`): the PDF page on the
  dark panel. A tight contact shadow plus a wide ambient one.
- **Paper, light rendition** (`box-shadow: 0 1px 2px #0f172a1f, 0 8px 24px #0f172a24`
  with `outline: 1px solid #0f172a14`): the same sheet under daylight, where the
  page and its ground are close in value and the sheet needs an edge.
- **Modal scrim** (`background: #070A0Cd9; backdrop-filter: blur(3px)`): the only
  blur in the system, and only behind a dialog.

Two tokens carry this material. `--edge-doc` (`#0f172a14`) is the page's hairline
under the light rendition, where page and ground sit too close in value for the
shadow alone to find the edge. `--shadow-doc` (`#0006`) is the near-black
separation ink — the same value as the paper contact shadow, and in the shipped
build its only use is the 1px dark outline that lifts a dialog card off the scrim.
Both replaced undocumented literals. The dark-rendition page shadow still writes
its own literals rather than drawing on the token it was named for.

### Named Rules

**The No-Lift Rule.** If a surface has a border, it has no shadow. Elevation is
expressed by tonal step and hairline brightness. The only shadowed object in the
interface is the PDF page, because it is paper.

## Shapes

Panels are machined, not rounded: a single 3px radius (`{rounded.panel}`) on
every control, tile, field, tree row and code block. Overlays that float free of
the grid — dialog cards, context menus, the autocomplete list — step up to 4px.
Focus rings sit at 2px. There is no large radius anywhere, and no pill.

The scale is a set of values, not a requirement that all four corners agree. Where
two controls are joined into one object, the pair takes the radius on its outer
corners only and squares the seam between them: the Source/PDF pane swap rounds
`3px 0 0 3px` and `0 3px 3px 0`, with the second segment pulled back 1px so the
two share a single hairline. The value is still the 3px machined radius; only its
distribution changes.

**The Outer Corners Rule.** A segmented control rounds its outside and squares its
inside, so the group reads as one machined object rather than two buttons that
happen to touch. Per-corner radii are legitimate only for this purpose, and only
using values already on the scale.

Borders are always exactly 1px and always a graticule token; 1.5px is used only
for *indicator* edges that mark state (the active file tab's top edge, the active
sidebar tab's underline, the focus outline). Region seams are drawn by the grid
background rather than by borders on the panes, which keeps every division to a
true hairline with no doubling.

Icons are an authored 16-viewbox SVG sprite defined once in the document and used
by reference: 1.5px stroke, round caps and joins, no fill, rendered at 15px in
chrome and 13px inside dense rows. Every icon is geometric — circles, rectangles,
straight runs — consistent with the instrument face.

## Components

### Buttons
- **Shape:** machined corners (3px); 1px hairline border; 28px tall.
- **Ghost (default):** transparent ground, dim-ink label, graticule border. Hover
  steps the ground to Panel Inset, brightens the border, and raises the label to
  full Readout Ink. Active steps to Panel Pressed.
- **Bare:** the same button with a transparent border, used in dense icon rows; the
  border appears on hover rather than being permanently drawn.
- **Toggled on:** cyan label on a 12%-cyan field with a 42%-cyan border — the
  dimmed-signal treatment, never a full fill.
- **Primary (`go`):** the only filled control in the interface. Solid cyan ground,
  near-black label, 700 weight, uppercase, 0.06em tracking, 30px tall. Hover mixes
  8% ink into the fill rather than changing hue. It carries its shortcut inline as
  a `kbd` at 62% opacity. There is at most one per region.
- **Disabled:** 40% opacity, not-allowed cursor. No colour change.
- **Focus:** a 1.5px cyan outline at 1.5px offset, global to every focusable element.

### Inputs / Fields
- **Style:** Panel Inset ground, 1px graticule border, 3px radius, dim-ink
  placeholder. Selects carry a chevron from the sprite, positioned absolutely, and
  suppress the native appearance.
- **Focus:** the border becomes cyan over 140ms. No glow, no ring growth, no shift.
- **The PDF find field** is the one field that changes size: it widens from 98px to
  132px on focus-within and its wrapper border goes cyan.

### Navigation
- **Sidebar tabs:** mixed-case 13px at 600 weight, dim ink — the one chrome label
  not set uppercase, because four tracked uppercase labels do not fit 216px — with a 1.5px transparent
  bottom edge. Active raises the label to cyan and lights the bottom edge cyan.
- **File tabs:** 13px chrome on Panel Raised with graticule separators and a 1.5px
  transparent top edge. Active drops the tab's ground to Panel Ground (making it
  continuous with the editor below it), raises the label to Readout Ink, and lights
  the top edge cyan. Unsaved work shows as a 5px amber dot, never a changed label.
- **Tree rows:** 13px chrome, dim-ink icons, 3px radius. Hover fills Panel Inset;
  the open file fills 12% cyan with a cyan label and cyan icon.

### Cards / Containers
- **Dialogs:** Panel Raised card, 4px radius, a bright-graticule 1px border plus a
  1px dark outline for separation from the scrim, 18px padding, 12px internal gap.
  Width `min(560px, 92vw)`, or `min(860px, 94vw)` for diff views. Heading is
  uppercase 13px/700 at 0.12em. The scrim is near-black at 85% with a 3px blur, and
  the card sits 14vh from the top rather than centred, so it reads as pulled down
  from the strip.
- **Context menu:** Panel Raised, 4px radius, bright-graticule border, 4px padding.
  Rows fill 12% cyan with a cyan label on hover.

### Annunciator Row (signature)
Four fixed 86×38px cells — BUILD, PG, ERR, WRD — sitting at the right of the status
strip. Each is an uppercase 13px/600 label at 0.14em over a 16px tabular mono
value. At rest a cell is Panel Inset with a transparent border and dim-ink label:
*unlit graphite until it has something to say.*

States change the cell in place and never change its size or position:
- **Lit** (cyan): 12% cyan ground, 32% cyan border, cyan label and value. BUILD
  holds this while counting elapsed tenths.
- **Confirmed** (green value only): a zero-error result. The cell stays graphite —
  a clean result does not need to light up.
- **Caution** (amber): 12% amber ground, 30% amber border, amber label and value.
- **Warning** (red): 12% red ground, 36% red border, red label and value.

**The Instrument State Rule.** An annunciator resolves in place. No tile moves, no
tile resizes, nothing reflows around it, and no spinner travels. The panel changes
state the way an instrument does.

### Position Axis (signature)
The 11px gutter between editor and PDF, holding a 2px vertical graticule rule and a
3px full-width cyan marker. The marker reports the same location in both panes and
is the only element in the system permitted to travel — it eases over 220ms and
sits at 40% opacity when idle, rising to full while tracking. Hovering the gutter
brightens its rule, because the gutter is also the resize handle.

### Editor Surface
CodeMirror themed onto the panel: Panel Ground field, 14px mono at 1.75, cyan
2px caret, tabular gutter numerals at 13px. Syntax follows the signal set —
commands and keywords cyan, brackets and numerals amber, strings green, comments
dim italic. An error line carries a 2px inset red bar and a 12%-red wash. Misspellings
get a wavy red underline at 72%, offset 3px, with ink-skipping disabled.

### Assistant Column
A 352px Panel Raised column. The author's messages sit right-aligned at 88% width
on a 12%-cyan field with a 26%-cyan border; Claude's replies are left-aligned with
no fill, marked only by a graticule rule down the left edge — the reply is the
transcript, not a bubble. A streaming reply carries a 7×13px cyan block cursor that
blinks in two steps. Code inside a reply drops to Panel Ground in a bordered 14px
mono block.

### ⌘K Prompt Strip (signature)
The instruction bar for editing with Claude. It is not a dialog over the document:
it is absolutely positioned inside the editor pane and anchored above the selection,
inset 12px from both pane edges, so the text being edited stays where the author is
looking. Panel Raised ground, a full-strength 1px cyan border — the one container in
the system bordered in signal at full strength, and it earns it because the strip is
live and waiting for input — with the 4px overlay radius. One row holds the cyan
sprite mark, a borderless transparent 13px input, a cyan tabular state readout
(`asking…`, `refining…`), an `Esc` ghost button and the filled cyan primary, which
reads `Ask` and becomes `Accept` once a proposal is on screen. Under the row, a 13px
dim-ink hint line carries the selection size, the attempt counter (`attempt 2 of 2 ·
⌥↑ ⌥↓ to compare · ↵ accepts`) and any error, prefixed `⚠`. The strip enters with
`kbar-in`: 140ms, opacity from zero with a 3px downward settle.

This replaced a centre-screen modal and its two-column comparison. The modal is
gone; the diff pane survives and now belongs solely to the revision viewer.

**The Text Stays Put Rule.** An affordance that edits document text is anchored to
that text — inside the pane, against the selection — never centred in a scrim. If
the author has to look away from the words to change the words, the container is
wrong.

### Proposal Widget (signature)
Claude's proposed replacement, streaming in live. It is a CodeMirror **line widget**
— a DOM node sitting between two lines — and deliberately not buffer text. The body
is 14px mono content at 1.75 on a 12%-cyan field with a 46%-cyan hairline and the 3px
machined radius, placed directly under the selection it would replace and inset clear
of the gutter. It carries one uppercase 13px/600 label at 0.14em in cyan reading
PROPOSED — a state label in the annunciator register, naming what the block *is*.
While the proposal is on screen the original stays in place and dims to 42% opacity
under a strikethrough tinted at 55% warning red, so old and new are legible at once:
struck above, lit below. Accepting replaces the range in one undo step; Esc leaves no
trace of either.

**The Nothing Lands Unaccepted Rule.** Generated text renders in a widget, never in
the buffer. A character the author has not accepted must never be undoable, savable
or compilable. Visually this means a proposal always carries its own field, hairline
and state label, so it can never be mistaken for text the author wrote.

### Segmented Control
The Source/PDF pane swap that appears below 900px. Two ghost buttons joined into one
object by the Outer Corners Rule. The pressed segment takes the dimmed-signal
treatment — cyan label on 12% cyan with a 42% cyan border — and raises its z-index so
its border wins at the shared seam.

### Context Readout
A right-aligned dim-ink line in the assistant header reporting what the last message
actually sent: file count, characters sent (`4.2k sent`), and how many files the
per-file dedupe skipped (`2 unchanged`). 13px chrome at 500 weight with tabular
numerals, and with the header band's uppercase and 0.12em tracking explicitly reset
to none — it is a statement of fact, not a second label competing with the header's
own. A `help` cursor and a title attribute name the files.

### Motion
A single easing curve (`cubic-bezier(.2,.8,.25,1)`) and a single duration (140ms)
govern every state change, applied to colour, border-colour and background only.
The position marker is the one exception at 220ms, because it moves through space.
A transient overlay may announce its arrival once: the ⌘K strip's `kbar-in` fades in
over the same 140ms with a 3px downward settle. That is the full extent of entrance
animation in the system, and it is available to overlays only.
`prefers-reduced-motion: reduce` collapses every animation and transition to 0.01ms
and parks the marker, transitioning only its opacity.

## Do's and Don'ts

### Do:
- **Do** keep every chrome element at 13px and express rank with weight (500/600/700),
  uppercase, and letterspacing (0.04em–0.14em).
- **Do** reserve 16px mono for numbers the machine reports and 14px mono for text the
  author wrote.
- **Do** make numerals tabular anywhere the value can change while the author watches.
- **Do** fill an area with a signal colour at ~12% alpha and border it at 26–42%;
  save full-strength signal for strokes, text, and the single filled primary control.
- **Do** divide regions with 1px graticule hairlines, and let the grid background
  draw the seams between panes.
- **Do** resolve state in place — light a tile, settle a count, shift a border colour.
- **Do** use the 3px machined radius for controls and 4px only for free-floating
  overlays.
- **Do** drop optional chrome at narrow widths so the compile action always survives.
- **Do** draw new icons into the sprite at 16 viewbox, 1.5px stroke, round caps,
  no fill.
- **Do** anchor an affordance that edits document text to that text — inside the
  pane, above the selection — rather than centring it in a scrim.
- **Do** render generated text as a bordered, state-labelled widget outside the
  buffer; the buffer holds only what the author has accepted.
- **Do** round only the outer corners of a segmented control (`3px 0 0 3px` and
  `0 3px 3px 0`) so its segments read as one machined object.

### Don't:
- **Don't** put a signal colour on anything that is not live or actionable. No
  coloured borders for emphasis, no accent rules, no brand-cyan headings.
- **Don't** add a shadow to a bordered surface. The PDF page is the only shadowed
  object, and only because it is paper with no border.
- **Don't** introduce a fourth type size or scale a chrome element up to signal
  importance.
- **Don't** let a second white surface onto the screen; raised chrome climbs the
  graphite ladder instead.
- **Don't** animate anything into place on load, slide a panel, or send a spinner
  across the screen. The position-axis marker is the only element that travels. A
  transient overlay may fade and settle ≤3px over 140ms on appearing; persistent
  chrome may not.
- **Don't** let a tile, control, or row resize or reflow when its state changes.
- **Don't** ship more than one filled primary control in a region — where a
  transient overlay is its own region, so the strip's Compile and the prompt
  strip's Accept legitimately coexist on screen.
- **Don't** stream generated text into the editor buffer, and don't show a proposal
  without the field, hairline and state label that separate it from the author's
  own writing.
- **Don't** use a radius above 4px or a pill shape anywhere. Per-corner radii are
  for joining segments into one control, not for shaping a single element.
