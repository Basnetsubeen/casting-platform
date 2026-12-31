import { useEffect, useState } from "react";
import { ArrowRight, RefreshCw } from "lucide-react";
import { api } from "../lib/api";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { City } from "./City";
import quality from "../components/quality.module.css";
import css from "./casting.module.css";

type Stays = { occupied: number; cast: number };
type Row = {
  id: string; name: string; brand: string | null; region: string; simulated?: boolean;
  flag: "falling" | "unused" | "missing" | null;
  week: number | null; prior: number | null; apps: [string, number][] | null; stays: Stays | null;
};
type Summary = {
  hotels: number; reporting: number; missing: number; falling: number; unused: number; simulated: number; withApps: number;
  days: { date: string; starts: number }[]; week: number; prior: number; apps: [string, number][];
  stays: Stays & { hotels: number }; total: number; rows: Row[];
};
const num = (n: number) => n.toLocaleString();
const share = (s: Stays) => Math.round((100 * s.cast) / s.occupied) + "%";
const label = (date: string) =>
  new Date(date + "T00:00:00Z").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
/** A percentage from almost nothing reads as a trend, so small weeks show plain counts. */
function change(week: number, prior: number) {
  if (prior < 20) return num(prior) + " the week before";
  const p = Math.round((100 * (week - prior)) / prior);
  return (p > 0 ? "Up " + p + "%" : p < 0 ? "Down " + -p + "%" : "No change") + " on the week before";
}
const flags = { falling: "Casting fell", unused: "Casting stopped", missing: "No current report" };

export function FleetCasting({ showHotel }: { showHotel: (id: string) => void }) {
  const { token } = useCmsAuth();
  const [q, search] = useState(""), [filter, select] = useState("all"), [page, go] = useState(1), [revision, reload] = useState(0);
  const [result, set] = useState<{ url: string; data: Summary }>(), [error, fail] = useState("");
  const url = "/api/fleet/casting?" + new URLSearchParams({ q, filter, page: String(page) });
  useEffect(() => {
    if (!token) return;
    let live = true, timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const data = await api<Summary>(token!, url);
        if (!live) return;
        if (!data.rows.length && page > 1) return go(1);
        set({ url, data });
        fail("");
      } catch (e) {
        if (live) { set(undefined); fail(e instanceof Error ? e.message : "Unable to load casting reports."); }
      } finally {
        if (live) timer = setTimeout(load, 60000);
      }
    }
    timer = setTimeout(load, 200);
    return () => { live = false; clearTimeout(timer); };
  }, [token, url, page, revision]);
  const data = result?.url === url ? result.data : undefined;
  const [date, setDate] = useState("");
  const day = data?.days.find(d => d.date === date);
  const max = Math.max(1, ...(data?.days.map((d) => d.starts) ?? []));
  const filters = [
    ["all", "All hotels", data?.hotels], ["falling", "Casting fell", data?.falling],
    ["unused", "Casting stopped", data?.unused], ["missing", "No report", data?.missing],
  ] as const;
  return (
    <section className={quality.scope}>
      <header className="fl-flex">
        <div><h1>Casting</h1><p>The last seven complete UTC days against the seven before</p></div>
        <div className={quality.tools}>
          <input type="search" value={q} maxLength={100} placeholder="Hotel, brand or region" aria-label="Find hotels"
            onChange={(e) => { search(e.target.value); go(1); }} />
          <button className="fl-btn" aria-label="Refresh casting" onClick={() => reload(revision + 1)}><RefreshCw size={16} /></button>
        </div>
      </header>
      {!data ? (error ? <p role="alert">{error}</p> : <p>Loading casting reports…</p>) : <>
        <div className="wf-report"><strong>{num(data.reporting)} of {num(data.hotels)} hotels reporting</strong>
          <button type="button" className="fl-btn" aria-pressed={filter === "missing"} onClick={() => { select(filter === "missing" ? "all" : "missing"); go(1); }}>
            {filter === "missing" ? "Show all hotels" : "Missing reports · " + num(data.missing)}
          </button>
        </div>
        <div className={css.panels}>
          <div className={css.panel}>
            <h2>Casts this week</h2>
            <strong className={css.big}>{data.reporting ? num(data.week) : "—"}</strong>
            {data.reporting > 0 && <p>{change(data.week, data.prior)}</p>}
            {data.reporting > 0 ? <><ul className={css.plot} aria-label="Casts each day">
              {data.days.map((d, i) => (
                <li key={d.date} data-prior={i < 7} data-zero={d.starts === 0}>
                  <button type="button" aria-label={label(d.date) + ", " + num(d.starts) + " casts"}
                    aria-pressed={date === d.date} onClick={() => setDate(date === d.date ? "" : d.date)} />
                  <i style={{ height: (100 * d.starts) / max + "%" }} />
                  <span aria-hidden="true">{label(d.date)}<b>{num(d.starts)}</b></span>
                </li>
              ))}
            </ul>
            <div className="wf-day" role="status">{day ? label(day.date) + " · " + num(day.starts) + " casts" : "Select a day for its count"}</div>
            <div className={css.weeks}><span data-prior="true">Week before, {num(data.prior)}</span><span>This week, {num(data.week)}</span></div></> : <p>Waiting for the first hotel report. No trend is available yet.</p>}
          </div>
          <div className={css.panel}>
            <h2>Guests who cast</h2>
            {data.stays.hotels && data.stays.occupied > 0 ? <>
              <strong className={css.big}>{share(data.stays)}</strong>
              <meter value={data.stays.cast} max={data.stays.occupied} aria-label="Stays that have cast" />
              <p>{num(data.stays.cast)} of {num(data.stays.occupied)} rooms occupied now have cast during this stay
                {data.stays.hotels < data.reporting && ", Known for " + data.stays.hotels + " of " + data.reporting + " reporting hotels"}</p>
            </> : <p>No checked-in guests reported. This needs guest names or reservations from the hotel’s booking system.</p>}
          </div>
          <div className={css.panel}>
            <h2>Most used apps</h2>
            {data.apps.length ? <ol className={css.apps}>
              {data.apps.map(([app, n]) => <li key={app}><span>{app}</span><meter value={n} max={data.apps[0][1]} aria-hidden="true" /><b>{num(n)}</b></li>)}
            </ol> : <p>{data.withApps ? "No app starts reported this week." : "No hotel here has a receiver that reports which app started."}</p>}
            {data.apps.length > 0 && <small>App starts this week from {data.withApps} {data.withApps === 1 ? "hotel" : "hotels"}</small>}
          </div>
        </div>
        <div className={quality.filters}>{filters.map(([key, title, n]) =>
          <button key={key} aria-pressed={filter === key} onClick={() => { select(key); go(1); }}>{title} <b>{n}</b></button>)}</div>
        <City title="Casting at these hotels" note="A taller tower has more of its current guests casting. A low one has no reading." measure="Rooms that cast, %" show={showHotel} hotels={data.rows.map((r) => ({ id: r.id, name: r.name, region: r.region,
          score: r.stays?.occupied ? Math.round((100 * r.stays.cast) / r.stays.occupied) : null, tone: r.flag === "missing" || r.week === null ? "none" as const : r.flag === "unused" ? "bad" as const : r.flag === "falling" ? "warn" as const : "ok" as const,
          text: r.flag ? flags[r.flag] : num(r.week ?? 0) + " casts this week" }))} />
        <div className={quality.table}>
          <h2>{num(data.total)} {data.total === 1 ? "hotel" : "hotels"}{data.simulated > 0 && ", Includes simulated hotels"}</h2>
          {!data.total && <p>No hotels match.</p>}
          {data.rows.map((r) => (
            <article key={r.id}>
              <div><button className="fl-name" onClick={() => showHotel(r.id)}>{r.name} <ArrowRight size={15} /></button>
                <small>{[r.brand, r.region, r.simulated && "Simulated"].filter(Boolean).join(", ")}</small></div>
              <div>{r.week === null ? "Unknown" : <><strong>{num(r.week)} casts</strong><small>{change(r.week, r.prior!)}</small></>}</div>
              <div>{r.week !== null && <>
                {r.stays?.occupied ? share(r.stays) + " of current stays have cast" : "Current stays unknown"}
                <small>{r.apps?.length ? r.apps.map(([app, n]) => app + " " + num(n)).join(", ") : "No app reports"}</small></>}</div>
              <div className={quality.flags}>{r.flag && <strong data-flag={r.flag}>{flags[r.flag]}</strong>}</div>
            </article>
          ))}
        </div>
        {data.total > 25 && <div className="fl-actions"><button className="fl-btn" disabled={page === 1} onClick={() => go(page - 1)}>Previous</button>
          Page {page} of {Math.ceil(data.total / 25)}
          <button className="fl-btn" disabled={page * 25 >= data.total} onClick={() => go(page + 1)}>Next</button></div>}
        <p>A cast is one phone pairing with a room TV. A hotel is flagged when casting drops by more than 30% from a week with at least 20 casts.
          Late reports are left out of every total.</p>
      </>}
    </section>
  );
}
