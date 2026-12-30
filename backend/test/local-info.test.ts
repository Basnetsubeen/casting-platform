import { describe, expect, it } from "vitest";
import { buildTestApp, bearer } from "./helpers.js";
import { flightsRequest, parseFlights, parseWeather, weatherUrl } from "../src/local-info/providers.js";
import { nearestAirports, type Airport } from "../src/local-info/airports.js";
import { LocalInfo, MemoryLocalInfoStore, DEFAULT_LOCAL_INFO, type LocalInfoSettings } from "../src/local-info/service.js";
import { registerLocalInfoRoutes } from "../src/local-info/routes.js";

const SYD: Airport = { iata: "SYD", name: "Sydney Kingsford Smith International Airport", city: "Sydney", country: "AU", lat: -33.9461, lon: 151.177 };
const MEL: Airport = { iata: "MEL", name: "Melbourne International Airport", city: "Melbourne", country: "AU", lat: -37.6733, lon: 144.843 };
const BNE: Airport = { iata: "BNE", name: "Brisbane International Airport", city: "Brisbane", country: "AU", lat: -27.3842, lon: 153.117 };
const AIRPORTS = [MEL, BNE, SYD];

const meteo = {
  timezone: "Australia/Sydney",
  current: { time: "2026-12-05T12:00", temperature_2m: 24.6, weather_code: 2, is_day: 1 },
  daily: {
    time: ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"],
    temperature_2m_max: [27.2, 25.1, 30.4, 22.9],
    temperature_2m_min: [18.4, 17.0, 19.6, 16.2],
    weather_code: [2, 61, 0, 95],
  },
};

const fids = {
  departures: [
    {
      number: "QF 1", status: "Boarding", codeshareStatus: "IsOperator", isCargo: false,
      airline: { name: "Qantas" },
      movement: {
        airport: { iata: "SIN", name: "Singapore Changi", municipalityName: "Singapore" },
        scheduledTime: { utc: "2026-12-05 05:30Z", local: "2026-12-05 16:30+11:00" },
        revisedTime: { utc: "2026-12-05 05:45Z", local: "2026-12-05 16:45+11:00" },
        terminal: "1", gate: "54",
      },
    },
    {
      number: "VA 801", status: "Canceled", codeshareStatus: "IsOperator", isCargo: false,
      airline: { name: "Virgin Australia" },
      movement: {
        airport: { iata: "MEL", name: "Melbourne", municipalityName: "Melbourne" },
        scheduledTime: { utc: "2026-12-05 03:00Z", local: "2026-12-05 14:00+11:00" },
      },
    },
  ],
  arrivals: [
    {
      number: "JQ 502", status: "Unknown", codeshareStatus: "IsOperator", isCargo: false,
      airline: { name: "Jetstar" },
      movement: {
        airport: { iata: "OOL", name: "Gold Coast", municipalityName: "Coolangatta" },
        scheduledTime: { utc: "2026-12-05 04:10Z", local: "2026-12-05 15:10+11:00" },
        revisedTime: { utc: "2026-12-05 04:10Z", local: "2026-12-05 15:10+11:00" },
      },
    },
  ],
};

const settings = (s: Partial<LocalInfoSettings> = {}): LocalInfoSettings => ({ ...DEFAULT_LOCAL_INFO, latitude: -33.87, longitude: 151.21, airportIata: "SYD", ...s });

type Call = { url: string; headers: Record<string, string> };
function fakeFetch(calls: Call[], bodies: { weather?: unknown; flights?: unknown; fail?: boolean } = {}) {
  return async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, headers: init?.headers ?? {} });
    if (bodies.fail) throw new Error("offline");
    const body = url.includes("open-meteo") ? bodies.weather ?? meteo : bodies.flights ?? fids;
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
}

describe("weather provider", () => {
  it("asks Open-Meteo's free service without a key and its customer service with one", () => {
    const free = new URL(weatherUrl(settings()));
    expect(free.origin).toBe("https://api.open-meteo.com");
    expect(free.searchParams.get("latitude")).toBe("-33.87");
    expect(free.searchParams.get("current")).toBe("temperature_2m,weather_code,is_day");
    expect(free.searchParams.get("daily")).toBe("temperature_2m_max,temperature_2m_min,weather_code");
    expect(free.searchParams.get("forecast_days")).toBe("4");
    expect(free.searchParams.get("timezone")).toBe("auto");
    expect(free.searchParams.has("temperature_unit")).toBe(false);
    const paid = new URL(weatherUrl(settings({ weatherKey: "k1", units: "fahrenheit" })));
    expect(paid.origin).toBe("https://customer-api.open-meteo.com");
    expect(paid.searchParams.get("apikey")).toBe("k1");
    expect(paid.searchParams.get("temperature_unit")).toBe("fahrenheit");
  });

  it("turns a reading into rounded temperatures and plain words", () => {
    expect(parseWeather(meteo)).toEqual({
      now: { temp: 25, text: "Partly cloudy", code: 2, isDay: true },
      days: [
        { date: "2026-12-05", max: 27, min: 18, text: "Partly cloudy", code: 2 },
        { date: "2026-12-06", max: 25, min: 17, text: "Slight rain", code: 61 },
        { date: "2026-12-07", max: 30, min: 20, text: "Clear sky", code: 0 },
        { date: "2026-12-08", max: 23, min: 16, text: "Thunderstorm", code: 95 },
      ],
    });
  });

  it("rejects a reading without a current temperature", () => {
    expect(() => parseWeather({ current: {}, daily: meteo.daily })).toThrow();
  });
});

describe("flights provider", () => {
  it("builds one AeroDataBox call for both directions via RapidAPI or API.market", () => {
    const r = flightsRequest({ via: "rapidapi", key: "abc" }, "syd");
    expect(r.url).toBe(
      "https://aerodatabox.p.rapidapi.com/flights/airports/iata/SYD?offsetMinutes=-60&durationMinutes=660&direction=Both&withLeg=false&withCancelled=true&withCodeshared=false&withCargo=false&withPrivate=false&withLocation=false",
    );
    expect(r.headers).toEqual({ "X-RapidAPI-Key": "abc", "X-RapidAPI-Host": "aerodatabox.p.rapidapi.com" });
    const m = flightsRequest({ via: "apimarket", key: "xyz" }, "SYD");
    expect(m.url.startsWith("https://prod.api.market/api/v1/aedbx/aerodatabox/flights/airports/iata/SYD?")).toBe(true);
    expect(m.headers).toEqual({ "x-api-market-key": "xyz" });
  });

  it("turns the board into plain rows sorted by time", () => {
    const b = parseFlights(fids);
    expect(b.departures).toEqual([
      { number: "VA 801", airline: "Virgin Australia", place: "Melbourne", placeIata: "MEL", time: "14:00", status: "Cancelled" },
      { number: "QF 1", airline: "Qantas", place: "Singapore", placeIata: "SIN", time: "16:30", expected: "16:45", status: "Boarding", terminal: "1", gate: "54" },
    ]);
    expect(b.arrivals).toEqual([{ number: "JQ 502", airline: "Jetstar", place: "Coolangatta", placeIata: "OOL", time: "15:10", status: "" }]);
  });

  it("copes with missing lists and skips flights without a time", () => {
    expect(parseFlights({})).toEqual({ departures: [], arrivals: [] });
    expect(parseFlights({ departures: [{ number: "X 1", status: "Expected", movement: {} }] }).departures).toEqual([]);
  });
});

describe("flight times", () => {
  it("falls back to the predicted time when the revised one has no local time", () => {
    const raw = { departures: [{ number: "X 1", status: "Delayed", movement: { scheduledTime: { utc: "2026-12-05 05:30Z", local: "2026-12-05 16:30+11:00" }, revisedTime: { utc: "2026-12-05 06:00Z" }, predictedTime: { local: "2026-12-05 17:05+11:00" } } }] };
    expect(parseFlights(raw).departures[0].expected).toBe("17:05");
  });
});

describe("nearest airports", () => {
  it("orders airports by distance from the hotel", () => {
    const n = nearestAirports(AIRPORTS, -33.87, 151.21, 2);
    expect(n.map((a) => a.iata)).toEqual(["SYD", "MEL"]);
    expect(n[0].distanceKm).toBe(9);
  });
});

describe("local info service", () => {
  it("does nothing until the hotel location is set", async () => {
    const calls: Call[] = [];
    const svc = new LocalInfo(new MemoryLocalInfoStore(), fakeFetch(calls), AIRPORTS);
    await svc.refreshWeather();
    await svc.refreshFlights();
    expect(calls).toEqual([]);
    expect(await svc.snapshot()).toEqual({ units: "celsius", clocks: [], news: [], weather: null, airport: null, flights: null, attribution: [] });
  });

  it("keeps the last good reading when the provider fails, and withholds it once too old", async () => {
    const calls: Call[] = [];
    let now = Date.parse("2026-12-05T01:00:00Z");
    const store = new MemoryLocalInfoStore(settings({ flightsKey: "abc" }));
    let fail = false;
    const fetchFn = async (url: string, init?: { headers?: Record<string, string> }) => (fail ? Promise.reject(new Error("offline")) : fakeFetch(calls)(url, init));
    const svc = new LocalInfo(store, fetchFn, AIRPORTS, () => now);
    await svc.refreshWeather();
    await svc.refreshFlights();
    fail = true;
    now += 50 * 60_000;
    await expect(svc.refreshWeather()).rejects.toThrow("offline");
    let s = await svc.snapshot();
    expect(s.weather?.now.temp).toBe(25);
    expect(s.weather?.updatedAt).toBe("2026-12-05T01:00:00.000Z");
    expect(s.flights?.departures).toHaveLength(2);
    expect(s.airport).toEqual({ iata: "SYD", name: SYD.name, city: "Sydney" });
    expect(s.attribution).toEqual(["Weather data by Open-Meteo.com", "Flight data by AeroDataBox"]);
    now += 20 * 60_000; // flights now 70 min old
    s = await svc.snapshot();
    expect(s.flights).toBeNull();
    expect(s.weather).not.toBeNull();
    now += 120 * 60_000; // weather now over 3 h old
    expect((await svc.snapshot()).weather).toBeNull();
  });

  it("skips flights without a key or an airport", async () => {
    const calls: Call[] = [];
    const svc = new LocalInfo(new MemoryLocalInfoStore(settings()), fakeFetch(calls), AIRPORTS);
    await svc.refreshFlights();
    expect(calls).toEqual([]);
  });

  it("never stores a reading fetched for settings that changed meanwhile", async () => {
    const store = new MemoryLocalInfoStore(settings({ flightsKey: "abc" }));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fetchFn = async (url: string, init?: { headers?: Record<string, string> }) => { await gate; return fakeFetch([])(url, init); };
    const svc = new LocalInfo(store, fetchFn, AIRPORTS);
    const pending = svc.refreshFlights();
    await svc.saveSettings({ ...(await store.settings()), airportIata: "MEL" });
    release();
    await pending;
    expect((await svc.snapshot()).flights).toBeNull();
  });

  it("keeps showing flights for an airport missing from the list", async () => {
    const svc = new LocalInfo(new MemoryLocalInfoStore(settings({ airportIata: "XYZ", flightsKey: "abc" })), fakeFetch([]), []);
    await svc.refreshFlights();
    const s = await svc.snapshot();
    expect(s.airport).toEqual({ iata: "XYZ", name: "XYZ", city: "" });
    expect(s.flights?.departures).toHaveLength(2);
  });

  it("does not put the key in a provider error", async () => {
    const fetchFn = async () => new Response("no", { status: 500 });
    const svc = new LocalInfo(new MemoryLocalInfoStore(settings({ weatherKey: "SECRETKEY", flightsKey: "SECRETKEY" })), fetchFn, AIRPORTS);
    await expect(svc.refreshWeather()).rejects.toThrow("Weather service answered 500");
    await expect(svc.refreshFlights()).rejects.toThrow("Flight service answered 500");
  });

  it("forgets readings when the location or units change", async () => {
    const calls: Call[] = [];
    const store = new MemoryLocalInfoStore(settings());
    const svc = new LocalInfo(store, fakeFetch(calls), AIRPORTS);
    await svc.refreshWeather();
    await svc.saveSettings({ ...(await store.settings()), units: "fahrenheit" });
    expect((await svc.snapshot()).weather).toBeNull();
  });
});

async function setupRoutes(s: Partial<LocalInfoSettings> = {}) {
  const calls: Call[] = [];
  const store = new MemoryLocalInfoStore({ ...DEFAULT_LOCAL_INFO, ...s });
  const svc = new LocalInfo(store, fakeFetch(calls), AIRPORTS);
  const { app, tokenFor } = await buildTestApp((a) => { a.decorate("localInfo", svc); registerLocalInfoRoutes(a); });
  const h = bearer((await tokenFor("ADMINISTRATOR")).token);
  return { app, h, tokenFor, store, svc, calls };
}

describe("local info routes", () => {
  it("needs config.manage on every staff route", async () => {
    const { app, tokenFor } = await setupRoutes();
    const h = bearer((await tokenFor("CONTENT_EDITOR")).token);
    for (const [method, url] of [["GET", "/api/local-info/settings"], ["PUT", "/api/local-info/settings"], ["GET", "/api/local-info/airports?lat=1&lon=2"], ["POST", "/api/local-info/refresh"]] as const) {
      expect((await app.inject({ method, url, headers: h, payload: method === "GET" ? undefined : {} })).statusCode).toBe(403);
      expect((await app.inject({ method, url, payload: method === "GET" ? undefined : {} })).statusCode).toBe(401);
    }
  });

  it("saves settings and never sends keys back", async () => {
    const { app, h, store } = await setupRoutes();
    const put = await app.inject({
      method: "PUT", url: "/api/local-info/settings", headers: h,
      payload: { latitude: -33.87, longitude: 151.21, units: "celsius", airportIata: "syd", flightsVia: "rapidapi", flightsKey: "  secret-1 ", weatherKey: "w-1" },
    });
    expect(put.statusCode).toBe(200);
    expect(JSON.stringify(put.json())).not.toContain("secret-1");
    expect(JSON.stringify(put.json())).not.toContain("w-1");
    expect(put.json()).toMatchObject({ latitude: -33.87, airportIata: "SYD", airport: { iata: "SYD", city: "Sydney" }, flightsKeySet: true, weatherKeySet: true });
    expect((await store.settings()).flightsKey).toBe("secret-1");
    // Missing keys are kept; null clears.
    await app.inject({ method: "PUT", url: "/api/local-info/settings", headers: h, payload: { latitude: -33.87, longitude: 151.21, units: "celsius", airportIata: "SYD", flightsVia: "apimarket", weatherKey: null } });
    const got = (await app.inject({ method: "GET", url: "/api/local-info/settings", headers: h })).json();
    expect(got).toMatchObject({ flightsVia: "apimarket", flightsKeySet: true, weatherKeySet: false });
  });

  it("rejects an impossible location and an unknown airport", async () => {
    const { app, h } = await setupRoutes();
    const bad = await app.inject({ method: "PUT", url: "/api/local-info/settings", headers: h, payload: { latitude: 95, longitude: 0, units: "celsius", airportIata: null, flightsVia: "rapidapi" } });
    expect(bad.statusCode).toBe(400);
    const nope = await app.inject({ method: "PUT", url: "/api/local-info/settings", headers: h, payload: { latitude: 1, longitude: 2, units: "celsius", airportIata: "ZZZ", flightsVia: "rapidapi" } });
    expect(nope.statusCode).toBe(400);
    expect(nope.json().message).toBe("Unknown airport code");
  });

  it("accepts any 3-letter code when no airport list is installed", async () => {
    const store = new MemoryLocalInfoStore();
    const svc = new LocalInfo(store, fakeFetch([]), []);
    const { app, tokenFor } = await buildTestApp((a) => { a.decorate("localInfo", svc); registerLocalInfoRoutes(a); });
    const h = bearer((await tokenFor("ADMINISTRATOR")).token);
    const res = await app.inject({ method: "PUT", url: "/api/local-info/settings", headers: h, payload: { latitude: 1, longitude: 2, units: "celsius", airportIata: "xyz", flightsVia: "rapidapi" } });
    expect(res.statusCode).toBe(200);
    expect((await store.settings()).airportIata).toBe("XYZ");
  });

  it("fetches fresh data straight after a save", async () => {
    const { app, h, svc } = await setupRoutes();
    await app.inject({ method: "PUT", url: "/api/local-info/settings", headers: h, payload: { latitude: -33.87, longitude: 151.21, units: "celsius", airportIata: "SYD", flightsVia: "rapidapi", flightsKey: "k" } });
    await new Promise((r) => setTimeout(r, 20));
    const s = await svc.snapshot();
    expect(s.weather?.now.temp).toBe(25);
    expect(s.flights?.departures).toHaveLength(2);
  });

  it("allows Check now once a minute", async () => {
    const { app, h } = await setupRoutes(settings({ flightsKey: "abc" }));
    expect((await app.inject({ method: "POST", url: "/api/local-info/refresh", headers: h, payload: {} })).statusCode).toBe(200);
    const again = await app.inject({ method: "POST", url: "/api/local-info/refresh", headers: h, payload: {} });
    expect(again.statusCode).toBe(429);
    expect(again.json().message).toBe("Checked less than a minute ago — try again shortly");
  });

  it("rejects an empty location in the airport search", async () => {
    const { app, h } = await setupRoutes();
    expect((await app.inject({ method: "GET", url: "/api/local-info/airports?lat=&lon=", headers: h })).statusCode).toBe(400);
  });

  it("suggests the nearest airports", async () => {
    const { app, h } = await setupRoutes();
    const res = await app.inject({ method: "GET", url: "/api/local-info/airports?lat=-33.87&lon=151.21", headers: h });
    expect(res.json().map((a: Airport) => a.iata)).toEqual(["SYD", "MEL", "BNE"]);
  });

  it("refreshes on demand and reports each source", async () => {
    const { app, h } = await setupRoutes(settings({ flightsKey: "abc" }));
    const res = await app.inject({ method: "POST", url: "/api/local-info/refresh", headers: h, payload: {} });
    expect(res.json()).toEqual({ weather: "ok", flights: "ok", news: "not set up" });
  });

  it("serves the TV a public snapshot without keys", async () => {
    const { app, svc } = await setupRoutes(settings({ flightsKey: "abc" }));
    await svc.refreshWeather();
    await svc.refreshFlights();
    const res = await app.inject({ method: "GET", url: "/api/tv/local-info" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=30");
    expect(res.json()).toMatchObject({ units: "celsius", weather: { now: { temp: 25 } }, airport: { iata: "SYD" }, flights: { departures: [{ number: "VA 801" }, { number: "QF 1" }] } });
    expect(res.body).not.toContain("abc");
  });
});
