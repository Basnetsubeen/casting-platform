/** Open-Meteo (weather) and AeroDataBox (flights): request building and response parsing. No I/O. */

export type Units = "celsius" | "fahrenheit";
export type FlightsVia = "rapidapi" | "apimarket";

export type WeatherNow = { temp: number; text: string; code: number; isDay: boolean };
export type WeatherDay = { date: string; max: number; min: number; text: string; code: number };
export type Weather = { now: WeatherNow; days: WeatherDay[] };

export type Flight = {
  number: string;
  airline: string;
  place: string;
  placeIata?: string;
  time: string;
  expected?: string;
  status: string;
  terminal?: string;
  gate?: string;
};
export type Board = { departures: Flight[]; arrivals: Flight[] };

// WMO weather interpretation codes, as Open-Meteo documents them.
const WMO: Record<number, string> = {
  0: "Clear sky", 1: "Mainly clear", 2: "Partly cloudy", 3: "Overcast",
  45: "Fog", 48: "Depositing rime fog",
  51: "Light drizzle", 53: "Moderate drizzle", 55: "Dense drizzle",
  56: "Light freezing drizzle", 57: "Dense freezing drizzle",
  61: "Slight rain", 63: "Moderate rain", 65: "Heavy rain",
  66: "Light freezing rain", 67: "Heavy freezing rain",
  71: "Slight snowfall", 73: "Moderate snowfall", 75: "Heavy snowfall", 77: "Snow grains",
  80: "Slight rain showers", 81: "Moderate rain showers", 82: "Violent rain showers",
  85: "Slight snow showers", 86: "Heavy snow showers",
  95: "Thunderstorm", 96: "Thunderstorm with slight hail", 99: "Thunderstorm with heavy hail",
};
export const wmoText = (code: number) => WMO[code] ?? "";

export function weatherUrl(s: { latitude: number | null; longitude: number | null; units: Units; weatherKey?: string }): string {
  const u = new URL(s.weatherKey ? "https://customer-api.open-meteo.com/v1/forecast" : "https://api.open-meteo.com/v1/forecast");
  u.searchParams.set("latitude", String(s.latitude));
  u.searchParams.set("longitude", String(s.longitude));
  u.searchParams.set("current", "temperature_2m,weather_code,is_day");
  u.searchParams.set("daily", "temperature_2m_max,temperature_2m_min,weather_code");
  u.searchParams.set("forecast_days", "4");
  u.searchParams.set("timezone", "auto");
  if (s.units === "fahrenheit") u.searchParams.set("temperature_unit", "fahrenheit");
  if (s.weatherKey) u.searchParams.set("apikey", s.weatherKey);
  return u.toString();
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function parseWeather(json: unknown): Weather {
  const j = json as { current?: Record<string, unknown>; daily?: Record<string, unknown[]> };
  const temp = num(j?.current?.temperature_2m);
  const code = num(j?.current?.weather_code);
  if (temp === null || code === null) throw new Error("Weather reading has no current temperature");
  const d = j.daily ?? {};
  const days: WeatherDay[] = [];
  (d.time ?? []).forEach((date, i) => {
    const max = num(d.temperature_2m_max?.[i]), min = num(d.temperature_2m_min?.[i]), c = num(d.weather_code?.[i]);
    if (typeof date === "string" && max !== null && min !== null && c !== null)
      days.push({ date, max: Math.round(max), min: Math.round(min), text: wmoText(c), code: c });
  });
  return { now: { temp: Math.round(temp), text: wmoText(code), code, isDay: j.current?.is_day === 1 }, days };
}

const FLIGHT_QUERY =
  "offsetMinutes=-60&durationMinutes=660&direction=Both&withLeg=false&withCancelled=true&withCodeshared=false&withCargo=false&withPrivate=false&withLocation=false";

export function flightsRequest(cfg: { via: FlightsVia; key: string }, iata: string): { url: string; headers: Record<string, string> } {
  const path = `/flights/airports/iata/${encodeURIComponent(iata.toUpperCase())}?${FLIGHT_QUERY}`;
  return cfg.via === "apimarket"
    ? { url: `https://prod.api.market/api/v1/aedbx/aerodatabox${path}`, headers: { "x-api-market-key": cfg.key } }
    : { url: `https://aerodatabox.p.rapidapi.com${path}`, headers: { "X-RapidAPI-Key": cfg.key, "X-RapidAPI-Host": "aerodatabox.p.rapidapi.com" } };
}

// AeroDataBox FlightStatus → what a guest reads. Unknown shows nothing.
const STATUS: Record<string, string> = {
  Expected: "Scheduled", EnRoute: "En route", CheckIn: "Check-in", Boarding: "Boarding", GateClosed: "Gate closed",
  Departed: "Departed", Delayed: "Delayed", Approaching: "Approaching", Arrived: "Landed",
  Canceled: "Cancelled", CanceledUncertain: "Cancelled", Diverted: "Diverted",
};

type Time = { utc?: string; local?: string };
type RawFlight = {
  number?: string;
  status?: string;
  airline?: { name?: string };
  movement?: { airport?: { iata?: string; name?: string; municipalityName?: string }; scheduledTime?: Time; revisedTime?: Time; predictedTime?: Time; terminal?: string; gate?: string };
};

// "2026-12-05 16:30+11:00" → "16:30" (the airport's local clock, as the board shows it).
const hhmm = (t?: Time) => (t?.local && /^\d{4}-\d{2}-\d{2}[ T](\d{2}:\d{2})/.exec(t.local)?.[1]) || null;

function toFlight(f: RawFlight): (Flight & { sortKey: string }) | null {
  const m = f.movement;
  const time = hhmm(m?.scheduledTime);
  if (!f.number || !time) return null;
  const expected = hhmm(m?.revisedTime) ?? hhmm(m?.predictedTime);
  const place = m?.airport?.municipalityName || m?.airport?.name || "";
  return {
    number: f.number,
    airline: f.airline?.name ?? "",
    place,
    ...(m?.airport?.iata && { placeIata: m.airport.iata }),
    time,
    ...(expected && expected !== time && { expected }),
    status: STATUS[f.status ?? ""] ?? "",
    ...(m?.terminal && { terminal: m.terminal }),
    ...(m?.gate && { gate: m.gate }),
    sortKey: m?.scheduledTime?.utc ?? time,
  };
}

const MAX_ROWS = 40;
function list(raw: unknown): Flight[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((f) => toFlight(f as RawFlight))
    .filter((f): f is Flight & { sortKey: string } => f !== null)
    .sort((a, b) => a.sortKey.localeCompare(b.sortKey))
    .slice(0, MAX_ROWS)
    .map(({ sortKey: _s, ...f }) => f);
}

export function parseFlights(json: unknown): Board {
  const j = (json ?? {}) as { departures?: unknown; arrivals?: unknown };
  return { departures: list(j.departures), arrivals: list(j.arrivals) };
}
