// Copy of LocalInfoSnapshot in backend/src/local-info/service.ts.
export type Units = "celsius" | "fahrenheit";
export type WeatherDay = { date: string; max: number; min: number; text: string; code: number };
export type Weather = { now: { temp: number; text: string; code: number; isDay: boolean }; days: WeatherDay[]; updatedAt: string };
export type Flight = { number: string; airline: string; place: string; placeIata?: string; time: string; expected?: string; status: string; terminal?: string; gate?: string };
export type LocalInfo = {
  units: Units;
  weather: Weather | null;
  airport: { iata: string; name: string; city: string } | null;
  flights: { departures: Flight[]; arrivals: Flight[]; updatedAt: string } | null;
  attribution: string[];
  /** Time zones for the world clock. An older server sends none. */
  clocks?: string[];
  /** Headlines from the feeds the hotel chose. An older server sends none. */
  news?: { title: string; source: string; at: string | null }[];
};

export const unitMark = (u: Units) => (u === "fahrenheit" ? "°F" : "°C");

// Same limits as the backend; the TV applies them itself so a lost backend can't leave old data on screen.
const WEATHER_MAX_AGE = 3 * 60 * 60_000;
const FLIGHTS_MAX_AGE = 60 * 60_000;

/** The info with anything too old removed (and its credit with it). */
export function fresh(info: LocalInfo | null, now: number): LocalInfo | null {
  if (!info) return null;
  const ok = (iso: string | undefined, max: number) => now - Date.parse(iso ?? "") <= max;
  const weather = info.weather && ok(info.weather.updatedAt, WEATHER_MAX_AGE) ? info.weather : null;
  const flights = info.flights && ok(info.flights.updatedAt, FLIGHTS_MAX_AGE) ? info.flights : null;
  // Partial or odd answers (an older backend, a proxy page) count as "no data".
  if (!Array.isArray(info.attribution)) return { units: info.units === "fahrenheit" ? "fahrenheit" : "celsius", weather, flights, airport: info.airport ?? null, attribution: [], clocks: info.clocks };
  if (weather === info.weather && flights === info.flights) return info;
  const attribution = info.attribution.filter((a) => (a.startsWith("Weather") ? weather : a.startsWith("Flight") ? flights : true));
  return { ...info, weather, flights, attribution };
}
