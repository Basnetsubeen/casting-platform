import { useState } from "react";
import { ArrowRight } from "lucide-react";
import { usePoll } from "../components/console/bits";
import quality from "../components/quality.module.css";
import css from "./casting.module.css";

/** Mirrors GET /api/fleet/uptime in backend/src/fleet/uptime.ts. */
type Flag = "missed" | "missing" | "unchecked" | null;
type Row = {
  id: string; name: string; brand: string | null; region: string; simulated?: boolean; flag: Flag; known: number | null; missed: number | null; unknown: number | null;
  worst: { id: string; name: string; percent: number; target: number; downMinutes: number }[]; equipment: { total: number; offline: number; unknown: number } | null;
};
type Data = { hotels: number; reporting: number; missing: number; missed: number; down: number; met: number; simulated: number; equipment: { total: number; offline: number; unknown: number }; common: { name: string; hotels: number }[]; total: number; rows: Row[] };
const FLAG: Record<Exclude<Flag, null>, string> = { missed: "Missed its target", missing: "No current report", unchecked: "Nothing checked yet" };
const spell = (m: number) => (m < 120 ? Math.max(1, Math.round(m)) + " min" : m < 2880 ? (m / 60).toFixed(1) + " h" : (m / 1440).toFixed(1) + " days");
const many = (n: number, one: string, more: string) => n + " " + (n === 1 ? one : more);

/** Hub → Availability: which hotels kept their promise over the last 30 days, and what let the others down. */
export function FleetUptime({ showHotel }: { showHotel: (id: string) => void }) {
  const [q, search] = useState(""), [filter, select] = useState("all"), [page, go] = useState(1);
  const data = usePoll<Data>("/api/fleet/uptime?" + new URLSearchParams({ q, filter, page: String(page) }), 60_000);
  const filters = [["all", "All hotels", data?.hotels], ["missed", "Missed a target", data?.missed], ["down", "Switch or access point down", data?.down], ["missing", "No report", data?.missing]] as const;
  return <section className={quality.scope}>
    <header className="fl-flex"><div><h1>Availability</h1><p>How much of the last 30 days each hotel’s services, switches and access points worked, against the hotel’s own targets</p></div>
      <div className={quality.tools}><input type="search" value={q} maxLength={100} placeholder="Hotel, brand or region" aria-label="Find hotels" onChange={(e) => { search(e.target.value); go(1); }} /></div></header>
    {!data ? <p role={data === null ? "alert" : undefined}>{data === null ? "Availability can’t be read right now." : "Loading availability…"}</p> : <>
      <div className={css.panels}>
        <div className={css.panel}><h2>Hotels that met every target</h2><strong className={css.big}>{data.met} of {data.reporting}</strong>
          <meter value={data.met} max={data.reporting || 1} aria-label="Hotels that met every target" />
          <p>{data.missing ? `${many(data.missing, "hotel has", "hotels have")} no current report and ${data.missing === 1 ? "is" : "are"} left out.` : "Every hotel is reporting."}</p></div>
        <div className={css.panel}><h2>Switches and access points</h2>{data.equipment.total ? <><strong className={css.big}>{data.equipment.offline ? data.equipment.offline + " down" : "None down"}</strong>
          <meter value={data.equipment.total - data.equipment.offline - data.equipment.unknown} max={data.equipment.total} aria-label="Switches and access points working" />
          <p>{data.equipment.total} watched{data.equipment.unknown > 0 && `, ${data.equipment.unknown} not checked yet`}</p></> : <p>No hotel has added its switches or access points yet. They are added at the hotel, under Network.</p>}</div>
        <div className={css.panel}><h2>What most often missed</h2>{data.common.length ? <ol className={css.apps}>{data.common.map((c) => <li key={c.name}><span>{c.name}</span><meter value={c.hotels} max={data.common[0].hotels} aria-hidden="true" /><b>{many(c.hotels, "hotel", "hotels")}</b></li>)}</ol> : <p>No service missed its target.</p>}</div>
      </div>
      <div className={quality.filters}>{filters.map(([key, title, n]) => <button key={key} aria-pressed={filter === key} onClick={() => { select(key); go(1); }}>{title} <b>{n}</b></button>)}</div>
      <div className={quality.table}><h2>{many(data.total, "hotel", "hotels")}{data.simulated > 0 && ", Includes simulated hotels"}</h2>{!data.total && <p>No hotels match.</p>}
        {data.rows.map((r) => <article key={r.id}>
          <div><button className="fl-name" onClick={() => showHotel(r.id)}>{r.name} <ArrowRight size={15} /></button><small>{[r.brand, r.region, r.simulated && "Simulated"].filter(Boolean).join(", ")}</small></div>
          <div>{r.known === null ? "Unknown" : <><strong>{r.known - r.missed!} of {r.known} met</strong><small>{r.unknown ? r.unknown + " not checked" : "All checked"}</small></>}</div>
          <div>{r.worst.length > 0 && <>{r.worst[0].name}, {r.worst[0].percent}%<small>Down {spell(r.worst[0].downMinutes)}, target {r.worst[0].target}%{r.worst.length > 1 && `. Also ${r.worst.slice(1, 4).map((w) => `${w.name} ${w.percent}%`).join(", ")}`}</small></>}</div>
          <div className={quality.flags}>{r.flag && <strong data-flag={r.flag}>{FLAG[r.flag]}</strong>}{!!r.equipment?.offline && <strong data-flag="missed">{many(r.equipment.offline, "switch or access point", "switches or access points")} down</strong>}</div>
        </article>)}</div>
      {data.total > 25 && <div className="fl-actions"><button className="fl-btn" disabled={page === 1} onClick={() => go(page - 1)}>Previous</button>Page {page} of {Math.ceil(data.total / 25)}<button className="fl-btn" disabled={page * 25 >= data.total} onClick={() => go(page + 1)}>Next</button></div>}
      <p>Slow still counts as working. Time nobody could check counts as neither. Each hotel sets its own targets under System, Reports, Availability.</p>
    </>}
  </section>;
}
