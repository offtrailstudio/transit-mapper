# transit-mapper: project notes

Transit planning functions, published as `@offtrailstudio/transit-mapper`. Data in,
data out. **No UI, no React, no storage, no env vars**: the editor lives in the
`transit-league` app, which also passes in the Mapbox and Mobility Database tokens.
The test for whether something belongs here: could a server or an AI tool use it? If
it only makes sense with a screen, it goes in the app.

Entries: `.` (`src/index.ts`, the public API: add exports there), `./gtfs`
(server/build-time feed import) and `./catalog` (the bundled routes, kept apart so
nobody downloads them to read a timetable). Tests run in plain Node on purpose.

## Data model is deliberately GTFS-shaped

`src/lib/types.ts` (`TransitMapData` v3) mirrors GTFS: normalized `stops[]`,
`routes[]` (GTFS route), `StopPattern[]` (GTFS trip pattern), `routeType` ↔
`route_type`, `routeColor` ↔ `route_color`, `headwayMin` ↔ `frequencies.txt`.
Keep new modeling aligned with GTFS; simplify only where it clearly helps.

`RouteType` is a coarse 6-value enum (`bus tram subway ferry rail hsr`) driving
sim speed + picker label. GTFS `route_type` is an integer space; the mapping
(basic 0–12 + extended HVT 100–1799) lives in `src/gtfs/routeType.ts`. `hsr`
has no GTFS code except extended `101`, so basic-rail HSR is a per-feed override.

## Real times: `RefinedLeg`

Each stop-to-stop hop gets a `RefinedLeg` (path, metres, moving seconds, dwell) from
one of two sources:

- **Roads (`bus`, which also means a van)**: `roadRouting.ts` asks Mapbox Directions
  for the whole stop sequence in one request (split past 25 stops), with `depart_at`
  set to the next Wednesday, Saturday or Sunday at the map's departure time, so times
  reflect typical traffic for that hour. It is a *car's* time; `route.dwellSec` adds
  boarding at each intermediate stop.
- **Published track (every other type)**: the GTFS importer attaches `legs` to a
  route's primary pattern: the median-length trip's real stop times, plus its
  `shapes.txt` path cut at each stop. `publishedLegs()` matches legs by **stop id**, so
  reordering can't pair a time with the wrong hop; skipping a stop joins legs into an
  express, and any route on the map can borrow another's track.

A hop with neither gets a null leg, and the schedule falls back to the straight line at
an average speed. `RefinedRouteStatus` says which happened: always surface it.

- **`refineMap.ts` is the only place legs are put together.** `refineMap` does it in
  one call; a UI uses the steps under it (`roadJobs`, `lookUpRoad`, `refinedLegsFrom`)
  so it can redraw as each road answers.
- **Everything timed runs on `buildRouteSchedule`** (vehicles, follow run, timetable),
  so they can't disagree. `hopSeconds`, not a speed: a real route has no single speed.
- `TransitMapData.detail` (`concept` | `refined`) only says how a map is *drawn*.
  Times are the refined ones either way; `timesOnly()` strips the paths for a concept map.
- **Don't persist routing results.** Mapbox's terms on storing Directions results, and
  on drawing them off a Mapbox map, haven't been checked. Published GTFS legs are open
  data and do travel in the map file.

## Changing a plan (`lib/plan/`)

`Route.trips` are GTFS trips: a pattern, kinds of day (`service_id` reduced to weekday,
Saturday, Sunday), a departure, and usually `stopTimes`. Three states: absent = runs every
`headwayMin`; present = a timetable; empty = a timetable with nothing left on it.

- `changes.ts`: `PlanChange` and `applyPlanChanges`. All or nothing, pure, and every
  sentence in `done` and every refusal is written to be read out to a person. A refusal
  says what would work instead. Add a change here, then to the app's tool schema.
- `retime.ts`: moves a trip onto a new stop sequence. Published running times stay
  wherever the stops did; only the difference the change makes is estimated.
- `trips.ts`: `tripReader` is the only way to get a trip's clock times. `stopTimes` names
  its stops, so a pattern edited in the UI falls back to the route's running time.
- `connections.ts`: every useful change between two timetabled lines. Skips lines that
  share most of their stops, since that's the same corridor or the way back.
- `vehicles.ts`: the fewest vehicles, as a minimum path cover. A floor, not a fleet.
- `compare.ts`: only what differs. Say what isn't known in `unknown`; **never imply rider
  numbers**, because there are none.
- `/gtfs` `timetableFromGtfs` builds a plan from a feed, with both directions as patterns.

### Back to GTFS (`src/gtfs/write.ts`)

`writeGtfs(zip, { before, after, from })` patches the feed; it never writes one from the
plan. **The feed is the truth and the plan is a view of it**, so anything the plan can't
say survives by not being touched. When adding to the model, keep it that way.

- It works date by date (`serviceDates.ts`): each date of a trip's service is given a kind
  of day, and the plan's version for that kind runs. Exception dates get the kind whose
  usual services they share most. Then each version gets a service with exactly its dates.
- A trip that changes on some dates is split: the old id keeps the old dates, `id-2` gets
  the new ones. Same for a moved stop, since it hasn't moved until `from`.
- A plan is read from one date of each kind, so trips that only run on, say, Tuesdays
  aren't in it. They're left alone and named in `notes`. **Never change a trip the plan
  didn't show**, and never let one go unmentioned.
- `feedFile.ts` keeps the text of unchanged rows, so a text diff is the change.
- Test a change here by comparing departures on every date in the calendar, not row counts.

A plan is a proposal, and so is a feed written from one. Nothing here publishes anything.

## Real routes: the `RouteSource` seam

`RouteSource` (`search(query)`, `resolve(id)`) in `lib/presets/routeSource.ts`:

- `staticRouteSource(catalog)`: in-memory search over a `RouteCatalog`.
  `remoteRouteSource(url)`: fetch + validate a hosted catalog, then static.
- `mobilityDatabaseRouteSource({ endpoint })`: a `fetch` client for a host endpoint.
  Pairs with `createMobilityDatabaseHandler` (`/gtfs`), which holds the token and
  parses feeds server-side. Summary ids are `${feedId}:${routeId}`.

The **catalog** is a normalized v2 projection of `TransitMapData`
(`lib/presets/catalog.ts` + `presets.schema.json`). `validateRouteCatalog` accepts v2
and upgrades v1. The bundled routes in `lib/presets/routes/<network>/` are the flat
`LegacyRoute` shape, assembled by `lib/presets/bundled.ts`; the source of truth is live
GTFS.

## GTFS ingest (`src/gtfs/`, exported as `@offtrailstudio/transit-mapper/gtfs`)

Server/build-time subpath export (`dist/gtfs.js`, kept out of the browser entry).
The **host holds the Mobility Database token** — either it mounts
`createMobilityDatabaseHandler({ refreshToken })` (live search) or calls
`assembleCatalog({ refreshToken })` (build a static catalog) — same ownership
model as the Mapbox token. `fflate`/`csv-parse` are **optional peerDependencies**
(bunchee externalizes them; the `.` entry never imports them). Kept in
devDependencies so this repo builds/tests.

Pipeline: `mobilityDatabase.ts` (token exchange `POST /v1/tokens/access`, feed
lookup, no-auth `latest_dataset.hosted_url` download) → `parse.ts` (fflate unzip
+ csv-parse) → `transform.ts` (agencies→groups, route_type→mode dropping
untypable routes, trips→representative patterns with opposite directions merged,
pruned shared stop table) → `assemble.ts` (combine fragments → validate).
`networks.ts` is the curated allow-list (feeds by provider name or pinned
`feedId`; pin ids once confirmed for reproducible builds).

`scripts/build-catalog.ts` is a thin CLI (`npm run build:catalog`) over
`assembleCatalog` — uses live GTFS when `MOBILITY_DATABASE_REFRESH_TOKEN` is set,
else the bundled fallback (what CI validates). The token value belongs in the
host app (transit-league), not here.

## The diagram (`lib/diagram/`): schematic mode

`computeExportLayout(map, size, "schematic")` hands over to `composeSheet`, and
`layout.sheet` carries the result. One file per step, each pure and seeded:

1. `network.ts`: stops into places, routes into hops. Merges two operators' records of
   one station, and threads an express through the stops it skips so it runs beside the
   local (`calls` says where it stops, and so gets a dot).
2. `lattice.ts`: where every stop goes. Integer grid, `HOP` = 7 steps, because a
   diagonal hop of 5,5 is then 7.07 long. Every way of joining two grid points is at 45
   or 90 degrees **by construction**; the rest (even hops, true bearings, few turns,
   nothing crowded) are costs that annealing trades off. Tune `COST`, don't special-case.
3. `bands.ts`: which line runs beside which. Minimises crossings, then slides corridors
   so lines carry straight on past a junction.
4. `paths.ts`: the drawn bands. Bends in a corridor share one centre. A band ends at its
   last stop, and `svg.ts` rounds it off there.
5. `labels.ts`: level names. Candidates are pushed out from the stop until clear of
   every line; a name on the far side of another line, or nearer another stop, costs.
   Names that stay in each other's way may shrink or take more rows (`TIGHT_SIZES`), so
   one crowded corner doesn't make every name on the map small.
6. `water.ts`: rivers and shores bent to match the stops, then redrawn at 45 and 90
   degrees. A river that would put a stop on the wrong bank is retried, then left out.
7. `compose.ts` finds the largest type with no clashes, and gives a stop where lines meet
   from different sides one long dot (`hubAt`) in place of a tangle of small ones.
8. `ground.ts`: the colour the sheet is printed on. Five of them, each one flat colour with
   its own water and ink. `groundFor` picks the one the routes show up on best. A route's
   own colour is never changed: if one would sink into the ground, every line gets a thin
   outline in the ink (`outlined`).
9. `sheet.ts` adds the title and the key, tucked into a clear corner if there is one;
   `svg.ts` draws. Colour runs to every edge: no frame, no rules, no boxes.

- The rules are tests (`diagram.test.ts`): angles, a dot per line per stop in order, even
  hops, no name on a line, a long dot or another name, right bank, every route visible on
  its ground, same output every time. Look at
  the picture too: they can't tell you it's ugly.
- Laying out is slow and only depends on `stops` and `routes`, so it's cached on those
  array identities. Don't mutate them in place.
- It's an original design in a manner. No agency's symbols, letters or colours.

## Geographic export: label placement (`exportGeometry.ts`)

`computeExportLayout` → `ExportLayout` → `buildExportSvg` is a pure pipeline: the
same call renders the download and would render a live preview, so the two can't
drift.

Label placement is **cost-based, not first-fit**. Every candidate slot is scored
(`placementCost`) against the frame, the already-placed labels, the station dots,
the legend card, and the **route segments** — lines are obstacles, which is what
stops names printing over track. The scorer sums rather than tests booleans, so a
station with no perfect slot gets its least-bad one instead of an arbitrary one.
Weights are ordered deliberately: label-on-label ≫ label-on-line, because labels
are drawn with a white halo (readable over a line, unreadable over each other).

- **Every label is radial, on one ring.** Automatic and hand-placed placement are
  the *same function* (`placeAtAngle`) over the same eight bearings
  (`LABEL_BEARINGS`) at the same radius (`metrics.radius`), so a label the placer
  chose is always in a position the rotate control can reach — the point of the
  exercise. `ExportStation.labelAngle` reports the bearing chosen, so the first
  rotate click nudges the label 45° instead of teleporting it.
- **There is deliberately only one ring.** A second, wider one was a useful escape
  for crowded stops (it cut route crossings from 4 to 1 on the reference network)
  but placed labels at a distance no override could reproduce, so rotating one
  yanked it inwards. Consistency won; the per-stop controls handle the strays.
- **Radial text packs better than horizontal**: a name runs *away* from its stop
  rather than sideways across its neighbours, which is why label-on-label
  collisions are zero. The trade is route crossings — a flat bearing
  runs along the line the stop sits on, and a junction stop can have no clear
  bearing at all.
- Busiest stops (`labelPriority`) are placed first, so file order can't let a
  minor halt take the slot an interchange needed.
- Only label-against-label is scored with `LABEL_PADDING_PX`. A label needs no
  extra clearance from a route or the margin, and demanding it there costs
  placements that were fine.

**Widths are measured, never counted** (`textMeasure.ts`): a canvas is asked for
the real advance width in the font `exportSvg.ts` draws with, memoized per
(text, size, weight, spacing). A character-count estimate is off by ~2× between
"Illinois Institute of Technology" and "WWWWWWWW", and every collision box
inherits that error. `estimateTextWidth` is the fallback for servers and jsdom: it adds
up Helvetica's own letter widths, so it's exact for Latin text. Because tests run on
the estimate, **the numbers in the realistic-network test are a regression ratchet,
not a prediction of the printed sheet** — verify real output in a browser.

### Per-stop label overrides

`TransitMapData.labelOverrides` holds hand-made label decisions, so they travel in the
map file.

- **`angle` is a compass bearing — 0 straight up, 90 due right, clockwise,
  snapped to 45°** — and the label *rotates* with it, not merely moves: the
  baseline lies along the ray out of the stop, so rotation is `bearing - 90`
  (due right reads flat, straight up reads vertically, south-east sits at 45°).
  The western half of the dial would leave text upside-down, so `placeAtAngle`
  turns those a further 180° and anchors them at the end instead — every name
  reads left-to-right while still running away from the stop.
  `normalizeMapData` snaps and wraps whatever was in the file.
- **An override is placed first and absolutely**, cost be damned — a placement the
  placer could overrule wouldn't be an override. Its box still joins the obstacle
  set, so automatic labels route around it. In schematic mode the name goes to that side
  of the stop but stays level.
- **Hiding a label never hides the stop.** The dot still prints, at
  `MINOR_STATION_RADIUS_PX` (55% of full), reading as a minor halt against a
  named interchange. A hidden label also claims *no* collision box, so turning one
  off actively hands its room to its neighbours instead of merely blanking text.

## Conventions

TS strict, no `any`. Named exports. Tests colocated (vitest). Run `npm run typecheck`,
`npm test` and `npm run build` (bunchee, must stay cycle-warning-free) before finishing.
