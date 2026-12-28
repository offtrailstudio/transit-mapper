import type { TransitMapData } from "../types";
import type { WaterFeatures } from "./water";

// Real places, for tests to draw. Not part of the package.

type Places = Record<string, [name: string, lng: number, lat: number]>;

function map(title: string, places: Places, routes: [name: string, color: string, stops: string][]): TransitMapData {
  return {
    version: 3,
    title,
    stops: Object.entries(places).map(([id, [name, lng, lat]]) => ({ id, name, lng, lat })),
    routes: routes.map(([name, routeColor, stops], i) => ({
      id: `r${i + 1}`,
      name,
      routeColor,
      patterns: [{ id: `p${i + 1}`, stopIds: stops.split(" ") }],
    })),
  };
}

/** One line, six stops, one river crossing, and four of the stops within three miles. */
export const kingstonVan = () =>
  map(
    "Tivoli to Kingston van",
    {
      tivoli: ["Tivoli village", -73.91147, 42.05907],
      bard: ["Bard College", -73.90988, 42.02034],
      trailways: ["Trailways bus station", -74.02471, 41.93548],
      uptown: ["Uptown Kingston", -74.0175, 41.93268],
      midtown: ["Midtown (UPAC)", -74.0045, 41.92922],
      rondout: ["Rondout waterfront", -73.98303, 41.91817],
    },
    [["Tivoli to Kingston van", "#2F6B4F", "tivoli bard trailways uptown midtown rondout"]]
  );

/** One line with a doubling-back in the middle, all on one bank. */
export const redHookVan = () =>
  map(
    "Red Hook van",
    {
      s0: ["Tivoli Village Hall", -73.9115, 42.0589],
      s1: ["Bard College, Kline", -73.9082, 42.0231],
      s2: ["Red Hook Commons", -73.8819, 41.9914],
      s3: ["Red Hook Library", -73.8767, 41.9933],
      s4: ["Red Hook Town Hall", -73.8807, 41.9872],
      s5: ["Hannaford", -73.8814, 41.98],
      s6: ["Northern Dutchess Hospital", -73.9129, 41.9355],
      s7: ["Rhinecliff station", -73.9514, 41.9213],
    },
    [["Tivoli to Rhinecliff", "#2f855a", "s0 s1 s2 s3 s4 s5 s6 s7"]]
  );

/** Nine buses that all start at one stop, and six of them that fan out from the next. */
export const busHub = () =>
  map(
    "Town buses",
    {
      station: ["Bus Station", -74.0035, 41.9366],
      plaza: ["Plaza", -73.9976, 41.932],
      school: ["High School", -74.012, 41.928],
      stockade: ["Stockade", -74.019, 41.9348],
      green: ["Academy Green", -73.99, 41.9298],
      river: ["Riverfront", -73.976, 41.9179],
      mall: ["Valley Mall", -73.9853, 41.965],
      lake: ["Lake", -73.984, 41.997],
      west: ["West Village", -74.1, 41.95],
      mountain: ["Mountain", -74.2, 41.99],
      college: ["College", -74.08, 41.88],
      falls: ["Falls", -74.16, 41.8],
      south: ["South Town", -74.0, 41.85],
      ferry: ["Ferry", -74.0, 41.75],
    },
    [
      ["Red", "#c1272d", "station green river"],
      ["Brown", "#8c6239", "station green river"],
      ["Yellow", "#f5b301", "station stockade school plaza green"],
      ["Blue", "#2c6fb5", "station plaza green"],
      ["Teal", "#17a398", "station plaza mall lake"],
      ["Green", "#5b8c2a", "station plaza west mountain"],
      ["Orange", "#e4572e", "station plaza college falls"],
      ["Violet", "#7a3fa0", "station plaza college"],
      ["Slate", "#35424a", "station plaza south ferry"],
    ]
  );

/** Five lines: a four-line trunk, branches, and lines that swap company where they cross. */
export const bayArea = () =>
  map(
    "Bay Area rapid transit",
    {
      rich: ["Richmond", -122.3533, 37.9369],
      deln: ["El Cerrito del Norte", -122.3172, 37.9257],
      plza: ["El Cerrito Plaza", -122.2993, 37.903],
      nbrk: ["North Berkeley", -122.2834, 37.874],
      dbrk: ["Downtown Berkeley", -122.2681, 37.87],
      ashb: ["Ashby", -122.27, 37.853],
      mcar: ["MacArthur", -122.2671, 37.8283],
      n19th: ["19th St Oakland", -122.2686, 37.8084],
      n12th: ["12th St Oakland City Center", -122.2715, 37.8037],
      wo: ["West Oakland", -122.2945, 37.8047],
      embr: ["Embarcadero", -122.3969, 37.7929],
      mont: ["Montgomery St", -122.4013, 37.7894],
      powl: ["Powell St", -122.408, 37.7844],
      civc: ["Civic Center", -122.4138, 37.7795],
      n16th: ["16th St Mission", -122.4197, 37.765],
      n24th: ["24th St Mission", -122.4184, 37.7525],
      glen: ["Glen Park", -122.4338, 37.7331],
      balb: ["Balboa Park", -122.4475, 37.7215],
      daly: ["Daly City", -122.469, 37.7061],
      colm: ["Colma", -122.4662, 37.6846],
      ssan: ["South San Francisco", -122.444, 37.6642],
      sbrn: ["San Bruno", -122.4163, 37.6378],
      sfia: ["SFO Airport", -122.3925, 37.616],
      mlbr: ["Millbrae", -122.3867, 37.6002],
      lake: ["Lake Merritt", -122.2652, 37.797],
      ftvl: ["Fruitvale", -122.2241, 37.7748],
      cols: ["Coliseum", -122.1969, 37.7537],
      sanl: ["San Leandro", -122.1608, 37.7219],
      bayf: ["Bay Fair", -122.1265, 37.6969],
      hayw: ["Hayward", -122.087, 37.6697],
      shay: ["South Hayward", -122.0572, 37.6343],
      ucty: ["Union City", -122.0174, 37.5907],
      frmt: ["Fremont", -121.9766, 37.5574],
      warm: ["Warm Springs", -121.9395, 37.5022],
      mlpt: ["Milpitas", -121.891, 37.41],
      bery: ["Berryessa", -121.8748, 37.3687],
      cast: ["Castro Valley", -122.0756, 37.6907],
      wdub: ["West Dublin/Pleasanton", -121.9282, 37.6998],
      dubl: ["Dublin/Pleasanton", -121.8992, 37.7016],
      rock: ["Rockridge", -122.2514, 37.8447],
      orin: ["Orinda", -122.1838, 37.8784],
      lafy: ["Lafayette", -122.1247, 37.8932],
      wcrk: ["Walnut Creek", -122.0675, 37.9055],
      phil: ["Pleasant Hill", -122.056, 37.9285],
      conc: ["Concord", -122.0291, 37.9737],
      ncon: ["North Concord", -122.0247, 38.0032],
      pitt: ["Pittsburg/Bay Point", -121.9451, 38.0189],
      antc: ["Antioch", -121.7804, 37.9954],
    },
    [
      ["Antioch to Millbrae", "#F2B705", "antc pitt ncon conc phil wcrk lafy orin rock mcar n19th n12th wo embr mont powl civc n16th n24th glen balb daly colm ssan sbrn sfia mlbr"],
      ["Richmond to Daly City", "#D7352B", "rich deln plza nbrk dbrk ashb mcar n19th n12th wo embr mont powl civc n16th n24th glen balb daly"],
      ["Dublin to Daly City", "#1F8FC4", "dubl wdub cast bayf sanl cols ftvl lake wo embr mont powl civc n16th n24th glen balb daly"],
      ["Berryessa to Daly City", "#3E9B4F", "bery mlpt warm frmt ucty shay hayw bayf sanl cols ftvl lake wo embr mont powl civc n16th n24th glen balb daly"],
      ["Berryessa to Richmond", "#E8772E", "bery mlpt warm frmt ucty shay hayw bayf sanl cols ftvl lake n12th n19th mcar ashb dbrk nbrk plza deln rich"],
    ]
  );

/** The Hudson beside both vans. Natural Earth (public domain). */
export const hudson: WaterFeatures = {
  areas: [],
  rivers: [
    {
      name: "Hudson",
      points: [[-73.848, 42.255], [-73.942, 42.105], [-73.945, 42.085], [-73.94, 42.044], [-73.956, 41.975], [-73.951, 41.959], [-73.947, 41.95], [-73.949, 41.939], [-73.953, 41.928], [-73.955, 41.918], [-73.953, 41.906], [-73.943, 41.885], [-73.94, 41.873], [-73.942, 41.856], [-73.952, 41.817], [-73.955, 41.801], [-73.953, 41.782], [-73.948, 41.765], [-73.941, 41.737], [-73.947, 41.648]],
    },
  ],
};
