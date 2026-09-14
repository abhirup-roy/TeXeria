---
version: 1
slug: "public-index-html"
primary_target: "public/index.html"
related_targets: ["public/app.js","public/style.css"]
---

Scope: the Aether application shell — editor, PDF pane, assistant, sidebar, chrome.
Visitor mode: Operate. Audience: one researcher writing a thesis and papers on
their own machine, often for hours, often late. Task: write LaTeX, compile, read
the PDF, ask Claude, never lose work. Constraints: no build step, no runtime
dependencies, vanilla JS on vendored CodeMirror 5 and pdf.js; every existing
feature survives; `node --test tests/` keeps passing.

## Direction contract

THESIS: Aether is an instrument, not a document viewer with a toolbar bolted on.
Every fact on screen is a live, exact readout you could act on. It refuses the
arrangement every LaTeX editor ships — a row of unlabelled icons above a neutral
split pane — and replaces it with a panel whose state is legible at a glance
from across a desk.

OWN-WORLD: Anti-glare graphite panel; the document is the only bright surface in
the room. Signal set follows avionics convention and nothing else: cyan for live
and informational, amber for caution, red for warning, green for confirmed. Those
colours appear ONLY on elements that are live or actionable — never as decoration,
never as a border for its own sake. All chrome runs at one type size; rank comes
from weight, case and letterspacing, never a size ramp. Hairline graticule rules
divide regions. Numerals are tabular everywhere. Annunciator tiles change state
in place and never move.

STORY: The author understands the whole machine's state without hunting for it —
what is compiling, where they are in the document, what is wrong and on which
line. They believe the thing is precise and that nothing they wrote is at risk.
They act by writing, by pressing compile, and by asking Claude for help they then
review.

FIRST VIEWPORT: A graphite panel edge to edge. Across the top, a single 44px
status strip: the project and root document set in letterspaced caps at left, and
at right a row of annunciator tiles — BUILD, PG, ERR, WRD — each a fixed-width
cell with a caps label above a tabular numeral, unlit graphite until it has
something to say. Below, three regions divided by hairline rules: a 216px sidebar
at left, the source editor at centre holding reading measure, and the PDF pane at
right at true page proportion, the one white object on screen. The primary action
— compile — is the only filled control in the strip, cyan, top right. A 2px
position axis runs down the gutter between editor and PDF, carrying a marker that
shows the same location in both.

FORM: Flight Deck — glass-cockpit avionics and modern instrument HMI. Candidate 1
of my ordered grounded list, presented as IMPECCABLE'S PICK and chosen by the user
over the assigned candidate 7 (Imprint). Seed key 0112e2b7.

SIGNATURE INTERACTION: The annunciator row resolves a build in place. On compile,
BUILD lights cyan and counts elapsed tenths; on completion ERR settles to its
count — green at zero, red above it — and PG updates to the page the viewport
holds. No tile moves, nothing reflows, no spinner travels across the screen. The
panel simply changes state, the way an instrument does.

MOTION GRAMMAR: State changes happen in place over 120–160ms on an ease-out
curve. Nothing slides, bounces or fades in on load. The only element that travels
is the position-axis marker, which moves continuously because the thing it
reports is continuous. `prefers-reduced-motion` parks the marker and makes every
state change instant.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
