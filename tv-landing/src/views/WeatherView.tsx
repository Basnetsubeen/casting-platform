import { useEffect, useState } from "react";
import type { Flight, LocalInfo } from "../types/localInfo";
import { fresh, unitMark } from "../types/localInfo";
import { TileFrame, type TileViewProps } from "../components/TileFrame";

const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long" });
// "2026-12-06" is the hotel's local date; read it as a calendar day, not a UTC instant.
const dayName = (date: string, i: number) => {
  if (i === 0) return "Today";
  const [y, m, d] = date.split("-").map(Number);
  return weekday.format(new Date(y, m - 1, d));
};

function FlightRow({ f }: { f: Flight }) {
  const where = [f.terminal && `T${f.terminal}`, f.gate && `Gate ${f.gate}`].filter(Boolean).join(" · ");
  return (
    <li className="tv-flight">
      <span className="tv-flight-time">
        {f.time}
        {f.expected && <small>{f.status === "Departed" ? "Left" : f.status === "Landed" ? "Landed" : "Now"} {f.expected}</small>}
      </span>
      <span className="tv-flight-no">{f.number}</span>
      <span className="tv-flight-place">{f.place}</span>
      <span className={`tv-flight-status${f.status === "Cancelled" || f.status === "Delayed" ? " tv-flight-status--warn" : ""}`}>{f.status}</span>
      <span className="tv-flight-where">{where}</span>
    </li>
  );
}

/** "America/New_York" is "New York". A TV that doesn't know a zone leaves it out. */
function WorldClock({ zones, now }: { zones: string[]; now: number }) {
  const rows = zones.flatMap((timeZone) => {
    try { return [{ city: timeZone.split("/").pop()!.replace(/_/g, " "), time: new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone }).format(now), day: new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone }).format(now) }]; }
    catch { return []; }
  });
  return rows.length ? <section aria-label="World clock"><ul className="tv-wx-days">{rows.map((r) => <li key={r.city}><strong>{r.city}</strong><span>{r.time}</span><span className="tv-sub-meta">{r.day}</span></li>)}</ul></section> : null;
}

/** Two days on, a TV that lost the hotel's server shows no news rather than old news. */
function News({ news, now }: { news: NonNullable<LocalInfo["news"]>; now: number }) {
  const rows = news.filter((n) => !n.at || now - Date.parse(n.at) < 2 * 86_400_000);
  return rows.length ? <section className="tv-news" aria-label="News"><h2>News</h2><ul className="tv-sub-list" tabIndex={0} aria-label="Headlines">
    {rows.map((n) => <li key={n.source + n.title}><strong>{n.title}</strong><span className="tv-sub-meta">{[n.source, n.at && `${weekday.format(new Date(n.at))} ${clock.format(new Date(n.at))}`].filter(Boolean).join(", ")}</span></li>)}</ul></section> : null;
}

export function WeatherView(p: TileViewProps & { info: LocalInfo | null }) {
  const [dir, setDir] = useState<"departures" | "arrivals">("departures");
  // Re-check data age every 30 s even when no new data arrives.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const info = fresh(p.info, now);
  const w = info?.weather;
  const deg = unitMark(info?.units ?? "celsius");
  const flights = info?.flights?.[dir] ?? [];
  return (
    <TileFrame {...p}>
      <section className="tv-wx" aria-label="Weather">
        {w ? (
          <>
            <div className="tv-wx-now">
              <span className="tv-wx-temp">{w.now.temp}{deg}</span>
              <span className="tv-wx-text">{w.now.text}</span>
            </div>
            <ul className="tv-wx-days">
              {w.days.map((d, i) => (
                <li key={d.date}>
                  <strong>{dayName(d.date, i)}</strong>
                  <span>{d.text}</span>
                  <span className="tv-sub-meta">{d.max}° / {d.min}°</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="tv-sub-empty">Weather isn't available right now.</p>
        )}
      </section>

      <WorldClock zones={info?.clocks ?? []} now={now} />
      <News news={info?.news ?? []} now={now} />

      {info?.airport && (
        <section className="tv-fl" aria-label="Flights">
          <div className="tv-fl-head">
            <h2>{info.airport.name} ({info.airport.iata})</h2>
            <div className="tv-fl-tabs">
              {(["departures", "arrivals"] as const).map((d) => (
                <button key={d} type="button" aria-pressed={dir === d} onClick={() => setDir(d)}>
                  {d === "departures" ? "Departures" : "Arrivals"}
                </button>
              ))}
            </div>
          </div>
          {!info.flights ? (
            <p className="tv-sub-empty">Flight times aren't available right now.</p>
          ) : flights.length === 0 ? (
            <p className="tv-sub-empty">No {dir} in the next few hours.</p>
          ) : (
            <>
            <p className="tv-wx-updated">Updated {clock.format(new Date(info.flights.updatedAt))}</p>
            <ul className="tv-sub-list tv-fl-list" tabIndex={0} aria-label={dir === "departures" ? "Departures" : "Arrivals"}>
              {flights.map((f) => <FlightRow key={`${f.number}-${f.time}`} f={f} />)}
            </ul>
            </>
          )}
        </section>
      )}

      {info && info.attribution.length > 0 && <p className="tv-wx-credit">{info.attribution.join(" · ")}</p>}
    </TileFrame>
  );
}
