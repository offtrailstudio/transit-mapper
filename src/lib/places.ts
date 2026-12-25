export type Place = {
  id: string;
  name: string;
  fullAddress: string;
  lng: number;
  lat: number;
};

type GeocodeResponse = {
  message?: string;
  features?: {
    id?: string;
    properties: {
      name: string;
      full_address?: string;
      place_formatted?: string;
      coordinates: { longitude: number; latitude: number };
    };
  }[];
};

const ENDPOINT = "https://api.mapbox.com/search/geocode/v6/forward";

/** Up to five places matching what someone typed, nearest to `near` first when it's given. */
export async function findPlaces(
  query: string,
  options: {
    token: string;
    near?: { lng: number; lat: number };
    /** Treat the query as half-typed. Off for a finished name, which matches better whole. */
    autocomplete?: boolean;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  }
): Promise<Place[]> {
  const params = new URLSearchParams({
    q: query,
    access_token: options.token,
    autocomplete: String(options.autocomplete ?? false),
    limit: "5",
  });
  if (options.near) {
    params.set("proximity", `${options.near.lng},${options.near.lat}`);
  }
  const res = await (options.fetchImpl ?? fetch)(`${ENDPOINT}?${params}`, { signal: options.signal });
  const body = (await res.json().catch(() => ({}))) as GeocodeResponse;
  if (!res.ok || !body.features) {
    throw new Error(body.message ?? `Place search failed (${res.status}).`);
  }
  return body.features.map(({ id, properties }, index) => ({
    id: id ?? `${properties.name}-${index}`,
    name: properties.name,
    fullAddress: properties.full_address ?? properties.place_formatted ?? "",
    lng: properties.coordinates.longitude,
    lat: properties.coordinates.latitude,
  }));
}
