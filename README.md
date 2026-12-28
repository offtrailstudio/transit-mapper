# @offtrailstudio/transit-mapper

Plan transit without a map on screen. Give it stops and routes; get back real
drive times, published timetables, vehicle positions and schematic drawings. It's
plain TypeScript with no UI, so the same functions work in a browser, on a server,
or behind an AI tool.

[transitleague.com](https://www.transitleague.com) is built on it. Up to 0.6 this
package was that site's whole React editor; since 0.7 the editor lives in the site
and the package is the planning underneath.

## Install

```bash
npm install @offtrailstudio/transit-mapper
```

Road times and place search use Mapbox, so those two need a
[Mapbox access token](https://account.mapbox.com/access-tokens/). Nothing else does.

## Time a bus route

```ts
import { buildRouteTimetable, normalizeMapData, refineMap } from "@offtrailstudio/transit-mapper";

const map = normalizeMapData({
  version: 3,
  title: "Village shuttle",
  departure: { day: "weekday", time: "10:00" },
  stops: [
    { id: "a", name: "Village hall", lng: -73.911, lat: 42.058 },
    { id: "b", name: "Library", lng: -73.876, lat: 41.996 },
    { id: "c", name: "Station", lng: -73.951, lat: 41.921 },
  ],
  routes: [
    {
      id: "shuttle",
      name: "Shuttle",
      routeColor: "#2f855a",
      routeType: "bus",
      headwayMin: 60,
      dwellSec: 60,
      patterns: [{ id: "p", stopIds: ["a", "b", "c"] }],
    },
  ],
});

const { legs, statuses } = await refineMap(map, { token: process.env.MAPBOX_TOKEN! });
const timetable = buildRouteTimetable(map, map.routes[0], legs.get("shuttle"));
// timetable.tripSeconds, timetable.stops[i].arrivalSec
```

`statuses` says where each route's times came from: a road estimate (with any stop
that's far from a road), a published timetable, or a plain average speed when
neither was available. Check it before you show a number as real.

**What the times mean.** Buses and vans get a car's drive time in typical traffic
at the map's departure time, plus `dwellSec` at each stop on the way. Every other
type uses the published timetable and track it was imported with.

**Mapbox use.** One Directions request per visible bus route (more past 25 stops).
Keep the results in memory rather than storing them, and check Mapbox's terms
before you draw road paths anywhere but on a Mapbox map. `timesOnly(legs)` drops
the paths and keeps the times.

## Change a plan, and see what it costs

A route can list its departures (`trips`), each with its own days and times. Give a plan
a list of changes and get back a new plan, or the reason one of them can't be made:

```ts
import { applyPlanChanges, comparePlans } from "@offtrailstudio/transit-mapper";

const result = applyPlanChanges(plan, [
  { change: "move_departure", line: "Shuttle", departure: "09:00", to: "09:10", days: ["saturday"] },
  { change: "add_stop", line: "Shuttle", stop: { name: "School", lng: -73.88, lat: 42.01 }, after: "Library" },
]);
if (!result.ok) throw new Error(`Change ${result.index + 1}: ${result.reason}`);

result.done; // what each change did, in words
comparePlans(plan, result.plan); // what it costs and gains
```

| | Changes |
|---|---|
| Stops | `add_stop`, `remove_stop`, `move_stop` |
| Lines | `add_line`, `remove_line`, `reroute_line`, `extend_line`, `shorten_line` |
| Times | `move_departure`, `shift_departures`, `add_departure`, `remove_departure`, `set_frequency`, `set_hours`, `set_days` |
| Trains | `hold_for_connection` |

Lines and stops go by name or id, and times are `"HH:MM"`. It's all or nothing: if one
change can't be made, none are. The plan you pass in never changes.

`comparePlans` reports only what's different: trip times, departures, first and last
trips, service hours, stops that gain or lose service, the fewest vehicles that could run
it, and which connections between lines are made or missed. `unknown` says what a
timetable can't tell you, such as how many people ride. A new stretch of road is
estimated; every other time stays as it was published.

**Start from a real timetable.** `timetableFromGtfs` in `/gtfs` turns a feed into a plan
with every departure on the dates you choose:

```ts
import { parseGtfsZip, timetableFromGtfs } from "@offtrailstudio/transit-mapper/gtfs";

const plan = timetableFromGtfs(parseGtfsZip(zip, { calendar: true }), {
  title: "County buses",
  dates: { weekday: "20261202", saturday: "20261205", sunday: "20261206" },
});
```

**Put the changes back in the feed.** `writeGtfs` writes a changed plan over the feed it
came from, and `reviewChanges` writes the changes up for whoever has to approve them:

```ts
import { reviewChanges, writeGtfs } from "@offtrailstudio/transit-mapper/gtfs";

const result = writeGtfs(zip, { before: plan, after: proposal.plan, from: "20270104" });
if (result.ok) {
  result.zip; // the new feed
  result.edits; // every trip changed, added or removed, and on which dates
  result.notes; // what someone still has to do or check
  reviewChanges({ before: plan, after: proposal.plan, from: "20270104", export: result }); // Markdown
}
```

A plan only knows weekdays, Saturdays and Sundays, so the feed stays the base: holidays,
map paths, pickup rules, fares and columns this package has never heard of are kept, and
rows that don't change keep their exact text. Change nothing and you get the same files
back. A holiday that runs a Saturday timetable gets the Saturday changes.

It can't redraw a map path for a trip whose stops changed (it leaves the path out and
says so), change a trip in `frequencies.txt`, or extend a calendar that's about to end.
Run the result through a [GTFS validator](https://github.com/MobilityData/gtfs-validator)
before anyone publishes it.

## Draw it

```ts
import { buildExportSvg, computeExportLayout } from "@offtrailstudio/transit-mapper";

const svg = buildExportSvg(computeExportLayout(map, "18x24", "schematic"));
```

`"schematic"` redraws the map as a diagram in the manner of the modernist subway
maps of the 1970s: stops evenly spaced, lines only at 45 and 90 degrees, routes that
share a corridor running as parallel bands, a dot for every line at every stop, and
every name level and clear of the lines. It works on any map, comes out the same every
time, and takes from half a second for one route to a few seconds for a hundred stops.
Where lines meet from different sides, one long dot spans them all.

The sheet is one flat colour, chosen so the routes stand out. Pick it yourself with
`ground`: `"paper"`, `"sun"`, `"coral"`, `"sea"` or `"night"` (`GROUNDS` has their colours).

```ts
computeExportLayout(map, "18x24", "schematic", { ground: "night" });
```

`"geographic"` keeps stops in place, with straight lines unless you pass `legs`.
`buildCardSvg` gives either one cropped to its stops and names, for a card or a chat.

A schematic map can have simplified rivers and shores behind it. Bring your own
outlines ([Natural Earth](https://www.naturalearthdata.com) is public domain) and pass
the ones inside `waterBounds(map)`:

```ts
const water = { rivers: [{ name: "Hudson", size: 1, points: [[-73.94, 42.1], [-73.95, 41.9]] }], areas: [] };
computeExportLayout(map, "18x24", "schematic", { water });
```

## Add real routes

A `RouteSource` searches real networks and returns a route with its stops:

```ts
type RouteSource = {
  search(query: string, opts?: { signal?: AbortSignal }): Promise<RouteSummary[]>;
  resolve(id: string, opts?: { signal?: AbortSignal }): Promise<ResolvedRoute>;
};
```

- **The routes in the box:** `DEFAULT_ROUTE_SOURCE` from
  `@offtrailstudio/transit-mapper/catalog`, 64 routes on 4 networks.
- **Your own catalog:** `staticRouteSource(catalog)`, or
  `remoteRouteSource("/routes.v2.json")` for a hosted one.
- **Any network on the [Mobility Database](https://mobilitydatabase.org):**
  `mobilityDatabaseRouteSource({ endpoint: "/api/routes" })`, answered by a handler
  you mount:

```ts
// Server — e.g. a Next.js route handler at app/api/routes/route.ts. It holds the
// token and does the GTFS parsing. Needs the optional peer deps fflate + csv-parse.
import { createMobilityDatabaseHandler } from "@offtrailstudio/transit-mapper/gtfs";
export const GET = createMobilityDatabaseHandler({
  refreshToken: process.env.MOBILITY_DATABASE_REFRESH_TOKEN!,
});
```

The handler is a web-standard `(Request) => Response`, so it also runs on Hono,
Bun, Deno, or Cloudflare Workers. Mobility Database search is agency-level, so a
query matches a *network* (e.g. "Amtrak", "BART") and returns its routes; parsed
feeds are cached per process (put a CDN in front for shared caching).

**Build a static catalog from live GTFS** with `assembleCatalog({ refreshToken })`
from `/gtfs`, and serve the JSON to `remoteRouteSource`. `npm run build:catalog`
wraps this for the bundled routes.

## License

MIT
