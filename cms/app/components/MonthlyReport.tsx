"use client";

import { Printer } from "lucide-react";
import { useState } from "react";
import { propertyName } from "../lib/cms-config";
import { usePoll } from "./console/bits";
import { known } from "./charts";
import { Panel, Table } from "./gateway/kit";
import LineChart from "./LineChart";

type Figures = Record<string, number | null>;
type Part = { measured: number; figures: Figures };
type Report = {
  month: string; zone: string; from: number; to: number; complete: boolean; hotels: number; name?: string; now: Part; before: Part;
  peaks: Record<"casting" | "guests", { value: number; at: number } | null>; days: { date: string; figures: Figures | null }[];
  worst?: { id: string; name: string; measured: number; score: number | null; tvs: number | null; casts: number | null; casting: number | null; guests: number | null }[];
};
/** The last months, newest first, named in the reader's language. */
const months = (n: number) => Array.from({ length: n }, (_, i) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i); return [`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`, d.toLocaleDateString([], { month: "long", year: "numeric" })] as const; });
const say = (v: number | null | undefined, unit: string) => {
  if (v == null) return "No reading";
  if (unit === "%") return v.toFixed(v < 100 ? 1 : 0) + "%";
  const [n, u] = unit === "GB" && v >= 1000 ? [v / 1000, "TB"] : [v, unit];
  return (n >= 100 ? Math.round(n) : Math.round(n * 10) / 10).toLocaleString() + (u ? " " + u : "");
};
/** Added up over the month, so a short or unfinished month is compared by the day. */
const TOTAL = new Set(["downGb", "upGb", "threats", "blocked", "mendedCasting", "mendedTv", "mendedNetwork", "roomsReset"]), DAY = 86_400_000;
const SECTIONS: [title: string, rows: [key: string, label: string, unit: string][]][] = [
  ["Health", [["score", "Average health score", ""], ["delay", "Response time", "ms"]]],
  ["Done without anyone", [["mendedCasting", "Chromecasts repaired", ""], ["mendedTv", "Channels hidden while dark, and put back", ""], ["mendedNetwork", "Network faults put right", ""], ["roomsReset", "Rooms looked after when a guest left", ""]]],
  ["Casting", [["casts", "Chromecasts online", "%"], ["casting", "TVs casting at once, on average", ""], ["phones", "Paired phones, on average", ""]]],
  ["TV", [["tvs", "TVs online", "%"], ["channels", "Channels with a signal", "%"]]],
  ["Guest Wi-Fi", [["guests", "Signed-in devices, on average", ""], ["downGb", "Downloaded", "GB"], ["upGb", "Uploaded", "GB"]]],
  ["Security", [["rating", "Security rating out of 100, on average", ""], ["threats", "Threats found", ""], ["blocked", "Threats blocked", ""]]],
  ["Rooms", [["occupied", "Occupied rooms, on average", ""], ["tablets", "Room iPads online", "%"], ["requests", "Open requests, on average", ""]]],
];

/** One calendar month to print or save as a PDF. `query` narrows the hub's report to part of the fleet. */
export default function MonthlyReport({ path = "/api/ops/month", query = "", name, showHotel, keep = 13 }: { path?: string; query?: string; name?: string; showHotel?: (id: string) => void; keep?: number }) {
  const list = months(keep), [month, setMonth] = useState<string>(list[new Date().getDate() < 5 ? 1 : 0][0]);
  const r = usePoll<Report>(`${path}?month=${month}${query}`, 600_000), ready = r?.month === month ? r : undefined, title = list.find(([id]) => id === month)?.[1];
  const change = (key: string, unit: string) => {
    const { now, before, from, to } = ready!, was = new Date(from); was.setMonth(was.getMonth() - 1);
    const per = (p: Part, length: number) => { const v = p.figures[key]; return v == null ? null : TOTAL.has(key) ? v / ((length / DAY) * (p.measured / 100)) : v; };
    const a = per(now, Math.min(to, Date.now()) - from), b = per(before, from - +was);
    // A month that was hardly measured would show a change that never happened.
    if (a === null || b === null || before.measured < 50 || now.measured < 50 || (unit !== "%" && !b)) return "—";
    const d = unit === "%" ? a - b : ((a - b) / b) * 100;
    return Math.abs(d) < 0.05 ? "No change" : (d > 0 ? "Up " : "Down ") + Math.abs(d).toFixed(1) + (unit === "%" ? " points" : "%");
  };
  // Today isn't over, and its average so far would look like a sudden change.
  const today = ready && new Date().toLocaleDateString("en-CA", { timeZone: ready.zone });
  const times = ready?.days.map((d) => new Date(d.date + "T12:00").getTime()) ?? [], line = (key: string) => ready!.days.map((d) => (d.date === today ? null : d.figures?.[key] ?? null));
  const chart = (label: string, unit: string, series: [string, string][], max?: number) => series.some(([, k]) => known(line(k))) && <LineChart title={label} times={times} unit={unit} max={unit === "%" ? 100 : max} series={series.map(([n, k]) => ({ name: n, values: line(k) }))} height={130} />;
  return <div className="mr">
    <div className="mr-tools"><label className="field"><span>Month</span><select className="input" value={month} onChange={(e) => setMonth(e.target.value)}>{list.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      <button type="button" className="btn btn-primary" disabled={!ready} onClick={() => window.print()}><Printer size={16} aria-hidden /> Print or save as PDF</button></div>
    {r === null ? <p className="notice notice-error" role="alert">This report can’t be read right now.</p> : !ready ? <div className="panel"><div className="empty">Loading…</div></div> : <>
      <header className="mr-head"><h2>{ready.name ?? name ?? propertyName}</h2><p>{title}{!ready.complete && ", so far"}{ready.hotels > 1 && `, ${ready.hotels.toLocaleString()} hotels`}</p></header>
      {ready.now.measured < 95 && <p className="notice" role="status">{ready.now.measured ? `Readings cover ${ready.now.measured}% of this period. The rest of the time is unknown, and isn’t counted as good or bad.` : "Nothing was recorded in this month."}</p>}
      {!!ready.now.measured && <>
        <section className="panel"><div className="table-wrap"><table className="dtable mr-table"><thead><tr><th>Figure</th><th className="cx-num">This month</th><th className="cx-num">Month before</th><th className="cx-num">Change</th></tr></thead>
          {SECTIONS.map(([heading, rows]) => {
            const shown = rows.filter(([k]) => ready.now.figures[k] != null || ready.before.figures[k] != null), peak = heading === "Casting" ? ready.peaks.casting : heading === "Guest Wi-Fi" ? ready.peaks.guests : null;
            return !!shown.length && <tbody key={heading}><tr><th colSpan={4} scope="rowgroup">{heading}</th></tr>
              {shown.map(([k, label, unit]) => <tr key={k}><td>{label}</td><td className="cx-num"><strong>{say(ready.now.figures[k], unit)}</strong></td><td className="cx-num">{ready.before.measured ? say(ready.before.figures[k], unit) : "—"}</td><td className="cx-num">{change(k, unit)}</td></tr>)}
              {peak && <tr><td>Busiest moment</td><td className="cx-num"><strong>{peak.value.toLocaleString()}</strong></td><td colSpan={2} className="cx-num">{new Date(peak.at).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: ready.zone })}</td></tr>}</tbody>;
          })}</table></div></section>
        <div className="mr-day"><Panel title="Day by day"><div className="cx-pad mr-charts">
          {chart("Health score", "", [["Average", "score"]], 100)}{chart("Response time", "ms", [["Average", "delay"]])}
          {chart("Devices online", "%", [["TVs", "tvs"], ["Chromecasts", "casts"]])}{chart("TVs casting", "", [["Average", "casting"]])}
          {chart("Guest devices signed in", "", [["Average", "guests"]])}{chart("Data used", "GB", [["Downloaded", "downGb"], ["Uploaded", "upGb"]])}
          {chart("Paired phones", "", [["Average", "phones"]])}{chart("Channels with a signal", "%", [["Channels", "channels"]])}
          {chart("Security rating", "", [["Average", "rating"]], 100)}{chart("Threats", "", [["Found", "threats"], ["Blocked", "blocked"]])}
          {chart("Occupied rooms", "", [["Average", "occupied"]])}{chart("Open guest requests", "", [["Average", "requests"]])}</div></Panel></div>
        {!!ready.worst?.length && <Panel title="Hotels to look at first" note={"Lowest health first. Hotels that sent nothing are at the top." + (ready.hotels > ready.worst.length ? ` Showing ${ready.worst.length} of ${ready.hotels.toLocaleString()}.` : "")}>
          <Table head={["Hotel", "Measured", "Health", "TVs online", "Chromecasts online", "TVs casting", "Guest devices"]} empty="">{ready.worst.map((h) => <tr key={h.id} style={{ cursor: "default" }}>
            <td>{showHotel ? <button type="button" className="cx-open" onClick={() => showHotel(h.id)}>{h.name}</button> : h.name}</td><td>{h.measured}%</td><td>{say(h.score, "")}</td><td>{say(h.tvs, "%")}</td><td>{say(h.casts, "%")}</td><td>{say(h.casting, "")}</td><td>{say(h.guests, "")}</td></tr>)}</Table></Panel>}
        <p className="cx-hint mr-foot">Figures come from a reading every {path.includes("fleet") ? "hour" : "five minutes"}. Amounts are compared by the day. Data used is worked out from the speed of the internet lines, so it is close to the provider’s own count but not the same. No guest names, rooms or devices are in this report.</p>
      </>}</>}
  </div>;
}
