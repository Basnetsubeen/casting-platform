"use client";

import { useEffect, useState } from "react";
import HotelTime from "./HotelTime";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";

// Mirrors the view in backend/src/local-info/routes.ts.
type Units = "celsius" | "fahrenheit";
type Via = "rapidapi" | "apimarket";
type Airport = { iata: string; name: string; city: string; country: string; distanceKm?: number };
type Settings = {
  latitude: number | null;
  longitude: number | null;
  units: Units;
  airportIata: string | null;
  airport: Airport | null;
  flightsVia: Via;
  clocks: string[];
  news?: string[];
  weatherKeySet: boolean;
  flightsKeySet: boolean;
};

type Town = { name: string; country: string; lat: number; lon: number };
const country = (code: string) => { try { return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code; } catch { return code; } };
const ZONES = Intl.supportedValuesOf("timeZone").filter((z) => z.includes("/"));
const city = (z: string) => z.split("/").pop()!.replace(/_/g, " ");
const num = (s: string) => (s.trim() === "" ? null : Number(s));

/** System → Hotel settings → Location, time and weather. Keys are write-only: the backend only says whether one is set. */
export default function LocalInfoPanel() {
  const { token } = useCmsAuth();
  const [saved, setSaved] = useState<Settings | null>(null);
  const [lat, setLat] = useState("");
  const [lon, setLon] = useState("");
  const [units, setUnits] = useState<Units>("celsius");
  const [iata, setIata] = useState("");
  const [via, setVia] = useState<Via>("rapidapi");
  const [clocks, setClocks] = useState<string[]>([]);
  const [news, setNews] = useState(["", "", ""]);
  const feeds = news.map((n) => n.trim()).filter(Boolean);
  const [flightsKey, setFlightsKey] = useState("");
  const [weatherKey, setWeatherKey] = useState("");
  const [nearby, setNearby] = useState<Airport[] | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false), [canLocate, setLocate] = useState(false);
  useEffect(() => setLocate(window.isSecureContext && "geolocation" in navigator), []);

  const apply = (s: Settings) => {
    setSaved(s);
    setLat(s.latitude?.toString() ?? "");
    setLon(s.longitude?.toString() ?? "");
    setUnits(s.units);
    setIata(s.airportIata ?? "");
    setVia(s.flightsVia);
    setClocks(s.clocks ?? []);
    setNews([0, 1, 2].map((i) => s.news?.[i] ?? ""));
    setFlightsKey("");
    setWeatherKey("");
  };

  useEffect(() => {
    if (!token) return;
    api<Settings>(token, "/api/local-info/settings").then(apply, (e: Error) => setMsg({ ok: false, text: e.message }));
  }, [token]);

  async function act(f: () => Promise<string>) {
    setBusy(true);
    setMsg(null);
    try {
      setMsg({ ok: true, text: await f() });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const [search, setSearch] = useState(""), [towns, setTowns] = useState<Town[] | null>(null);
  const findTown = () => act(async () => { const list = await api<Town[]>(token!, "/api/local-info/towns?q=" + encodeURIComponent(search.trim())); setTowns(list); return list.length ? "Pick the town. Then move the numbers to the hotel itself if it is far from the airport." : "No town with an airport has that name. Try a larger one nearby."; });
  // Browsers give the place only on a secure page, and ask the person first. It stays in this form until they save.
  const useHere = () => act(() => new Promise<string>((done, fail) => navigator.geolocation.getCurrentPosition(({ coords: c }) => { setLat(c.latitude.toFixed(4)); setLon(c.longitude.toFixed(4)); done(`Filled in where this computer is, to about ${Math.round(c.accuracy).toLocaleString()} m. Save it if you are at the hotel.`); },
    (e) => fail(new Error(e.code === 1 ? "The browser didn’t allow it. Search for the town instead." : "This computer doesn’t know where it is. Search for the town instead.")), { timeout: 15_000, maximumAge: 60_000 })));

  const findAirports = () =>
    act(async () => {
      const list = await api<Airport[]>(token!, `/api/local-info/airports?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`);
      setNearby(list);
      return list.length ? "Pick the airport guests use." : "No airport list on this server.";
    });

  const save = (clear?: "weatherKey" | "flightsKey") =>
    act(async () => {
      const la = num(lat), lo = num(lon);
      if ((la !== null && !Number.isFinite(la)) || (lo !== null && !Number.isFinite(lo))) throw new Error("Latitude and longitude must be numbers, e.g. -33.8688");
      const body = {
        latitude: la,
        longitude: lo,
        units,
        airportIata: iata.trim() || null,
        flightsVia: via,
        clocks,
        news: feeds,
        ...(flightsKey.trim() && { flightsKey: flightsKey.trim() }),
        ...(weatherKey.trim() && { weatherKey: weatherKey.trim() }),
        ...(clear && { [clear]: null }),
      };
      apply(await api<Settings>(token!, "/api/local-info/settings", { method: "PUT", body }));
      return clear ? "Key removed." : "Saved.";
    });

  const check = () =>
    act(async () => {
      const r = await api<{ weather: string; flights: string; news: string }>(token!, "/api/local-info/refresh", { method: "POST", body: {} });
      return `Weather: ${r.weather}. Flights: ${r.flights}. News: ${r.news}.`;
    });

  if (!saved) return <p style={{ color: "var(--muted)" }}>{msg?.text ?? "Loading…"}</p>;
  const dirty =
    lat !== (saved.latitude?.toString() ?? "") || lon !== (saved.longitude?.toString() ?? "") || units !== saved.units ||
    iata.trim().toUpperCase() !== (saved.airportIata ?? "") || via !== saved.flightsVia || clocks.join() !== (saved.clocks ?? []).join() || feeds.join() !== (saved.news ?? []).join() || Boolean(flightsKey.trim() || weatherKey.trim());

  return (
    <div style={{ maxWidth: 1200, display: "grid", gap: 20 }}>
      <HotelTime />
      <div>
        <p style={{ color: "var(--muted)", margin: 0 }}>
          The TV shows local weather and the nearest airport's flights from the hotel's location. Add the
          Weather &amp; flights tile to a class under TV and IPTV, Screen design.
        </p>
      </div>

      {msg && <p className={`notice ${msg.ok ? "notice-ok" : "notice-error"}`} role="status" style={{ margin: 0 }}>{msg.text}</p>}

      <section className="panel" style={{ display: "grid", gap: 12, padding: "18px 20px" }}>
        <h2 className="panel-title">Hotel location</h2>
        <p style={{ color: "var(--muted)", margin: 0, fontSize: 13 }}>Decimal degrees, e.g. -33.8688 and 151.2093. In most map apps, right-click the hotel to copy them. The TV weather, the sky of the 3D hotel and head office’s map use it.</p>
        <form style={{ display: "flex", gap: 12, alignItems: "end", flexWrap: "wrap" }} onSubmit={(e) => { e.preventDefault(); void findTown(); }}>
          <label className="field"><span>Find a town</span><input className="input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Sydney" /></label>
          <button className="btn btn-sm" disabled={busy || search.trim().length < 2}>Find</button>
          {canLocate && <button type="button" className="btn btn-sm" disabled={busy} onClick={useHere}>Use this computer’s location</button>}
        </form>
        {!!towns?.length && <div role="group" aria-label="Towns found" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{towns.map((t) => <button key={t.name + t.country} type="button" className="btn btn-sm" onClick={() => { setLat(String(t.lat)); setLon(String(t.lon)); setTowns(null); }}>{t.name}, {country(t.country)}</button>)}</div>}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(200px, 100%), 1fr))", gap: 12 }}>
          <label className="field"><span>Latitude</span><input className="input" inputMode="decimal" value={lat} onChange={(e) => setLat(e.target.value)} /></label>
          <label className="field"><span>Longitude</span><input className="input" inputMode="decimal" value={lon} onChange={(e) => setLon(e.target.value)} /></label>
          <label className="field">
            <span>Temperature</span>
            <select className="input" value={units} onChange={(e) => setUnits(e.target.value as Units)}>
              <option value="celsius">Celsius (°C)</option>
              <option value="fahrenheit">Fahrenheit (°F)</option>
            </select>
          </label>
        </div>
      </section>

      <section className="panel" style={{ display: "grid", gap: 12, padding: "18px 20px" }}>
        <h2 className="panel-title">Airport</h2>
        <div style={{ display: "flex", gap: 12, alignItems: "end", flexWrap: "wrap" }}>
          <label className="field">
            <span>IATA code</span>
            <input className="input" value={iata} maxLength={3} onChange={(e) => setIata(e.target.value.toUpperCase())} />
          </label>
          <button type="button" className="btn btn-sm" disabled={busy || num(lat) === null || num(lon) === null} onClick={findAirports}>Find nearest airports</button>
        </div>
        {saved.airport && <p style={{ margin: 0 }}>Saved: {saved.airport.name}, {saved.airport.city} ({saved.airport.iata})</p>}
        {nearby && nearby.length > 0 && (
          <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 6 }}>
            <legend style={{ fontSize: 13, color: "var(--muted)" }}>Nearest airports</legend>
            {nearby.map((a) => (
              <label key={a.iata} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input type="radio" name="airport" checked={iata === a.iata} onChange={() => setIata(a.iata)} />
                {a.name}, {a.city} ({a.iata}), {a.distanceKm} km
              </label>
            ))}
          </fieldset>
        )}
      </section>

      <section className="panel" style={{ display: "grid", gap: 12, padding: "18px 20px" }}>
        <h2 className="panel-title">World clock</h2>
        <p style={{ color: "var(--muted)", margin: 0, fontSize: 13 }}>The time in up to six cities, on the same TV screen as the weather.</p>
        {clocks.length > 0 && <div className="cx-buttons">{clocks.map((z) => <button key={z} type="button" className="btn btn-sm" aria-label={`Remove ${city(z)}`} onClick={() => setClocks(clocks.filter((c) => c !== z))}>{city(z)} ×</button>)}</div>}
        <label className="field"><span>Add a city</span><select className="input" value="" disabled={clocks.length >= 6} onChange={(e) => setClocks([...clocks, e.target.value])}>
          <option value="">Choose a city</option>{ZONES.filter((z) => !clocks.includes(z)).map((z) => <option key={z} value={z}>{city(z)} ({z.split("/")[0]})</option>)}</select></label>
      </section>

      <section className="panel" style={{ display: "grid", gap: 12, padding: "18px 20px" }}>
        <h2 className="panel-title">News</h2>
        <p style={{ color: "var(--muted)", margin: 0, fontSize: 13 }}>Headlines from up to three public news feeds (RSS or Atom), on the same TV screen. Check that the publisher allows showing them in a hotel.</p>
        {news.map((n, i) => <label key={i} className="field"><span>Feed {i + 1}</span><input className="input" type="url" placeholder="https://news.example.com/local.xml" value={n} onChange={(e) => setNews(news.map((x, k) => (k === i ? e.target.value : x)))} /></label>)}
      </section>

      <section className="panel" style={{ display: "grid", gap: 12, padding: "18px 20px" }}>
        <h2 className="panel-title">Flight data (AeroDataBox)</h2>
        <p style={{ color: "var(--muted)", margin: 0, fontSize: 13 }}>
          Needs an AeroDataBox key bought through RapidAPI or API.market (the Pro plan covers a refresh every 20 minutes).
          Without a key the TV shows weather and the airport name only.
        </p>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: 12 }}>
          <label className="field">
            <span>Bought through</span>
            <select className="input" value={via} onChange={(e) => setVia(e.target.value as Via)}>
              <option value="rapidapi">RapidAPI</option>
              <option value="apimarket">API.market</option>
            </select>
          </label>
          <label className="field">
            <span>Key</span>
            <input className="input" type="password" autoComplete="off" value={flightsKey} placeholder={saved.flightsKeySet ? "Key saved — leave blank to keep" : "Paste the key"} onChange={(e) => setFlightsKey(e.target.value)} />
          </label>
        </div>
        {saved.flightsKeySet && <button type="button" className="btn btn-sm" style={{ justifySelf: "start" }} disabled={busy || dirty} title={dirty ? "Save or undo your changes first" : undefined} onClick={() => confirm("Remove the flight data key? The TV stops showing flights.") && save("flightsKey")}>Remove key</button>}
      </section>

      <section className="panel" style={{ display: "grid", gap: 12, padding: "18px 20px" }}>
        <h2 className="panel-title">Weather data (Open-Meteo)</h2>
        <p style={{ color: "var(--muted)", margin: 0, fontSize: 13 }}>
          Works without a key for trying it out. Open-Meteo's free service is for non-commercial use, so a hotel needs
          a commercial Open-Meteo key here.
        </p>
        <label className="field">
          <span>Key (optional)</span>
          <input className="input" type="password" autoComplete="off" value={weatherKey} placeholder={saved.weatherKeySet ? "Key saved — leave blank to keep" : "No key: free service"} onChange={(e) => setWeatherKey(e.target.value)} />
        </label>
        {saved.weatherKeySet && <button type="button" className="btn btn-sm" style={{ justifySelf: "start" }} disabled={busy || dirty} title={dirty ? "Save or undo your changes first" : undefined} onClick={() => confirm("Remove the weather key? Weather falls back to the free, non-commercial service.") && save("weatherKey")}>Remove key</button>}
      </section>

      <div style={{ display: "flex", gap: 10 }}>
        <button type="button" className="btn btn-primary" disabled={busy || !dirty} onClick={() => save()}>Save</button>
        <button type="button" className="btn" disabled={busy || dirty} onClick={check} title={dirty ? "Save first" : undefined}>Check now</button>
      </div>
    </div>
  );
}
