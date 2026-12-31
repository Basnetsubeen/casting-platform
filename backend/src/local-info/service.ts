import type { PrismaClient } from "@prisma/client";
import { nearestAirports, type Airport } from "./airports.js";
import type { Place } from "../fleet/place.js";
import { download } from "../iptv/guide-source.js";
import { parseNews, type Headline } from "./news.js";
import { flightsRequest, parseFlights, parseWeather, weatherUrl, type Board, type FlightsVia, type Units, type Weather } from "./providers.js";

/** SiteConfig id "local-info". Keys (weatherKey, flightsKey) never leave the backend. */
export type LocalInfoSettings = {
  latitude: number | null;
  longitude: number | null;
  units: Units;
  airportIata: string | null;
  flightsVia: FlightsVia;
  /** Time zones for the world clock, such as "Asia/Tokyo". */
  clocks: string[];
  /** Public news feeds (RSS or Atom) the hotel chose. */
  news: string[];
  weatherKey?: string;
  flightsKey?: string;
};

export const DEFAULT_LOCAL_INFO: LocalInfoSettings = { latitude: null, longitude: null, units: "celsius", airportIata: null, flightsVia: "rapidapi", clocks: [], news: [] };

export type LocalInfoSnapshot = {
  units: Units;
  weather: (Weather & { updatedAt: string }) | null;
  airport: { iata: string; name: string; city: string } | null;
  flights: (Board & { updatedAt: string }) | null;
  attribution: string[];
  clocks: string[];
  news: Headline[];
};

export interface LocalInfoStore {
  settings(): Promise<LocalInfoSettings>;
  save(s: LocalInfoSettings): Promise<void>;
}

export class MemoryLocalInfoStore implements LocalInfoStore {
  constructor(private s: LocalInfoSettings = DEFAULT_LOCAL_INFO) {}
  async settings() { return structuredClone(this.s); }
  async save(s: LocalInfoSettings) { this.s = structuredClone(s); }
}

const ID = "local-info";
export class PrismaLocalInfoStore implements LocalInfoStore {
  constructor(private db: PrismaClient) {}
  async settings(): Promise<LocalInfoSettings> {
    const row = await this.db.siteConfig.findUnique({ where: { id: ID } });
    return { ...DEFAULT_LOCAL_INFO, ...(row?.payload as Partial<LocalInfoSettings> | null) };
  }
  async save(s: LocalInfoSettings) {
    const payload = s as object;
    await this.db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload }, update: { payload } });
  }
}

export type FetchFn = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

// Older than this, a reading is withheld rather than shown as current.
const WEATHER_MAX_AGE = 3 * 60 * 60_000;
const FLIGHTS_MAX_AGE = 60 * 60_000;
const NEWS_MAX_AGE = 6 * 60 * 60_000;
const NEWS_EVERY = 20 * 60_000;
// Flights every 20 min ≈ 2,200 AeroDataBox calls a month (inside the Pro plan).
const WEATHER_EVERY = 15 * 60_000;
const FLIGHTS_EVERY = 20 * 60_000;

async function getJson(fetchFn: FetchFn, url: string, headers: Record<string, string>, what: string): Promise<unknown> {
  const res = await fetchFn(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${what} service answered ${res.status}`);
  return res.json();
}

/** Fetches weather and flights for the hotel's location and keeps the last good copy of each. */
export class LocalInfo {
  private weather: { data: Weather; at: number } | null = null;
  private flights: { data: Board; at: number } | null = null;
  private readonly news = new Map<string, { data: Headline[]; at: number }>();
  private timers: NodeJS.Timeout[] = [];
  // Bumped on every save; a fetch started under older settings is thrown away.
  private generation = 0;

  constructor(
    private store: LocalInfoStore,
    private fetchFn: FetchFn,
    private airports: Airport[],
    private now: () => number = Date.now,
    private feed: (url: string) => Promise<Buffer> = download,
  ) {}

  settings() { return this.store.settings(); }

  airport(iata: string | null): Airport | null {
    return (iata && this.airports.find((a) => a.iata === iata.toUpperCase())) || null;
  }

  /** For the hub's map and the sky of the 3D hotel. Null before someone sets the location. */
  async place(): Promise<Place | null> {
    const s = await this.store.settings(), near = (v: number) => Math.round(v * 100) / 100;
    if (s.latitude === null || s.longitude === null) return null;
    const now = (await this.snapshot()).weather?.now;
    return { lat: near(s.latitude), lon: near(s.longitude), zone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...(now && { weather: { code: now.code, temp: now.temp, unit: s.units === "celsius" ? "C" : "F" } }) };
  }

  /** Towns with an airport, by name. */
  towns(search: string) {
    const plain = (v: string) => v.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase(), q = plain(search), seen = new Set<string>();
    return this.airports.filter((a) => plain(a.city).startsWith(q) || plain(a.name).startsWith(q)).filter((a) => { const k = a.city + a.country; return !seen.has(k) && !!seen.add(k); }).slice(0, 12).map((a) => ({ name: a.city, country: a.country, lat: a.lat, lon: a.lon }));
  }

  nearest(lat: number, lon: number) {
    return nearestAirports(this.airports, lat, lon, 5);
  }

  async saveSettings(next: LocalInfoSettings) {
    const prev = await this.store.settings();
    this.generation++;
    await this.store.save(next);
    if (prev.latitude !== next.latitude || prev.longitude !== next.longitude || prev.units !== next.units || prev.weatherKey !== next.weatherKey) this.weather = null;
    if (prev.airportIata !== next.airportIata || prev.flightsKey !== next.flightsKey || prev.flightsVia !== next.flightsVia) this.flights = null;
  }

  /** Returns false when there is nothing to fetch (no location). Throws when the provider fails. */
  async refreshWeather(): Promise<boolean> {
    const s = await this.store.settings();
    if (s.latitude === null || s.longitude === null) return false;
    const gen = this.generation;
    const data = parseWeather(await getJson(this.fetchFn, weatherUrl(s), {}, "Weather"));
    if (gen === this.generation) this.weather = { data, at: this.now() };
    return true;
  }

  /** Returns false when there is nothing to fetch (no airport or key). Throws when the provider fails. */
  async refreshFlights(): Promise<boolean> {
    const s = await this.store.settings();
    if (!s.airportIata || !s.flightsKey) return false;
    const { url, headers } = flightsRequest({ via: s.flightsVia, key: s.flightsKey }, s.airportIata);
    const gen = this.generation;
    const data = parseFlights(await getJson(this.fetchFn, url, headers, "Flight"));
    if (gen === this.generation) this.flights = { data, at: this.now() };
    return true;
  }

  /** Returns false without feeds. One that fails doesn't stop the others. */
  async refreshNews(): Promise<boolean> {
    const { news } = await this.store.settings(), failed: string[] = [];
    for (const url of this.news.keys()) if (!news.includes(url)) this.news.delete(url);
    await Promise.all(news.map(async (url) => {
      try {
        const data = parseNews(await this.feed(url), this.now());
        if (!data.length) throw new Error();
        this.news.set(url, { data, at: this.now() });
      } catch { failed.push(new URL(url).hostname); }
    }));
    if (failed.length) throw new Error("no headlines from " + failed.join(", "));
    return news.length > 0;
  }

  async snapshot(): Promise<LocalInfoSnapshot> {
    const s = await this.store.settings();
    const now = this.now();
    const w = this.weather && now - this.weather.at <= WEATHER_MAX_AGE ? { ...this.weather.data, updatedAt: new Date(this.weather.at).toISOString() } : null;
    const f = this.flights && now - this.flights.at <= FLIGHTS_MAX_AGE ? { ...this.flights.data, updatedAt: new Date(this.flights.at).toISOString() } : null;
    const a = this.airport(s.airportIata);
    return {
      units: s.units,
      clocks: s.clocks,
      news: s.news.flatMap((url) => { const n = this.news.get(url); return n && now - n.at <= NEWS_MAX_AGE ? n.data.slice(0, 6) : []; }),
      weather: w,
      // An airport missing from the list still gets its flights, under its code.
      airport: a ? { iata: a.iata, name: a.name, city: a.city } : s.airportIata ? { iata: s.airportIata, name: s.airportIata, city: "" } : null,
      flights: f,
      attribution: [...(w ? ["Weather data by Open-Meteo.com"] : []), ...(f ? ["Flight data by AeroDataBox"] : [])],
    };
  }

  /** Whether an airport list is installed (without one, any 3-letter code is accepted). */
  hasAirports() { return this.airports.length > 0; }

  /** Fetches whatever a save cleared, in the background. */
  refreshCleared(log?: { warn: (o: object, m: string) => void }) {
    const warn = (what: string) => (err: Error) => log?.warn({ err: err.message }, `${what} refresh failed`);
    if (!this.weather) this.refreshWeather().catch(warn("Weather"));
    if (!this.flights) this.refreshFlights().catch(warn("Flights"));
    this.refreshNews().catch(warn("News"));
  }

  /** Background refresh; failures are logged (never the key) and the last good copy stays. */
  start(log: { warn: (o: object, m: string) => void }) {
    const run = (fn: () => Promise<boolean>, what: string) => () => {
      fn().catch((err: Error) => log.warn({ err: err.message }, `${what} refresh failed`));
    };
    const weather = run(() => this.refreshWeather(), "Weather");
    const flights = run(() => this.refreshFlights(), "Flights");
    const news = run(() => this.refreshNews(), "News");
    weather();
    flights();
    news();
    this.timers = [setInterval(weather, WEATHER_EVERY), setInterval(flights, FLIGHTS_EVERY), setInterval(news, NEWS_EVERY)];
    for (const t of this.timers) t.unref();
  }

  stop() { this.timers.forEach(clearInterval); }
}
