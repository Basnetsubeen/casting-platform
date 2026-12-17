# Weather, nearest airport and live flights on the TV — design

Date: 2026-12-05. Status: building (the owner said "keep going" without further questions; the calls below are the builder's).

## Why

Roadmap item after TV classes: guests see local weather and the flights at the hotel's nearest airport on the TV, based on where the hotel is. Today the "weather" on the TV is a line staff type by hand, and the system has no idea where the hotel is. Nonius TV offers weather and flights; ours should be easier to set up (pick the hotel location, confirm the suggested airport, paste a key) and never show stale or made-up data as if it were live.

## Goals

- Hotel location (latitude, longitude) and temperature unit, set once in the console.
- Nearest airports suggested from the location; staff confirm one.
- Live weather: now (temperature, condition) and a 3-day forecast.
- Live flights at the chosen airport: departures and arrivals for roughly the next 11 hours, with status, expected time, terminal and gate.
- A new TV tile type, **Weather & flights** (`weather`), in the class tile builder. The TV home's weather line uses the live reading when there is one.

## Non-goals (v1)

- Flight search or tracking a guest's own booking; maps of aircraft.
- More than one airport per hotel; per-class locations.
- Severe-weather alerts.

## Anti-goals

- Never show a made-up reading. No data → the line or section is left out, with a plain message on the Weather & flights screen.
- A provider outage or no internet must not blank the TV: the backend keeps the last good data and says how old it is; data older than its limit (weather 3 h, flights 1 h) is withheld.
- Keys never go back to the console or the TV.
- No guest data is sent to any provider.

## Builder's calls

- **Weather source: Open-Meteo.** No key needed to try it. Its free service is for non-commercial use, so the console takes an optional Open-Meteo key (commercial plan, `customer-api.open-meteo.com` with `apikey`) and says so. Attribution "Weather data by Open-Meteo.com" is shown on the TV (CC BY 4.0).
- **Flights source: AeroDataBox** FIDS endpoint, via RapidAPI or API.market (the hotel picks where it bought the key). One call returns both directions: `/flights/airports/iata/{code}?offsetMinutes=-60&durationMinutes=660&direction=Both&withLeg=false&withCancelled=true&withCodeshared=false&withCargo=false&withPrivate=false`. Refreshed every 20 minutes (about 2,200 calls a month, inside the Pro plan). "Flight data by AeroDataBox" is shown on the TV.
- **Nearest airport:** a bundled list built from OurAirports (public domain): large and medium airports with scheduled service and an IATA code. Distance by great-circle formula. Works offline.
- **Storage:** no migration. Settings live in `SiteConfig` id `local-info`, the same way PMS settings do; secrets are kept there and shown to the console only as "key set".
- **Where in the console:** Configuration → Property → "Location, weather and flights" (`config.manage`). The tile is added in Guest content → TV home like any other.
- **Public endpoint:** `GET /api/tv/local-info` → `{ units, weather?, airport?, flights?, attribution[] }`, no guest data, short cache. The TV polls it every 60 s and keeps its last good copy.
- **Refresh:** a backend loop (weather every 15 min, flights every 20 min) only when configured; failures are logged without the key.

## Testing

- Backend: weather parsing and WMO text, unit conversion, stale-data withholding, nearest-airport ordering, flight parsing (status, expected time, other airport), key never in console/public output, settings validation, permissions on staff routes.
- TV: the view renders weather, forecast, departures/arrivals switch, empty states, attribution; the home weather line prefers live data.
- Console: type-check and build; browser check of setting the location, picking the airport, and the TV showing weather.

## Left open

- The AeroDataBox cost tier of the FIDS call (1 or 2 units) was not confirmed; the 20-minute refresh fits the Pro plan either way.
- A real AeroDataBox key is needed to verify live flights end to end; tests use a recorded response shape from the published OpenAPI spec.
