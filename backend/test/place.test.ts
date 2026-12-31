import { expect, it } from "vitest";
import { place } from "../src/fleet/place.js";
import { summarize, type Hotel } from "../src/fleet/causes.js";
import { report } from "../src/fleet/report.js";
import { DEFAULT_LOCAL_INFO, LocalInfo, MemoryLocalInfoStore } from "../src/local-info/service.js";
import { registerLocalInfoRoutes } from "../src/local-info/routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const AIRPORTS = [{ iata: "SYD", name: "Sydney Airport", city: "Sydney", country: "AU", lat: -33.9461, lon: 151.177 }, { iata: "YQY", name: "Sydney / J.A. Douglas McCurdy Airport", city: "Sydney", country: "CA", lat: 46.1614, lon: -60.0478 },
  { iata: "ZRH", name: "Zürich Airport", city: "Zürich", country: "CH", lat: 47.4581, lon: 8.5481 }];
const sky = { current: { temperature_2m: 19.4, weather_code: 61, is_day: 1 }, daily: {} };
async function info(at: { latitude: number | null; longitude: number | null }, units: "celsius" | "fahrenheit" = "celsius") {
  let now = Date.parse("2026-12-31T07:00:00Z");
  const store = new MemoryLocalInfoStore(), it = new LocalInfo(store, async () => new Response(JSON.stringify(sky)), AIRPORTS, () => now);
  await it.saveSettings({ ...DEFAULT_LOCAL_INFO, ...at, units });
  return { it, later: (ms: number) => { now += ms; } };
}

it("says where the hotel is, to about a kilometre, with its clock and the weather there", async () => {
  const { it: here, later } = await info({ latitude: -33.86882, longitude: 151.20929 });
  expect(await here.place()).toEqual({ lat: -33.87, lon: 151.21, zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  await here.refreshWeather();
  expect(await here.place()).toMatchObject({ weather: { code: 61, temp: 19, unit: "C" } });
  later(86_400_000); // Yesterday's rain is not today's weather.
  expect(await here.place()).not.toHaveProperty("weather");
});
it("says nothing before someone sets the location", async () => {
  expect(await (await info({ latitude: null, longitude: null })).it.place()).toBeNull();
});
it("takes only a real place in a hotel's report", () => {
  const ok = { lat: -33.87, lon: 151.21, zone: "Australia/Sydney" };
  expect(place.safeParse(ok).success).toBe(true);
  for (const wrong of [{ ...ok, lat: 91 }, { ...ok, lon: -181 }, { ...ok, lat: NaN }, { ...ok, zone: "Mars/Base" }, { ...ok, street: "1 George St" }, { ...ok, weather: { code: 100, temp: 1, unit: "C" } }]) expect(place.safeParse(wrong).success).toBe(false);
  expect(report.shape.place.safeParse(undefined).success).toBe(true);
});
it("puts hotels on the map, and shows no weather for one that stopped reporting", () => {
  const now = Date.now(), at = { lat: -33.87, lon: 151.21, zone: "Australia/Sydney", weather: { code: 61, temp: 19, unit: "C" } };
  const hotel = (id: string, more: Partial<Hotel>): Hotel => ({ id, name: id, region: "East", simulated: false, received: new Date(now - 10_000), gateway: null, score: 100, issues: false, enrolled: true, causes: undefined, ...more });
  const r = summarize([hotel("a", { place: at }), hotel("b", { place: at, received: new Date(now - 3_600_000) }), hotel("c", { place: { lat: "x" } }), hotel("d", {})], now), of = (id: string) => r.hotels.find((h) => h.id === id)!.place;
  expect(of("a")).toEqual({ lat: -33.87, lon: 151.21, zone: "Australia/Sydney", weather: { code: 61, text: "Slight rain", temp: 19, unit: "C" } });
  expect(of("b")).toEqual({ lat: -33.87, lon: 151.21, zone: "Australia/Sydney" });
  expect([of("c"), of("d")]).toEqual([null, null]);
});
it("finds a town by name, and gives the place only to people who may see it", async () => {
  const here = (await info({ latitude: 1, longitude: 2 })).it, { app, tokenFor } = await buildTestApp((a) => { a.decorate("localInfo", here); registerLocalInfoRoutes(a); });
  const get = async (url: string, role: "VIEWER" | "ADMINISTRATOR") => app.inject({ url, headers: bearer((await tokenFor(role)).token) });
  expect((await get("/api/local-info/towns?q=zuri", "ADMINISTRATOR")).json()).toEqual([{ name: "Zürich", country: "CH", lat: 47.4581, lon: 8.5481 }]);
  expect((await get("/api/local-info/towns?q=sydney", "ADMINISTRATOR")).json()).toHaveLength(2);
  expect((await get("/api/local-info/towns?q=s", "ADMINISTRATOR")).statusCode).toBe(400);
  expect((await get("/api/local-info/towns?q=sydney", "VIEWER")).statusCode).toBe(403);
  expect((await get("/api/local-info/place", "VIEWER")).json()).toMatchObject({ place: { lat: 1, lon: 2 } });
  expect((await app.inject({ url: "/api/local-info/place" })).statusCode).toBe(401);
  await app.close();
});
