# Design system

The console looks like a map with the controls floating over it. A request is a trip: it starts at an app, passes the gateway, and is rerouted when a road is closed. The live map is the only expressive element. Every other page is quiet: a grey page, white cards, and the same floating menu.

It follows Apple's Liquid Glass guidelines without copying an Apple app.

Code: tokens in `console/src/styles/`, components in `console/src/components/ui/`.

## Principles

1. **State has three carriers.** Colour, shape and words. Remove any one and the reader still knows.
2. **Colour has a job.** It shows a state, a team, or with blue what can be pressed or is selected.
3. **Show the figure.** Bars and diagrams sit next to the number they draw.
4. **Old data beats no data.** When the connection drops, pages keep their content and the menu says so.
5. **Glass floats, content does not.** Only what lies above the page is glass: the menu, the map's controls and its panel. Cards, tables and sheets are solid, and glass never lies on glass.

## Tokens

There are three levels in `tokens.css`. A component never uses a primitive.

| Level | Example | Rule |
|---|---|---|
| Primitive | `--mist-100` | A raw OKLCH value, used only inside `tokens.css` |
| Semantic | `--panel` | Names a role. Each theme sets its own value |
| Component | `--meter-groove` | Ties a role to one part |

Tailwind's own colours, radii, shadows and type sizes are removed in `index.css`. A class such as `bg-red-500` produces nothing.

### Surfaces and ink

Values are OKLCH: lightness, chroma, hue. The dark theme has its own steps and is not an inversion.

| Class | Light | Dark | Role |
|---|---|---|---|
| `bg-panel` | 0.958 0.004 250 | 0.17 0.006 260 | The page |
| `bg-surface` | 1 0 0 | 0.235 0.008 260 | Cards, fields, sheets |
| `bg-surface-sunken` | 0.978 0.003 250 | 0.212 0.007 260 | Table headers, quotes |
| `bg-surface-hover` | 0.978 0.003 250 | 0.262 0.009 260 | Pointer over a row |
| `bg-surface-selected` | 0.935 0.026 255 | 0.278 0.035 258 | Selected row |
| `bg-selected` | 1 0 0 | 0.42 0.012 260 | Selected part of a segmented control |
| `text-ink` | 0.205 0.012 255 | 0.94 0.004 260 | Text |
| `text-ink-muted` | 0.43 0.018 250 | 0.74 0.01 260 | Labels, hints, units |
| `text-accent` | 0.52 0.19 259 | 0.72 0.14 252 | Links, focus ring, normal meter level |
| `border-rule` | 0.905 0.006 250 | 0.345 0.009 260 | Dividers |
| `border-rule-strong` | 0.57 0.018 250 | 0.58 0.012 260 | Edges of controls, at least 3:1 |
| `bg-action` | 0.52 0.19 259 | 0.52 0.19 259 | Primary button, current page |
| `bg-track` | 0.82 0.01 250 | 0.345 0.009 260 | Unlit track in diagrams |

### Glass and map

| Token | Role |
|---|---|
| `--glass`, `--glass-edge`, `--glass-shadow` | The `glass` class: a see-through fill, a light edge, a soft shadow, and a 24 px blur of what is behind |
| `--glass-press` | Hover and code blocks on glass |
| `bg-chip` | Names and headings that lie directly on the map. Nearly solid |
| `--map-*` | Land, blocks, parks, water, sand, roads and unused ways |
| `--place-*` | App, gateway, Redis, and a provider that is unused, answered or failed. The same in both themes, with white icons |

With "reduce transparency" or "increase contrast" switched on in the system, glass becomes solid.

### Signals

| Class | Light | Dark | Shape | Meaning |
|---|---|---|---|---|
| `signal-clear` | 0.53 0.13 150 | 0.74 0.15 150 | Disc | Working |
| `signal-caution` | 0.61 0.128 73 | 0.8 0.14 80 | Triangle | Working differently: failed over, limited, being tested |
| `signal-stop` | 0.54 0.19 27 | 0.66 0.19 25 | Square with a bar | Not working |
| `signal-off` | 0.57 0.018 250 | 0.58 0.012 260 | Ring | Unknown, skipped or connecting |

`lib/signals.ts` decides which circuit, attempt outcome or request gets which lamp. Pages do not decide it again.

### Lines

Teams take these in the order of `state.teams`. The order is part of the palette.

| Token | Name | Light | Dark |
|---|---|---|---|
| `--line-1` | Blue | 0.62 0.2 265 | 0.56 0.2 260 |
| `--line-2` | Claret | 0.41 0.17 345 | 0.7 0.2 345 |
| `--line-3` | Teal | 0.6 0.102 205 | 0.62 0.1 195 |
| `--line-4` | Indigo | 0.4 0.2 290 | 0.7 0.15 285 |
| `--line-5` | Brown | 0.48 0.11 55 | 0.61 0.1 55 |
| `--line-6` | Purple | 0.55 0.2 315 | 0.57 0.15 315 |
| `--line-none` | Neutral | 0.57 0.018 250 | 0.58 0.012 260 |

Teams 7 to 12 reuse the hues as a hollow ("cased") line. Later teams, and teams that are in the log but no longer configured, are neutral. Get a line from `useTeamColor()`, never from an index of your own.

### What the test checks

`tokens.test.ts` reads `tokens.css` and fails for a theme where:

- text has less than 4.5:1 on any surface, or on glass over any part of the map, or a lamp, line, focus ring or control edge less than 3:1;
- two lines are closer than 15 in OKLab (times 100), or 8 with simulated protanopia or deuteranopia;
- a line is closer than 10 to a green, amber or red lamp;
- a colour lies outside sRGB.

Blue-yellow colour blindness (tritanopia) is not covered, which is one more reason to print the team's name.

## Type

The system font: San Francisco on Apple devices, Segoe UI or Roboto elsewhere. Nothing has to be downloaded. `tabular-nums` is on for the whole page.

| Class | Size | Use |
|---|---|---|
| `text-xs` | 12 | Labels inside diagrams and the menu on phones |
| `text-sm` | 14 | Tables, field labels, hints |
| `text-base` | 15 | Body, controls |
| `text-lg` | 17 | Panel titles, inputs on touch screens |
| `text-xl` | 22 | Titles on the map, figures |
| `text-2xl` | 28 | Page title on phones |
| `text-3xl` | 36 | Page title |

Weights: 400 for text, 500 and 600 for controls, figures and panel titles, 700 for page titles. Sentence case everywhere.

## Spacing, radius, elevation

Spacing uses Tailwind's 4 px scale: 16 between panels, 20 inside them, 8 to 12 between cells. Controls are 40 px high, and 44 px when the pointer is coarse.

| Role | Radius | Elevation |
|---|---|---|
| `rounded-marker` | 4 px | None. Line markers |
| `rounded-control` | 12 px | None. Fields, code |
| `rounded-surface` | 22 px | None, the grey page sets it off. Panels |
| `rounded-overlay` | 28 px | `shadow-sheet`. Side sheet, the glass panel |
| `rounded-full` | | Buttons, meters, segmented controls, bars of glass |

Corners are concentric: what sits in a rounded shape has that shape's radius less the gap between them. Only things that float have a shadow.

## Responsive rules

| Tool | What it does |
|---|---|
| `page-x`, `page-width` | Fluid side margins (16 to 48 px) that respect notches; content up to 2560 px. Text keeps `max-w-prose` |
| `short:` | Less than 30rem high, such as a phone on its side. Tighter vertical space |
| `table-list:` | A `DataTable` with `narrow` is showing its list form |
| `@container` | Preferred over window breakpoints inside panels |

**Navigation.** Every page is one press away from every other page, and no page is part of another.

| Window | Menu |
|---|---|
| From 64rem | A glass sidebar with all seven pages, the connection, the theme and sign out |
| 40 to 64rem | All seven pages in a glass bar at the bottom edge; name, connection, theme and sign out in one at the top |
| Below 40rem | The same, with four pages and "More", which holds the other three |

`app/sections.ts` is the only list of pages. The order there decides which ones a phone shows first.

**Tables.** `narrow="md"` turns rows into list items when the table itself is narrower than 48rem (`sm` 36, `lg` 60, `xl` 72). Every column is shown; `from` is ignored. `slot` places a column: `title` and `aside` share the first line, `wide` takes a whole line. Both forms are the same elements with written-out roles, so a screen reader hears one table with column headers in either form.

**Touch.** Controls are 44 px and inputs use 16 px text, so iOS does not zoom.

## Components

| Component | States | Accessibility |
|---|---|---|
| `Button` | primary, secondary, quiet; md, sm, icon; disabled | Icon buttons need `aria-label` |
| `Input`, `Textarea`, `Select` | hint, error, disabled | Label required. Hint and error are linked, errors are announced |
| `Tabs` | active | A segmented control. Arrow keys (Radix). The list needs `aria-label` |
| `Sheet` | open | Focus trap, Escape, focus returns to the opener. A rounded card at the right; on phones from below, with a strip of page left to tap. The header with the close button stays while the content scrolls |
| `Tooltip` | open | Opens on focus, Escape closes it. Absent on touch, so it never holds needed facts |
| `Signal`, `Lamp` | clear, caution, stop, off | Words are required. `Lamp` is hidden from screen readers |
| `TeamChip`, `LineMarker` | solid, cased, neutral | The name is text, the marker is hidden |
| `Meter` | normal, caution, stop | `role="meter"` with the reading in words |
| `Ring` | the same, held (paler), tick | A meter in the round for the one level that matters most, with the share in the middle |
| `DataTable` | hover, focus, selected, empty; table or list (`narrow`) | A grid with one tab stop when rows are selectable: arrows, Page, Home, End, Enter, Space |
| `Stat`, `StatGroup` | `lines`: one figure per line on phones | A description list |
| `Panel`, `PageHeader` | flush | Named section; the `h1` takes focus after navigation |
| `EmptyState`, `ErrorState`, `SkeletonRows` | | Errors are alerts, loading is a status |
| `Notice` | clear, caution, stop, off | A status above the content it concerns |
| `CopyButton` | copied, failed | The result is announced |

Focus is a 2 px blue outline. With reduced motion, animations end at once.

`Select` is the browser's own. Radix Select and the Radix dialog overlay inject `<style>` elements, which the console's `default-src 'self'` policy refuses. `Sheet` therefore draws its own scrim and locks scrolling in CSS. React's `style` prop is fine. `Tooltip` is hand-written: Radix's brought about 15 KB (gzip) of positioning code into the first load.

## Do and don't

| Do | Don't |
|---|---|
| Write "Failed over" next to an amber triangle | Show a bare coloured dot |
| Put a line marker beside a name in ink | Colour the name |
| Leave a normal meter blue | Make it green because it is fine |
| Separate figures with space | Put each figure in its own card |
| Say what happened and what to do | Say "Something went wrong" |
| Use an icon on a control that has no room for words | Decorate headings with icons |

Also left out on purpose: glass on cards, gradients, glows, capitals as labels, dots between facts, arrows on links.

## Add a component

1. Check that two places need it. One place keeps it in its page folder.
2. Start from Radix if it has focus or keyboard behaviour. Check that it injects no `<style>`.
3. Use semantic classes. Add a component token only for a part that must change by itself.
4. Name variants by role ("quiet"), not by looks ("grey").
5. Add new colour pairs to `tokens.test.ts` and test keyboard behaviour in `ui.test.tsx`.
6. Look at it in both themes, at 320, 768, 1440 and 1920 px and 844 by 390: `npm run dev:mock` serves the console with made-up traffic. The admin key is `demo-admin`.
7. Add it to the table above.
