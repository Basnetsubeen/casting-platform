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
};

export const unitMark = (u: Units) => (u === "fahrenheit" ? "°F" : "°C");
