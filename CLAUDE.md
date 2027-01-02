# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Where this sits

This repo is normally checked out at `dashboard/` inside the private umbrella repo
`starspacegroup/dashboard-umbrella` (planning, design, docs). Workspace-only planning stays there;
never copy it into this repo.

## Project Overview

A SvelteKit 2 dashboard application with draggable widgets (weather, traffic, calendar, GitHub repos/PRs, GA4 analytics, Cloudflare, NebulaKit sites). Deployed to Cloudflare Pages using `@sveltejs/adapter-cloudflare`. Authentication via Auth.js with GitHub OAuth.

## Commands

```bash
npm run dev          # Start dev server on port 4200 (0.0.0.0:4200)
npm run dev:tunnel   # Dev server + Cloudflare tunnel at dev-dashboard-<hash>.starspace.group
npm run build        # Production build
npm run preview      # Preview production build on port 4200
npm run check        # Run svelte-kit sync + svelte-check
npm run lint         # Run ESLint
```

### Dev tunnel
`scripts/dev-tunnel.sh` provisions a named Cloudflare tunnel + proxied CNAME on
first run (hash is stable per machine+checkout, so the URL persists). DNS is
created via the Cloudflare API using `~/.cloudflared/dns-edit-token` — NOT
`cloudflared tunnel route dns`, which infers the zone from the local origin
cert and lands in the wrong zone. Vite allows the tunnel Host via
`server.allowedHosts` in `vite.config.ts`. GitHub sign-in through the tunnel
requires a dev OAuth app whose callback is
`https://dev-dashboard-<hash>.starspace.group/auth/callback/github`.

## Architecture

### Widget System
- **Store**: `src/lib/stores/widgets.ts` - Manages widget state with localStorage persistence
- **Types**: `src/lib/types/widget.ts` - Widget and Section interfaces
- **Layout**: `src/lib/components/ColumnLayout.svelte` - Grid-based layout with draggable sections
- Widgets have `type`, `section` (which column), `order` (position within section), and optional `config`
- Sections define a flexible grid layout (1-4 columns, spanning supported)
- A widget's grip is picked up on touch by holding it (`utils/holdToDrag.ts`,
  property-tested). The finger's listeners go on when it lands, not when the drag
  starts, or a tap leaves a drag running with no finger down
- Every save writes the widget list to `dashboard-widgets`, and a load reads that
  first. The per-layout-fingerprint copy (`dashboard-layout-widgets`) is only a
  fallback: it goes stale, because moving or resizing a section changes the
  fingerprint without re-saving widgets, so never prefer it
- Grid width is the `gridColumns` store (1–6, default `GRID_COLUMNS` = 4), set
  from Settings → Dashboard Columns and synced as `dashboard-grid-columns` — the
  packer, the resize clamp, the drop zones and `ColumnLayout`'s CSS all read it.
  Don't hardcode a column count; the two places that did disagreed with the
  layout and stranded every column-4 section in one cell. Changing the count
  rescales existing sections (`scaleSectionsToColumns`) — always from the layout
  as it was before the first count change (`layoutForColumns`, kept in
  `dashboard-original-layout` until any hand edit), so switching back restores
  it exactly instead of re-spreading a lossy squeeze. The kept copy is not synced:
  it is used only while the current layout is still the one it produces, so a
  rearrangement synced from another device wins, and an account switch clears it.
  Layout presets are
  drawn for 4 and scaled the same way when applied. `gridColumns.load()` must run
  before `sections.load()`: sections are packed against the count as they load.
- The grid sizes itself to the window: `ColumnLayout` measures its own width
  (ResizeObserver) and renders only as many of the chosen columns as fit at
  `MIN_COLUMN_WIDTH`. When squeezed, sections flow in reading order with their
  span capped, and the drag handles and drop zones hide; nothing is saved, so
  widening restores the layout. There are no column-count media queries and no
  per-section span controls — don't add either back.
- The Settings panel (`SettingsModal.svelte`, opened from the user menu in the
  nav) is the one home for per-dashboard settings: columns, location access,
  temperature unit, Analytics connection, default location. Add new ones there.
- Settings panels are bottom sheets on a phone. Swipe-down-to-close goes on the sheet's grip (handle and
  header) through `use:swipeToDismiss` (`utils/swipeToDismiss.ts`, property-tested), never on the backdrop
  or anything holding the scrolling content, or scrolling back up closes the sheet.

### Temperature unit
Weather payloads are Fahrenheit; anything that shows one converts through `utils/temperatureUnit.ts`
(property-tested). Its `DEFAULT_TEMPERATURE_UNIT` is what an unsaved dashboard shows, and both settings
panels start from it, so don't write a second default.

### Traffic widget: one Maps script, one map
The Google Maps script is added only through `loadGoogleMaps` (`utils/googleMaps.ts`, property-tested), which
every traffic widget shares; a failed load is retried by the next caller. `TrafficWidget.svelte` builds its map in
one reactive block, so don't add a second call that loads or builds it.

### GitHub pull requests
`+page.server.ts` runs four PR searches per (cache-missing) load: assigned,
authored, review-requested, and **one** query covering every org — repeated
`org:` qualifiers are OR'd by GitHub search, so N orgs cost one request, not N.
The search API allows 30/min and a dashboard load already spends several, so
keep it that way; the org list is capped at `MAX_ORGS_IN_PR_QUERY` because the
query string has a length limit.

All filtering in `GithubPullRequestsWidget` is client-side over that preloaded
set — scope, owner, repo, author, draft state, free text, sort, page size. That
keeps filtering instant and free, at the cost of only seeing what was fetched.
Filter choices live in `widget.config.pullRequests`, so they survive reload and
sync across devices; the write is debounced because the search box fires on
every keystroke. Dropdown options are derived from the PRs actually in scope,
and a filter that no longer matches anything in a newly-chosen scope is cleared
rather than silently emptying the list.

### Copilot Usage widget
A static notice: GitHub closed `/orgs/{org}/copilot/metrics` on 2026-04-02. The page load makes no Copilot call.
The options are in `ROADMAP.md`.

### Authentication
- `src/hooks.server.ts` - SvelteKitAuth configuration with GitHub provider
- Session includes `accessToken` and GitHub `login` username
- Scopes: `read:user user:email read:org repo read:project manage_billing:copilot`
- ⚠️ **The provider's `issuer` is load-bearing — don't drop it.** GitHub returns
  an `iss` parameter on the callback (RFC 9207). Auth.js checks it against the
  provider's issuer, which for a plain OAuth provider defaults to the
  placeholder `https://authjs.dev`, so without
  `issuer: 'https://github.com/login/oauth'` *every* sign-in dies at
  `unexpected "iss" (issuer) response parameter value` before the token
  exchange. This broke production on 2026-09-04 with no deploy on our side —
  GitHub simply started sending the parameter. Upgrading `@auth/sveltekit` does
  not fix it (checked through 1.11.3 / core 0.41.3).
  - The value must be **exact** — `oauth4webapi` does a plain `iss !== as.issuer`
    string compare — and it is `.../login/oauth`, *no* trailing slash. The thrown
    error prints only `expected`, never the value received, so read the real one
    off the `iss` query parameter of the callback URL. Beware truncating that URL
    when grepping logs: cutting it at 120 chars turns the issuer into
    `https://github.com/login/` and produces a wrong fix that then "passes" any
    probe sent with the same truncated value.
- Failed sign-ins go to `/signin?error=…`, not Auth.js's built-in error page:
  Auth.js labels *every* non-client-safe error `Configuration` and renders
  "problem with the server configuration", which turns an ordinary expired link
  — and the `iss` bug above — into what looks like an outage. `pages.error` in
  `hooks.server.ts` redirects to our own page; the real cause stays in the logs.
- To read those logs:
  `npx wrangler pages deployment tail <deployment-id> --project-name dashboard --format json`
  (get the id from `wrangler pages deployment list`). Auth.js prints the
  provider's verbatim response under `[auth][details]`, which is the only way to
  tell these failure modes apart from the outside — they all render identically.

### API Routes
- `/api/weather` - Weather data from Open-Meteo with server-side caching (`src/lib/server/weatherCache.ts`). The `zip` param is trimmed and cut to 100 characters (a blank one counts as absent), like `/api/geocode`'s query
  A failed place-name lookup ("Unknown Location") or sun-time lookup (zeroed sunrise) is never cached — it would stick for the 24h TTL; the next request retries. While the sun lookup is down the answer still carries rough 06:00–18:00 sun times for that day (`withSunFallback`), never 1970.
- `/api/weather/preview` - Current conditions plus today's high/low from one small Open-Meteo call instead of the full forecast. Built for the command palette's place preview, but nothing in the app calls it now (the palette draws the full weather widget from `/api/weather`). Needs a signed-in session (401 otherwise); `lat`/`lon` must both be present and in range (400 otherwise). One quick retry, then 502; failures are never cached. Answers are cached 10 min per coordinate rounded to two decimals, at most 200 entries (oldest write evicted first)
- `/api/geocode` - Location geocoding; the query is trimmed and cut to 100 characters before it goes upstream. The location picker asks through `searchPlaces` (`utils/placeSearch.ts`), which keeps "no places match" and "the search failed" apart
- `/api/crypto` - CoinGecko proxy (`?action=search|price|chart`). Every text param (`q`, `coinId`, `vs`, `days`) is trimmed and cut to 100 characters, and a blank one counts as absent. A `price` for a coin or currency CoinGecko doesn't return answers 404 (never a cached price of 0); ids and currencies are matched in lowercase. Every upstream call has an 8s timeout (a hung CoinGecko answers 500, not a stuck request) and the 5-min in-memory cache holds at most 500 entries, oldest write evicted first, because search keys are whatever users type
- `/api/analytics` and `/api/cloudflare` send every upstream call through a local `fetchWithTimeout` (12s), so a hung Google or Cloudflare answers 500 instead of a stuck request. New upstream calls in those routes must use it, not bare `fetch`. `/api/cloudflare` also reads every upstream body through `readJson`, so an HTML outage page answers a plain "unreadable (HTTP 502)" reason, not a JSON parse error. Both keep their response cache at 200 entries at most (oldest write evicted first) — write through `setCache`, never `cache.set` directly
- `/api/maps-config` - Google Maps configuration
- `/api/spotify` - Needs a signed-in session (401 otherwise). A user with their own `spotify-token` cookie (matching `login`, decryptable under `AUTH_SECRET`) gets their own `currently-playing` and `playlists` (same shape as below), with or without an operator account. An expired or rejected (401) access token is refreshed once with the cookie's refresh token, saved back to the cookie, and the read retried; the answer is `connected: false` (the widget asks them to connect again) only if the refresh fails or Spotify rejects the new token too. Without such a cookie it is now-playing for the operator account, and when the id, secret and `AUTH_SECRET` are set every such answer (502s too) carries `canConnect: true`, so the widget shows "Connect your own Spotify account" under the shared player; without that, `{ configured: true, connected: false }` (the widget links to `/api/spotify/login`) when the id, secret and `AUTH_SECRET` are set, else `{ configured: false }`. Reads `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` and `SPOTIFY_REFRESH_TOKEN` from env per request (no rebuild after adding them); any one missing → no operator player and nothing goes upstream. Swaps the refresh token for an access token once and reuses it (in memory, until a minute before `expires_in`; dropped on a 401 from the player or when the credentials change), then reads `currently-playing` (12s timeout each); 204 or a non-track item → `{ playing: false }`; upstream failures → 502 with a plain reason. Every success answer also carries `playlists` (up to 5 from `me/playlists`, `{ name, image, url }`); that call is best-effort — a refresh token without the `playlist-read-private` scope, or any failure, gives `[]` and never fails the answer. The widget polls it every 15s.
- `/api/spotify/login` - First step of per-user Spotify sign-in (the widget's connect prompt links to it). Needs a signed-in session (401). Without `SPOTIFY_CLIENT_ID` it answers 503 "not configured" in plain text; otherwise it redirects to Spotify's authorize page with a `state` kept in the `spotify-oauth-state` cookie.
- `/api/spotify/callback` - Where Spotify returns. Needs a signed-in session (401) and `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` and `AUTH_SECRET` (503 "not configured"). A `state` that does not match the cookie, a denied or failed return, or a missing code answers 400; a failed exchange answers 502; Spotify's own error text is never echoed. On success the tokens go into the `spotify-token` cookie, encrypted with Auth.js's `encode` under `AUTH_SECRET` (as the GitHub tokens are), httpOnly, path `/api/spotify`, 30 days. Sign-out does not clear it, so whatever reads it must check that its `login` is the signed-in user's. Only `/api/spotify` reads it, for the user's own player and playlists, and rewrites it after a refresh. Both write it through `saveSpotifyToken` (`src/lib/server/spotifyToken.ts`).
- `/api/radar` - Cloudflare Radar summary for the Internet Health widget (global outages, IPv6 and HTTP/3 share, last 24h). Needs a signed-in session (401 otherwise). Reads one server-side `CLOUDFLARE_RADAR_TOKEN` (Account → Radar → Read) from env per request — deliberately not the Cloudflare key pool, whose scopes are for usage meters; blank → `{ configured: false }` and nothing goes upstream. Each panel is fetched on its own and comes back `null` if it fails; all three failing → 502. One 5-min in-memory answer (the data is global). The widget polls every 10 min.
- `/api/dashboard-state` - GET/PUT per-user dashboard state (Cloudflare KV, `DASHBOARD_KV` binding). PUT rejects snapshots over 512 KB (413), returns `{ ok: false, conflict: true }` when the stored state is newer, and `{ ok: true, unchanged: true }` without writing when the incoming state is byte-identical — the conflict check already reads the existing value, so the comparison is free and it catches the redundant pushes a per-tab client guard can't
- `/api/analytics` - GA4 reports proxy; returns `{ code: 'reconnect_required' }` with 401 when the Google refresh token is dead (widget shows a Reconnect button)
- `/api/nebulakit` - Proxy for a NebulaKit site's stats API (`?action=verify|summary&days=1|7|30|90`). POST body `{ url, token }`: the site origin and the **stats token** its owner issued under "Dashboard access" on the site's `/admin/analytics` (NebulaKit `docs/ADMIN_STATS.md`, "Reading the numbers from outside"). Forwards it as a Bearer credential to `GET <origin>/api/stats/summary?window=N` and returns the summary untouched — the site sends no CORS headers, so the browser can't call it directly. The site URL must be http(s), carry no `user:pass@`, and its host must not be loopback, private, link-local, CGNAT or a cloud-metadata address (400 otherwise; `localhost`/`127.0.0.1` are allowed only under `npm run dev`), and redirects are not followed (502), so a user can't aim the server at an internal address. 12s fetch timeout; in-memory 5-min cache scoped by origin + token suffix, at most 200 entries (oldest write evicted first); `{ code: 'reconnect_required' }` with 401 when the site answers 401/403 (token rotated or revoked), 502 with a plain-English reason otherwise (unreachable, not a NebulaKit site, a NebulaKit too old to have the endpoint). The widget needs nothing server-side; everything a site shows is whatever its own `/admin` shows.
- `/api/cloudflare` - Cloudflare API proxy (`?action=verify|accounts|overview|zones|zone-analytics|pages|workers|kv|r2|d1|queues|security|web-analytics|durable-objects`). Auth is a user-supplied, read-only Cloudflare **API token** (no server-side OAuth app / no env var needed) passed in the POST body and forwarded as a Bearer credential; tokens don't expire, so the connection persists until revoked. The widget's connect screen deep-links to Cloudflare's Create-Token page with `permissionGroupKeys` pre-filled (`account_analytics`, `analytics`, `zone`, `page` [Pages], `workers_scripts`, `workers_kv_storage`, `workers_r2`, `d1`, `queues`, `waf` [firewall/WAF events], `rum` [Web Analytics]) + `accountId=*&zoneId=all` — one click, no manual scope picking. REST for accounts/zones/pages/workers-scripts/KV-namespaces/R2-buckets/D1-databases/queues/RUM-sites; the GraphQL Analytics API for stats (`httpRequests1dGroups` + `httpRequestsAdaptiveGroups` [status codes/countries/cache], `workersInvocationsAdaptive`, `kvOperationsAdaptiveGroups`, `kvStorageAdaptiveGroups`, `r2OperationsAdaptiveGroups`, `r2StorageAdaptiveGroups`, `d1AnalyticsAdaptiveGroups`, `firewallEventsAdaptiveGroups`, `queueBacklogAdaptiveGroups`, `rumPageloadEventsAdaptiveGroups`/`rumPerformanceEventsAdaptiveGroups`, `durableObjects*AdaptiveGroups`). **Usage endpoints return raw "current window" numbers** (today for daily limits, month-to-date for monthly, snapshot for storage); the client turns these into limit meters via `src/lib/cloudflare/limits.ts` (`FREE_LIMITS`/`PAID_LIMITS` + `computeMeter` run-rate projection), so the Free/Paid toggle is client-side with no server round-trip. In-memory 5-min response cache scoped by token suffix. Returns `{ code: 'reconnect_required' }` with 401 on 401/403 or auth error codes (1000/9109/10000), which flips the widget to its Connect screen. Every analytics/list call is best-effort (isolated try/catch), so an under-scoped token still shows what it can — including graceful empty states for Durable Objects (Workers-Paid only), Web Analytics (no RUM sites) and WAF events (`firewallEventsAdaptiveGroups` is zone-plan gated: free zones answer "does not have access to the path").
  - ⚠️ **GraphQL gotchas that silently look like missing token scopes** (see `planning/cloudflare-graphql-dimensions-bug.md`):
    1. `dimensions` is a **selection field, not an argument**. `foo(filter: {...}, dimensions: { date, actionType })` is a *syntax error* — group by selecting `dimensions { date actionType }` in the body. Cloudflare's GraphQL schema is also permission-scoped, so a genuinely under-scoped token fails the same way (unknown field), which is why failures must never be reported to the user as "add Account Analytics: Read" without checking the message — `classifyAnalyticsError()` splits `permission` / `plan` / `query` and the KV banner renders the real reason.
    2. Any field in `orderBy` must be selected in `dimensions` (`orderBy: [date_DESC]` needs `dimensions { … date }`).
    3. Aggregations differ per dataset: `queueBacklogAdaptiveGroups` exposes **`avg`** only (no `max`).
    4. Free zones cap `httpRequestsAdaptiveGroups` at a **1-day** range; `fetchZoneBreakdown` retries with a 24h window and returns `windowDays` so the client can say so.
  - Verify query changes against the live schema before shipping — the datasets are introspectable (`{ __schema { types { name } } }`, `AccountKvStorageAdaptiveGroupsDimensions`, …).

### Crypto widget: never one coin's number under another's name
`CryptoWidget.svelte` holds each price and chart with the coin, currency (and timeframe) it was asked for
(`utils/taggedAnswer.ts`, property-tested). A late answer is dropped, and a number with no answer for the
current selection shows as "—", never 0. A failed refresh keeps the last good value for the same selection;
a chart that has none shows Retry. A coin picked from search saves `coinName`/`coinSymbol` in its config.

### Weather widget: a late answer never replaces a newer location
Every forecast request in `WeatherWidget.svelte` takes a `latestOnly` ticket. An answer (or failure) for a
location that has since been replaced writes nothing: not the screen, the local weather copy or the
location's saved timezone.

### Analytics widget: what is on screen belongs to the current selection
`showSelection` in `GoogleAnalyticsWidget.svelte` is the one place that reacts to a change of property, connection
or timeframe. A new property or connection clears the numbers and live history and restarts the refresh and
realtime timers; report answers go through `utils/latestOnly.ts`, so a late one is dropped. Only a user action
writes the widget config (it syncs to KV), never a mount.

### Cloudflare and NebulaKit widgets: late answers are dropped
Every load takes a `latestOnly` ticket; only the newest one writes data, errors, the reconnect flag or the spinner.
An account, key or site switch clears the numbers before the first await, and a timeframe change clears the
timeframe's numbers, so a failed load can't leave the old ones under the new label. New datasets in the Cloudflare
widget go through `run()` and are cleared in `resetViewData`/`resetWindowedData`.

### Stats Summary widget (the Sites board)
`StatsSummaryWidget.svelte` is one ranked list of **every site** the dashboard can see, one row per site, with a
trend graph, the traffic total, and a "busier lately" chip. It has no connection of its own: it reads the
NebulaKit site pool, every key in the Cloudflare pool (accounts → zones → zone analytics) and the Google
Analytics connection (properties → report). **Only sites that already have a widget get a row** (a NebulaKit widget's
site, a Google Analytics widget's property); a Cloudflare domain is fetched and shown only when it holds one of those
sites, so a 100-zone account adds no rows of its own. Only the window (24h/7d/30d)
and sort (Traffic / Trending / A–Z) are saved, in `config.statsSummary`.
- **Merging** (`utils/siteBoard.ts`, `mergeSites`): the same site seen by several sources becomes one row. Parts
  meet on a domain: a NebulaKit host inside a Cloudflare zone (`preview.example.com` in `example.com`) joins that
  zone; a GA property joins by its real domain, read from its web data streams (`/api/analytics?action=domains`, `defaultUri`; best effort, 10-min cache), falling back to a domain found in its *name*. Two sites inside one
  zone stay separate rows. Wrong merges are worse than none, so anything unsure stays its own row.
- **Rolled up from the existing widget instances**: a NebulaKit widget claims its site, a Google Analytics widget its
  property, a Cloudflare widget its account's domains (those a claimed site lives in) or the one domain its `zoneId`
  is set to. A card jumps to the widget behind it, and each source block on it to that source's widget.
- **One fetch serves 7d and 30d**: daily sources are always fetched over 30 days (zero days filled in, `fillDays`) and
  the 7-day view is cut from that copy (`trimDays`), so switching windows is instant and never refetches. 24h is its own
  copy (NebulaKit is hourly there). NebulaKit's top page/source/country cover the whole 30 days and say so in a shorter view.
- **Tiles** (one per site; tap to expand, ↗ to open the widget): the site, a headline number, a trend graph and a chip per source; expanded, one block per source with its own
  total and up to 3 facts (`factsOf`/`sourceBlocks`): NebulaKit signed-in share + top page/source/country, Analytics
  page views + pages/session, Cloudflare bandwidth + cached share + threats. Facts are sums of per-day `extra`
  series, so they survive the top-up; NebulaKit's tops only come from a whole-window fetch, refreshed when over 6h old.
- **One number per row, never summed across sources**: people-counts beat sessions beat raw requests (bots
  included), `views` > `sessions` > `requests`. Bars are sized only against rows that count the same thing.
- **Trend** (`trendOf`): the last quarter of the window against the rest, as *rates*. `hot` is at least +50%, `new`
  is traffic where there was ~none, and under 10 recent events it reads as flat so tiny sites don't swing. The
  24h window is hourly for NebulaKit only (Cloudflare/GA are daily, so they show a total and no trend there).
- **Fetching**: rows appear as each source lists its sites, numbers fill in through a 5-wide queue; a newer
  refresh (window change, connection change, 5 min while visible) cancels the old one by generation number. The
  routes' 5-min caches keep repeat cost low. A source that needs reconnecting shows one note and its sites are left out.
- **Local copy** (`utils/boardCache.ts`, localStorage `dashboard-stats-board`, per window, not synced, cleared on account switch):
  names, domains and traffic series only, never a token. The board paints from it at once; a copy under 3 minutes old
  (and from the same connections) skips the fetch. Otherwise daily series are topped up, not refetched: settled days are
  kept and only the last 3 days (plus the copy's age) are requested, because GA and Cloudflare can revise their latest
  days. Needs dated series (`dates`/`from`; `tailDays`, `spliceSeries`); NebulaKit's 24h hourly series is always full.
- The arithmetic is pure and property-tested; the component only fetches and draws.

### Graph days are the viewer's (`utils/localTime.ts`)
Every traffic graph buckets days and hours in the browser's zone. Sources count in their own zones, so each API takes
`?tz=` and builds local days from hourly counts; never slice a `toISOString()` for a day key.
- **NebulaKit**: the proxy forwards `tz`; a current site answers with `bucketZone` and UTC-hour counters
  (`nebulakitDays`). An older site only has UTC days, and the graph says so.
- **Google Analytics**: counts in the property's zone. When it differs, `dateHour` rows are regrouped (`utils/gaLocal.ts`);
  rates are weighted by sessions. User counts can't be rebuilt from hours and keep property days (`propertyDayMetrics`).
- **Cloudflare**: zone and overview series use `httpRequests1hGroups`; a plan that doesn't keep hours that far back
  falls back to UTC days (`bucketZone: 'UTC'`, noted under the chart). Unique visitors stay per UTC day. Workers series
  regroup `datetimeHour`.
- **Stays UTC on purpose**: limit meters and NebulaKit's usage chart (Cloudflare resets limits at 00:00 UTC).
- The Sites board flags a series counted in other days (`foreignDays`), never tops it up, and drops a local copy made
  in another zone. Weather graphs follow the weather location's clock.

### Spacetime Clock widget
`SpacetimeClockWidget.svelte` draws the two rings of <https://clock.starspace.group> for the widget's own
`config.location` or the dashboard location, entirely client-side (no API route, no connection, nothing synced
beyond the usual widget config). The maths is in `utils/spacetimeClock.ts` (ring angles, daylight arc) on top of
`utils/solar.ts` (sunrise/sunset, a port of SunCalc's algorithm); both have tests. Angles use the website's
conventions — 0 at the top, clockwise, scale 0–359; the date ring starts at the hemisphere's summer solstice,
the time ring at the last solar noon — so the numbers match the site, and the 172° / 305.86° style readouts
keep the same decimals. The timezone comes from `tz-lookup` (the saved dashboard location has none). Season
and daylight colours are fixed custom properties on the widget root (data colours, like chart series); the
rest follows the theme.

### Cross-Instance Sync
- `src/lib/stores/sync.ts` - Snapshots a fixed set of localStorage keys (widgets, sections, layouts, location, analytics connection, Cloudflare connection) and persists them to KV via `/api/dashboard-state`, keyed by the logged-in user
- Connection secrets (GA refresh token in `dashboard-analytics-connection`, Cloudflare API tokens in `dashboard-cloudflare-credentials`, NebulaKit stats tokens in `dashboard-nebulakit-sites`) live client-side and ride the same sync channel, so a connection made on one device follows the user everywhere. New connection stores must be added to `SYNCED_KEYS` and reloaded in both `applySnapshot` and `clearLocalState`.
- **Cloudflare uses a named key pool, not a single token.** `src/lib/stores/cloudflareCredentials.ts` holds `{ id, label, token }[]` (persisted to `dashboard-cloudflare-credentials`); each Cloudflare widget's `config.cloudflare.credentialId` selects which key it uses (unset → first/"Default" key for back-compat), and its `accountId` picks the account — so multiple widgets can share a key or each use a different one. Key + account are managed in `CloudflareWidgetSettings.svelte` (a standard widget-frame gear panel driven by the `cloudflareSettings` store + a global instance in `+layout.svelte`, mirroring the Weather widget), NOT an in-widget modal. The legacy single-token store `dashboard-cloudflare-connection` (`cloudflareConnection`) is kept only for one-time migration into the pool.
- **NebulaKit mirrors the Cloudflare key pool.** `src/lib/stores/nebulakitSites.ts` holds `{ id, label, url, token }[]` (persisted to `dashboard-nebulakit-sites`); each NebulaKit widget's `config.nebulakit.siteId` selects a site (unset → first site, `''` → explicitly none). Sites are managed in `NebulaKitWidgetSettings.svelte` (gear panel driven by the `nebulakitSettings` store, global instance in `+layout.svelte`), which verifies a token through `/api/nebulakit?action=verify` before saving it and offers a per-site "replace token" for when the owner rotates it.
- **One-click connect (`/connect/nebulakit`).** A NebulaKit site's Admin → Analytics button sends the owner to `/connect/nebulakit#site=<origin>&token=<stats token>&name=<name>` — fragment on purpose, so the token never reaches a server log or Referer. The page (`+page.svelte`, client-only; `+page.server.ts` only sets `Referrer-Policy: no-referrer` + `no-store`) runs `takeFragment` (`$lib/utils/nebulakitConnect.ts`) first thing: parse, `history.replaceState` to strip the hash, keep the value in memory + `sessionStorage` (survives the sign-in trip via `/signin?next=/connect/nebulakit`; `safeNext` is an exact allow-list, so `next` is never an open redirect; expires after 10 min, cleared on confirm/cancel/error). It never connects on load: it verifies via `/api/nebulakit?action=verify`, then waits for the **Confirm** click. Confirm waits for `syncReady()` (first pull) so a newer remote snapshot can't overwrite the write, de-dupes by origin (existing → token replaced), adds a widget through `newWidget()` (the same builder `WidgetPicker` uses), `flushSync()`s, then goes to `/`. Origin rules live in `$lib/utils/siteOrigin.ts` and are shared with the proxy — change them there, not in either caller; the link additionally requires https (`httpsOnly`). Names are stripped of control/bidi/zero-width characters and capped at 80 code points, and rendered as text only. A manual paste form on the same page covers sites without the button.
- Pulls on load / tab focus / 60s interval; pushes debounced (2s) after changes; last-write-wins by timestamp. `markDirty` also writes `dashboard-sync-unsent-at`, cleared when the server confirms: a change cut off by a closed tab or a failed request is sent by the next pull or page load, unless the server holds a newer one. A browser that has never synced always takes the server's state. A key changed here while a pull was waiting for its answer is kept (the layout keys together, `LAYOUT_KEYS`), the rest of the answer is applied, and the two are pushed. Both the sync pull and the page's 5-min `invalidateAll` only run while the tab is visible — a backgrounded tab must not spend GitHub rate limit or KV writes on data nobody is looking at
- Stores dispatch a `dashboard-state-changed` window event after writing synced localStorage keys — anything that writes those keys must dispatch it
- KV binding is defined in `wrangler.toml`; `platformProxy` in `svelte.config.js` emulates it during `npm run dev` (data persisted under `.wrangler/`)
- ⚠️ **KV write budget:** this sync path (plus the GitHub cache below) makes Dashboard ~88% of the account's KV writes and the trigger for Cloudflare's "approaching KV daily operation limit" alerts — free KV allows only **1,000 writes/day**. Keep pushes coalesced/change-gated; prefer D1 for frequently-mutated per-user state. See `ROADMAP.md` → "KV write-quota pressure".

### GitHub Data Caching
- `+page.server.ts` caches the assembled GitHub payload in KV per user (fresh window 3 min, stale kept 24h)
- The KV write is skipped when the payload is unchanged, so `cached.timestamp` only advances on a *change*. A module-level `lastVerifiedAt` map supplies the fresh window in that case — without it, stable data fell outside the window on every load and re-ran the whole fan-out. Freshness = `max(cached.timestamp, lastVerifiedAt)`; anything that talks to GitHub successfully must call `markVerified()`
- Every GitHub call in the load goes through a shadowed `fetch` with a 12s deadline, so a hung GitHub fails into the stale-cache path below instead of stalling the page. Keep new calls on that `fetch`, not `eventFetch`
- On GitHub rate limiting (403/429 — the search API allows only 30 req/min and each load uses 3) or total failure, the stale cache is served instead of empty widgets
- When only part of the load fails (5xx, timeout, or a GraphQL answer with no `viewer`), that part keeps its cached copy and the rest is fresh (`lastGood` in `+page.server.ts`). With nothing cached the empty stand-in is never written to KV. A new GitHub call must do the same; a failed request is not an empty list
- A part that is empty because it failed is named in `githubFailed` (page data only, never cached), and its widget says it couldn't load instead of "none found". A new part needs its name there
- `hooks.server.ts` dedupes concurrent OAuth token refreshes (GitHub refresh tokens are single-use) and only sets a session error once the access token is actually expired

### State Management
- `src/lib/stores/theme.ts` - Theme (light/dark/auto). No saved choice follows the system; a saved choice, `auto` included, survives reload. The nav `ThemeToggle` click flips to the opposite theme and wears that theme's colours (`--toggle-*` in `app.css`); press-and-hold (or right-click) opens a Light/Dark/System menu
- `src/lib/stores/widgets.ts` - Widget/section state
- `src/lib/stores/liveTitles.ts` and `widgetAlerts.ts` - What a widget tells its frame. They `set` only on a real change, never `update` with the same object: a store holding an object notifies anyway, and a widget publishing in response loops and freezes the page
- `src/lib/stores/clock.ts` - The one clock for date/time displays: `clockSecond` (1s) and `clockMinute` (on the minute), both fed by a single interval that exists only while something subscribes. Read time from these; never start a per-widget `setInterval` for a clock, a date or a "today" rollover
- `src/lib/stores/commands.ts` - Command palette actions
- Escape opens the palette only when nothing else was open (`utils/escapeKey.ts`, used by the root layout). A new panel or picker that closes on Escape must carry `data-escape-layer` on its root, inside its `{#if}`
- `src/lib/stores/dialog.ts` + `DialogHost.svelte` (mounted once in the root layout) - The app's own `alert`/`confirm`/`prompt`: `await dialog.confirm({ title, message, confirmLabel, tone: 'danger' })` → boolean, `dialog.alert(...)`, `dialog.prompt(...)` → string or null. Never call the browser's `alert()`/`confirm()`/`prompt()` — ESLint's `no-alert` fails the build. Every promise always settles (Escape/backdrop/Cancel give `undefined`/`false`/`null`), calls queue and show one at a time, a danger confirm starts focus on Cancel, Escape closes only the dialog, focus returns to what opened it, and phones get a bottom sheet. Text is plain (newlines kept, never HTML)
- `src/lib/stores/weatherSettings.ts` - Weather widget configuration modal

### Global Styles
- `src/app.css` - Theme CSS custom properties, browser default overrides, form styling

## Local dev preview

`npm run dev` skips GitHub sign-in: `src/lib/server/devPreview.ts` hands out a
fake session, `devHandle.ts` answers the credential-gated APIs from
`devFixtures.ts`, and the dashboard opens on a seeded layout with one widget of
every type — **all carrying sample data** except Copilot Usage, which is a static notice (the old `data-table` type draws the Lotsa widget, so only
Lotsa is seeded). A `DEV PREVIEW · SAMPLE DATA`
badge sits in the header the whole time.

- **Getting in:** on a loopback host the preview is just on, no click. Anywhere
  else the dev server is reachable (a LAN address, or the `npm run dev:tunnel`
  hostname) the sign-in page offers **Continue as Dev Preview** beside the GitHub
  button; it posts to `/dev-login`, which sets the `dev-preview` cookie that
  carries the fake session. Signing out sets that cookie to `off` — which beats
  the loopback default, so the real GitHub flow is one sign-out away on any host.
- ⚠️ **The host is not a gate any more.** It used to be (loopback only), so the
  tunnel always exercised real OAuth. That was traded away deliberately (David,
  2026-09-04) so the dashboard can be opened from a phone without registering a
  tunnel OAuth callback. While `dev:tunnel` is up, anyone with the URL can click
  into the sample dashboard — take the tunnel down when you're done.
- **What is faked:** the session, the GitHub payload behind the page load,
  Google Analytics, Cloudflare, NebulaKit, Spotify now-playing (a sample track,
  only while the Spotify client id or secret is unset — a configured app gets the real
  thing), and the Traffic map (a drawn stand-in, since a
  real map needs a billable Google key — a configured `GOOGLE_MAPS_API_KEY` still
  wins and you get the real map). **What is real:** weather, geocoding and crypto
  are keyless, so those widgets show live data.
- The Analytics, Cloudflare and NebulaKit fixtures answer **only** for the
  placeholder credentials the preview seeds. Paste a real token into a widget and the request
  goes to the real provider, so the preview never hides your own data.
- Two gates keep it out of production: `dev` from `$app/environment` (false in
  any build, so the code is tree-shaken away and `/dev-login` answers 404) and
  `DEV_AUTH_BYPASS=false` to turn it off entirely. There is deliberately no way
  to enable it in a build.
- Sign-out is intercepted in `withDevPreview`, which builds its own `Response` —
  so it must write the `set-cookie` header itself via `cookies.serialize()`.
  `cookies.set()` only reaches a response that came back from `resolve()`; using
  it there makes sign-out silently do nothing.
- The seed layout arrives through the normal sync path with a fixed old
  `updatedAt`, so it lands once and your later edits win. Preview dashboard state
  lives in the dev server's memory — a restart drops back to the seed.

## Theme System (CRITICAL)

**All colors MUST use CSS custom properties. Never use hardcoded colors like `#fff`, `black`, `rgb()`, `hsl()`.**

Key variables defined in `src/app.css`:
- `--primary-color`, `--background`, `--surface`, `--surface-variant`
- `--text-primary`, `--text-secondary`, `--border`
- Status: `--success`, `--error`, `--warning`, `--info`
- Chart series: `--series-1` … `--series-8`

Dark mode: Applied via `.dark` class on root element.

### Chart colors (analytics widgets)

**Never colour a chart series by its position in a list.** Series colour is keyed
to the *data type*, via `src/lib/utils/metricColors.ts` — call
`metricColor(metricId)` and it returns the right `var(--series-N)`. That is what
keeps "Page Views" the same colour in the Analytics widget and the Cloudflare
widget, and stops a metric changing colour when the user adds or removes another
one. Adding a metric to a widget means adding it to `METRIC_DATA_TYPES` there;
the id-hash fallback is a safety net, not the design.

The eight `--series-*` steps are a validated categorical palette (fixed order,
per-mode steps, checked for colourblind separation and contrast against this
app's own surfaces). Don't add a ninth or nudge a step by eye — re-run the
`dataviz` skill's `validate_palette.js` for **both** modes first. Three of the
light-mode steps sit under 3:1, which is allowed only because every chart also
carries a legend and labelled tooltip rows, so identity is never colour-alone;
keep that relief in place.

Status colours (`--success`/`--warning`/`--error`) are reserved for state — a
meter running hot, an error rate — and are never used as a series colour. In SVG,
set series colour through `style="stroke: …"` / `style="fill: …"` /
`style="stop-color: …"`, not the bare presentation attribute.

**Colour by value only where the value has a direction.** Most metrics have no
good or bad, and those keep their fixed data-type colour. A metric everyone
already reads as better-or-worse — bounce rate — is drawn on a green-to-red ramp
mixed from `--success`/`--warning`/`--error`, via a per-point SVG gradient along
the line (`QUALITY_SCALES` in the Analytics widget). A line that spends its
colour this way can no longer use colour to say *which* metric it is, so it is
drawn heavier and its legend entry shows the ramp instead of a dot; the value is
always in the tooltip, so the judgement is never colour-alone.

**One set of axes means one scale.** Never normalise each series to its own
min/max and draw them together — the lines stop being comparable and only the
one the axis is labelled for can be read at all. Series of different magnitude
or unit go on a shared indexed axis (each series as a % of its own period
average, with a 100% rule), and the absolute numbers live in the tooltip and the
stat cards. The Analytics widget does this; it's the pattern to copy.

**Autofill handling is critical** - use `-webkit-box-shadow` inset trick to prevent white flash:
```css
input:-webkit-autofill {
  -webkit-box-shadow: 0 0 0 30px var(--surface) inset !important;
  -webkit-text-fill-color: var(--text-primary) !important;
}
```

## Environment Variables

Required in `.env` (see `.env.example`):
- `GITHUB_ID`, `GITHUB_SECRET` - GitHub OAuth app credentials
- `AUTH_SECRET` - Auth.js secret (generate with `openssl rand -base64 32`)
- `AUTH_TRUST_HOST=true` - Required for local dev
- `GOOGLE_MAPS_API_KEY` - For Traffic Widget (optional)

## Svelte Component Structure

```svelte
<script lang="ts">
  // 1. Imports (Svelte/SvelteKit → third-party → local → stores → types → utils)
  // 2. Props (export let)
  // 3. Stores
  // 4. State variables
  // 5. Reactive statements ($:)
  // 6. Functions
  // 7. Lifecycle hooks
</script>

<!-- Template -->

<style>
  /* Scoped styles - use CSS variables for colors */
</style>
```

## Deployment

Cloudflare Pages:
- Build command: `npm run build`
- Output directory: `.svelte-kit/cloudflare`
- Set environment variables in Cloudflare Pages settings
- KV namespace `DASHBOARD_KV` (id in `wrangler.toml`, account "David Monaghan") powers per-user state sync and GitHub data caching; the app degrades gracefully to localStorage-only if the binding is missing

<!-- deploy-on-merge:start -->
## Deploy on merge

**Merging to `main` deploys to production.** 'Cloudflare Pages' builds main from git (a check run on its head commit).
Before merging or pushing to `main`: say so to David, check that the change is ready to be live, and afterwards confirm the deploy succeeded (a merge is not a deploy until the deploy says success).

_Generated by dirac `.claude/scripts/deploy-facts.py` (2026-12-19). Change the registry, not this block._
<!-- deploy-on-merge:end -->
