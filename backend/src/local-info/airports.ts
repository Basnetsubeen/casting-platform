import { readFileSync } from "node:fs";

/** One airport from the bundled list (OurAirports, public domain; scheduled-service airports with an IATA code). */
export type Airport = { iata: string; name: string; city: string; country: string; lat: number; lon: number };

const R = 6371; // km
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in km. */
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function nearestAirports(list: Airport[], lat: number, lon: number, n = 5): (Airport & { distanceKm: number })[] {
  return list
    .map((a) => ({ ...a, distanceKm: Math.round(distanceKm(lat, lon, a.lat, a.lon)) }))
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, n);
}

/** Reads backend/data/airports.json (built by scripts/build-airports.mjs); an empty list when it is missing. */
export function loadAirports(): Airport[] {
  try {
    return JSON.parse(readFileSync(new URL("../../data/airports.json", import.meta.url), "utf8")) as Airport[];
  } catch {
    return [];
  }
}
