# Console

Code: `console/`. It reads the [admin API](admin-api.md) and follows the [design system](design-system.md).

The console answers one question for the people who run the gateway: where did the requests go, and what happened on the way? It is a static React app that the gateway serves itself. Apart from the Playground, which sends chat requests with a team key, it only reads.

## Structure

| Folder | Holds |
|---|---|
| `src/app/` | Sign-in gate, shell, floating menu, error boundary, list of pages |
| `src/pages/<name>/` | One page each, loaded when it is first opened. Pages do not import from each other |
| `src/components/ui/` | Shared components |
| `src/lib/` | API client, queries, auth, router, formatting, signals, journeys, the last minute, the failover chain as it stands now |
| `src/styles/` | Tokens and base styles |
| `src/test/`, `mock/` | Fixtures and a mock gateway, used by the tests and by `npm run dev:mock` |

Dependencies are few on purpose: React, TanStack Query for polling, Radix for dialogs and tabs, Tailwind for styles. There is no chart library, no router library and no global store.

## Data flow

```mermaid
flowchart LR
    API[Admin API] -->|"state, every 2 s"| Cache[Query cache]
    API -->|"new requests, every 1 s"| Cache
    Cache --> Minute[Last 60 seconds] --> Flows[Journeys and counts]
    Config[Configured routes] --> Layout[Track layout]
    Cache --> Config
    Flows --> Diagram[Track diagram]
    Layout --> Diagram
    Cache --> Table[Request table]
    Cache --> Steps[Steps of one request] --> Map[Live map]
```

- **Cursor.** The first poll loads the latest 1,000 requests. Later polls ask only for what came after the cursor and append it. The browser keeps the newest 1,000.
- **Hidden tab.** Polling stops while the tab is hidden and catches up when it is shown, one page of up to 1,000 at a time.
- **Identity.** A poll without news returns the same object, so nothing renders because of it.
- **Failure.** Old data stays on screen and the menu says that the connection is lost. There are no retries, because the next poll is one.
- **Clock.** Requests carry the gateway's time. The Traffic page takes the difference to the browser's clock from `generated_at`. If the log cannot be read, its clock stops, so the last known minute stays instead of draining to zero.

## State

| State | Where | Why |
|---|---|---|
| Data from the gateway | Query cache | One copy, shared by all pages |
| Filters, open request, open team, call held on the map | Address | Can be linked to and survives a reload |
| Admin key | `sessionStorage` | See below |
| Theme | `localStorage` | A preference, not a secret |
| Pause, hover, form fields | The component | Nobody else needs them |

`lib/router.tsx` is about 65 lines: a path, a link and one hook per query parameter. Seven flat pages need no more.

## Authentication and CSP

The admin key is typed in once and sent as a bearer token. It lives in `sessionStorage`: it survives a reload and goes away with the tab. A script running on the page could read it, so the policy matters: everything must come from the gateway's own origin, inline scripts are refused, and the page cannot be framed. A 401 or 404 from a poll removes the key, clears the cache and returns to the sign-in page with the reason.

The policy has consequences in the code. There are no web fonts, small assets are not inlined as `data:` URLs, and the theme script is a file. The gateway allows inline styles, but the console is built to work under a plain `default-src 'self'`, which `npm run preview` sets.

## Pages

Each page has its own address and is reached from the menu on every other page.

| Page | Address | Question |
|---|---|---|
| Live | `/` | What happened to this one request? |
| Traffic | `/traffic` | Which ways did all requests of the last minute take? |
| Requests | `/requests` | Which request was that, and why did it end so? |
| Teams | `/teams` | Who is close to a limit? |
| Models | `/models` | What happens when a provider fails? |
| Evals | `/evals` | Which model can I trust with this task? |
| Playground | `/playground` | Who answers me, and what does it cost? |

## Live page

A map with one real request on it: from the app to the gateway, to Redis and back, to every provider that was tried, and to the app with the answer. On a laptop it fits the window without scrolling.

- **Steps** (`steps.ts`). A row of the request log becomes a list of steps, each with a place on the map, a sentence, and what went over the wire. It tells only what the log holds. The amount that Redis reserved is not logged, so the page does not name one.
- **Roads** (`roads.ts`). Places and curves for any number of providers, in pixels, across or from top to bottom when the map is narrower than 520 px. A road is blue for a way taken, green for an answer, red for a failure, and dotted red for a provider that was skipped because its circuit was open. Each place also says it in words.
- **Which request** (`use-call.ts`). The page follows the traffic and changes to the newest request at most every six seconds, so that one can be read. "Rerouted" and "Refused" follow only those. Stepping, playing or pressing a place holds the request and puts it in the address: `/?call=req_...`. "Follow live" lets go.
- **Links.** The panel opens the request in Requests, and the request sheet there opens it on the map.
- **Motion.** The roads are drawn in the order in which they were taken, once per request. With reduced motion they are simply there. Changes are announced to screen readers only while a request is held.

## Traffic page

### Figures

A request belongs to the last 60 seconds if it *finished* in them. When more than 1,000 requests finish in a minute, the browser does not hold them all; the page then says how many seconds it covers.

p95 latency counts answered requests only. Refusals take about a millisecond and would make the gateway look fast.

### Track diagram

The diagram is computed in four pure steps, each with its own tests.

1. **Journeys** (`journeys.ts`). A request becomes a journey: team, model, providers in the order they were tried, and how it ended. Retries at one provider are one stop. Equal journeys are counted together.
2. **Network** (`journeys.ts`). Teams, models and failover chains from the configuration, plus anything that only the log still knows. A route that skips the start of the chain, such as an eval request pinned to one provider, is kept apart and belongs only to the teams that used it.
3. **Layout** (`layout.ts`). Positions for the network. It never looks at traffic, so lines keep their place while traffic changes.
4. **Load** (`load.ts`). How many requests used each piece of track. Three line weights show the share: under 10%, 10 to 35%, and above.

Layout works like routing wires on a circuit board:

- Every team that may use a model has its own lane there, and one at each provider it can reach.
- Lines change lanes in vertical channels. If one line enters on the row where another leaves, the first has to turn off before the second arrives. `orderChannels` sorts the channels by this rule, and columns shift by a few pixels if the rule cannot be met.
- Corners are cut at 45 degrees and rounded. In a bundle the outer cut is larger, which keeps the lines parallel.
- Crossovers for the first, second and later failovers have zones from left to right, so a line never runs backwards.

If one line per team does not fit, all teams share a neutral trunk after the model. If that does not fit either, and on phones, each model becomes a vertical strip: its teams, then its providers in order.

| Event | Drawn as |
|---|---|
| Failover | The line goes on to the first provider's signal; a second line leaves for the next provider |
| Provider skipped, circuit open | The line ends at the signal, before the platform |
| Sent straight to a later provider (pinned) | One line from the model to that provider, with no crossover. In a strip it runs beside the stops it leaves out |
| Refused by the gateway | A siding right after the team's name. It never reaches a provider |

A train runs for each request that finishes while the page is open: at most eight at once, none for requests older than three seconds, none with reduced motion. Trains add nothing that the lines and figures do not say. For screen readers the SVG is hidden and a table lists every route with its count. Names are buttons that highlight a way and put it in the address. "Show all requests" takes the choice along to the Requests page.

## Requests page

The newest 1,000 requests, with filters for team and result, and for what was picked in the diagram. The table can be paused; it then counts what arrives.

The log records how long each try took but not when it began. The timeline therefore places tries end to end and states the remaining time in words.

## Teams, Models and Playground

| Page | What it works out in the browser |
|---|---|
| Teams | Order by closeness to a limit, held still while the pointer is on the list. Month-end projection from the average pace, drawn as a tick on the budget's ring and not shown in the first tenth of a month. Refusals from the loaded requests |
| Models | Each failover chain as the router would walk it now: skipped, tried first, or fallback, and one sentence that sums it up. Attempts and median time per stop of a chain from the loaded requests |
| Playground | Sends a chat request with a team key and reads the event stream. The key stays in memory only. Route, cost and attempts come from the response headers and the request log. Before the first request it shows the route the chosen model would take |

- **Teams.** Each team is a row that carries every fact at every width; container queries decide how it is laid out. From 90rem the selected team's detail stands beside the list, starting with the team closest to a limit. Below that it opens in a sheet. The address holds the team in both cases.
- **Models.** A provider has no list of its own. Its state, prices and recent attempts stand at its stop on the track, which runs across from 56rem of panel width and down otherwise, also for chains of more than four. Providers that no model uses are named below.
- **Playground.** Form and answer are side by side from 48rem. A long answer scrolls inside its panel and follows the end until the reader scrolls up. On phones the page scrolls: sending brings the answer to the top, leaves the focus alone, and the answer has its own Stop. Send pressed before the team's models are known waits for them.

## Evals page

Answers one question: which model can I trust with this task? The API is described in [evals.md](evals.md). Run, comparison, view, open case and filters are in the address, so every state can be linked.

| View | Shows |
|---|---|
| Results | One figure: a row per candidate, a column each for the suites, latency and cost per pass |
| Cases | The verdict for every case and candidate, with filters. A case opens in a sheet with messages, expected answer and all answers |
| All runs | How each run ended, its size and cost. One can be shown, another compared with it |

- **The figure.** A dot is the pass rate, the bar around it the 95% interval, always on a scale from 0 to 100%. `conclude()` in `scores.ts` says in words which candidates are apart. Overlapping intervals are "too close to call", and there is no overall score. Scores are drawn in ink, because green and red mean states.
- **One DOM for every width.** Each measure is a section with its own rows. Where the container is wide enough, CSS subgrid lines the sections up as a table with the names once at the left. Below that they stand in two columns or one, with the names repeated. More than three suites always use the second form.
- **Comparing runs.** A difference is called a change only when the two intervals do not overlap. If a suite's version differs between the runs, the figure says that it was edited and calls no difference there a change.
- **Untrusted text.** Answers and case data are rendered as plain text. Data in tags is framed, and the planted instruction, which the API names as an exact part of a message, is marked.
- **Loading.** The lab is asked every 1.5 seconds while a run is in progress and not at all otherwise. Answers are loaded only for the cases view. A 404 here means "lab off" or "run gone" and is turned into null, because elsewhere a 404 ends the session.

## Performance

- The figures and the diagram render every second. The table is on a page of its own and does not.
- Table rows are memoised and 100 are in the page at first. With 1,000 requests loaded, a new one renders two rows: itself, and the former first row, which gives up its tab stop. A test counts this.
- The layout is computed again only if the configuration or the width changes.
- Trains use the Web Animations API on plain SVG paths, outside React.
- Measured on the development server with 1,000 rows and 20 new requests per second: no task over 50 ms in ten seconds.

## Testing

`npm test` runs in jsdom against the mock gateway, which answers from the same fixtures as `npm run dev:mock`. The layout tests go through 80 network sizes, from 1 to 12 teams, 8 models and 6 providers, at up to three widths. They check that every line is octilinear, stays inside the frame, never runs backwards and never lies on another team's line, and that labels keep their distance.

jsdom does not draw. Looks, both themes and narrow screens are checked by eye with `npm run dev:mock`.

## Trade-offs

| Decision | Instead of | Price |
|---|---|---|
| Polling | WebSocket or server-sent events | Up to a second of delay; in return no open connections, and any replica can answer |
| Last minute computed in the browser | Aggregates from the gateway | Covers less than a minute under heavy traffic. Grafana is the place for history |
| Own SVG layout | A graph library | About 500 lines to maintain; in return fixed positions and exact bends |
| One request at a time on the first page | All traffic at once | The whole picture is one press away on Traffic; in return a newcomer can follow what the gateway does |
| Quiet track for every configured route | Only routes in use | More lines, but nothing jumps and unused failover paths are visible |

## Known limits

- Circuit states come from the replica that answered the poll.
- With many teams and models the lines before the models are dense. Selecting a team is the way to follow one.
- "Refused by the gateway" counts requests that reached no provider. The table's result "Refused" also includes requests that a provider rejected as invalid.
