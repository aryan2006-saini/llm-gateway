# Console: page-by-page plan

Goal: every page answers one question at a glance, and nothing is cut off, squeezed or lost on any screen.

## Rules for every page

1. **Sizes checked:** 320, 390, 768, 1024, 1440, 1920 and 2560 px wide, and a phone on its side (844 by 390).
2. **No information is dropped on small screens.** A table that does not fit becomes a list with the same facts. It may be reordered or folded, never removed.
3. **Layouts respond to their container,** not only to the window.
4. **Wide screens are used.** Content gets more room or a second column, not longer lines of text.
5. **Touch targets are at least 44 px** on touch screens. Nothing depends on hover.
6. **Text can grow to 200%** without loss. Safe areas on phones with a notch are respected.
7. **First screen first.** The answer to the page's question is visible without scrolling on a laptop, and near the top on a phone.

## Pages

| Page | Question | Known weaknesses to fix |
|---|---|---|
| Sign in | How do I get in? | Sits in the top left corner of a large empty screen |
| Shell | Where am I, is it live? | The list of pages must fit a 320 px screen; wide screens leave margins unused |
| Live | How are requests routed right now? | Key figures take half a phone screen before the diagram; the strip diagram appears on mid-size screens where the full one could fit; request table drops columns |
| Teams | Who is close to a limit? | Columns vanish below 1024 px; much empty space with few teams |
| Models | What happens when a provider fails? | Track uses little of the width; two lists repeat the same state |
| Playground | Who answers me, and what does it cost? | The answer is below a long form on phones; result area looks empty before the first request |
| Evals | Which model can I trust with this task? | New page |

## Results

The look is "Glass", chosen from seven drafts. It came with one condition: separate pages with a menu that reaches all of them, not one long page.

| Page | Result |
|---|---|
| Teams | Rows with every fact at every width; share of budget as a ring with a month-end tick; thin bars for the per-minute limits; detail beside the list from 90rem, in a sheet below |
| Models | One track per model name with state, prices and recent attempts at each stop, and a sentence such as "anthropic now, then ollama"; two tracks side by side on very wide screens, vertical on phones; the provider table is gone |
| Playground | Side by side from 48rem; on phones sending brings the answer to the top; route shown before the first request; system message, max tokens, streaming and curl are folded |
| Sign in | One glass card in the middle of the map, on every screen |
| Shell | A glass sidebar from 1024 px; below that a glass bar at the bottom edge, on phones with four pages and "More". Every page is one or two presses from every other |
| Live | One real request on a map, step by step, with what went over the wire. Fits a laptop without scrolling; on phones the way runs from top to bottom and the panel follows |
| Traffic | Figures of the last minute and the track diagram with every route. On phones one model at a time |
| Requests | The table alone, as high as the window. It becomes a list with every column on phones |
| Evals | One figure answers the question: a row per candidate, a column each for the suites, latency and cost per pass, with a sentence on what is too close to call. From 72rem of its own width it is a table with the names once, below that two columns or one with the names repeated and every fact kept. Filters are two by two on phones; a case and the form for a new run open in sheets |
