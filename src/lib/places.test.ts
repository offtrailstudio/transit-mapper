import { expect, it, vi } from "vitest";
import { findPlaces } from "./places";

it("returns places, and passes on why a search failed", async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () =>
    Response.json({
      features: [
        {
          properties: {
            name: "Rhinecliff",
            place_formatted: "New York, United States",
            coordinates: { longitude: -73.95, latitude: 41.92 },
          },
        },
      ],
    })
  );
  const places = await findPlaces("Rhinecliff", {
    token: "pk.test",
    near: { lng: -73.9, lat: 42 },
    fetchImpl,
  });
  expect(places).toEqual([
    { id: "Rhinecliff-0", name: "Rhinecliff", fullAddress: "New York, United States", lng: -73.95, lat: 41.92 },
  ]);
  expect(String(fetchImpl.mock.calls[0][0])).toContain("proximity=-73.9%2C42");

  fetchImpl.mockResolvedValue(Response.json({ message: "Not Authorized" }, { status: 401 }));
  await expect(findPlaces("Rhinecliff", { token: "x", fetchImpl })).rejects.toThrow("Not Authorized");
});
