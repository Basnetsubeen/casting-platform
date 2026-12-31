"use client";

import { useState } from "react";
import { usePoll } from "./console/bits";
import { Panel } from "./gateway/kit";
import LineChart, { roundUp, type Series } from "./LineChart";

type Values = (number | null)[];
export type Trends = { range: string; step: number; times: number[]; series: Record<string, Values>; top?: Record<string, { value: number; at: number } | null>; hotels?: Values };
/** One thing to chart. A pair of names [part, whole] shows a share in per cent. */
export type View = { id: string; label: string; unit?: string; lines: [name: string, key: string | [part: string, whole: string]][] };
const RANGE: Record<string, string> = { "24h": "24 hours", "7d": "7 days", "30d": "30 days", "60d": "60 days", "90d": "90 days", "1y": "1 year" };

export const HOTEL = "/api/ops/trends", FLEET = "/api/fleet/trends";
const share = (part: Values = [], whole: Values = []) => part.map((v, i) => (v === null || !whole[i] ? null : Math.min(100, (v / whole[i]!) * 100)));
const read = (t: Trends, key: View["lines"][number][1]): Values => (typeof key === "string" ? t.series[key] ?? t.times.map(() => null) : share(t.series[key[0]], t.series[key[1]]));
export const known = (v?: Values) => !!v?.some((x) => x !== null);

/** The last day, for the small charts in tiles. */
export const useDay = (on = true, path = HOTEL) => usePoll<Trends>(on ? path + "?range=24h" : null, 300_000);

/** A large chart with a choice of what to show and for how long. */
export function TrendPanel({ title, views, path = HOTEL, ranges = ["24h", "7d", "30d", "90d", "1y"], query = "", note }: { title: string; views: View[]; path?: string; ranges?: string[]; query?: string; note?: React.ReactNode }) {
  const [range, setRange] = useState(ranges[0]), [pick, setPick] = useState(views[0].id);
  const data = usePoll<Trends>(`${path}?range=${range}${query}`, 300_000), view = views.find((v) => v.id === pick) ?? views[0];
  const now = data?.range === range ? data : undefined, series: Series[] = now ? view.lines.map(([name, key]) => ({ name, values: read(now, key) })) : [];
  const single = view.lines.length === 1 && typeof view.lines[0][1] === "string" ? now?.top?.[view.lines[0][1]] : null;
  return <Panel title={title} note={note} action={<div className="segmented" role="group" aria-label="Period">{ranges.map((r) => <button key={r} type="button" className="btn btn-sm" aria-pressed={range === r} onClick={() => setRange(r)}>{RANGE[r]}</button>)}</div>}>
    {views.length > 1 && <div className="ch-tabs" role="group" aria-label="Show">{views.map((v) => <button key={v.id} type="button" aria-pressed={v.id === view.id} onClick={() => setPick(v.id)}>{v.label}</button>)}</div>}
    <div className="cx-pad ch-large">{data === null ? <p role="alert" className="cx-hint">The history can’t be read right now.</p> : !now ? <div className="ch-wait" aria-busy /> : series.some((s) => known(s.values))
      ? <LineChart title={view.label} quiet times={now.times} series={series} unit={view.unit ?? ""} max={view.unit === "%" ? 100 : undefined} height={230} />
      : <div className="ch-wait"><p className="cx-hint">Nothing recorded for this period yet. A reading is taken every {path === HOTEL ? "five minutes" : "hour"}.</p></div>}
      {single && <p className="cx-hint">Highest: {single.value.toLocaleString()} {view.unit ?? ""} on {new Date(single.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}.</p>}</div>
  </Panel>;
}

/** A small line without a scale, only for the shape. The number beside it carries the value. */
export function Spark({ values, max }: { values?: Values; max?: number }) {
  if (!known(values)) return null;
  const v = values!, top = max ?? Math.max(1, ...v.map((x) => x ?? 0)), n = v.length - 1 || 1;
  const d = v.map((p, i) => (p === null ? "" : (i && v[i - 1] !== null ? "L" : "M") + ((i / n) * 100).toFixed(1) + " " + (27 - (p / top) * 24).toFixed(1) + (i < n && v[i + 1] !== null || (i && v[i - 1] !== null) ? "" : "h.5"))).join("");
  return <svg className="ch-spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden><path d={d} fill="none" stroke="#2451bd" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" /></svg>;
}

/** Longest first. `note` says more about a row, such as hours beside a count. */
export function Ranked({ rows, unit, empty, limit = 8 }: { rows: { name: string; value: number; note?: string }[]; unit: [one: string, many: string]; empty: string; limit?: number }) {
  const sorted = [...rows].filter((r) => r.value > 0).sort((a, b) => b.value - a.value), rest = sorted.slice(limit), shown = rest.length ? [...sorted.slice(0, limit), { name: `${rest.length} others`, value: rest.reduce((n, r) => n + r.value, 0) }] as typeof rows : sorted;
  if (!shown.length) return <div className="empty">{empty}</div>;
  const top = Math.max(...shown.map((r) => r.value)), all = shown.reduce((n, r) => n + r.value, 0);
  return <ol className="ch-ranked">{shown.map((r) => <li key={r.name}><span>{r.name}</span><i aria-hidden><b style={{ width: (r.value / top) * 100 + "%" }} /></i>
    <strong>{r.value.toLocaleString()} {r.value === 1 ? unit[0] : unit[1]}</strong><small>{r.note ?? Math.round((r.value / all) * 100) + "%"}</small></li>)}</ol>;
}

/** One bar for each line, in the order given. Null is a time nobody could read. */
export function Bars({ title, unit = "", rows }: { title: string; unit?: string; rows: { label: string; value: number | null; bad?: boolean }[] }) {
  const top = Math.max(...rows.map((r) => r.value ?? 0)) || 1;
  return <figure className="lc"><figcaption><strong>{title}</strong></figcaption><ol className="ch-ranked ch-bars">{rows.map((r, i) => <li key={i}><span>{r.label}</span><i aria-hidden>{!!r.value && <b style={{ width: (r.value / top) * 100 + "%" }} data-bad={r.bad || undefined} />}</i>
    <strong>{r.value === null ? "No reading" : (Math.round(r.value * 10) / 10).toLocaleString() + unit}{r.bad && ", missed"}</strong></li>)}</ol></figure>;
}

/** "2026-12" and "2026-12-24" as people write them. */
const dated = (s: string) => (/^\d{4}-\d\d(-\d\d)?$/.test(s) ? new Date(s.padEnd(10, "-15") + "T12:00").toLocaleDateString([], s.length > 7 ? { day: "numeric", month: "short" } : { month: "short", year: "numeric" }) : s);
/** One column for each day or month. */
export function Columns({ title, rows: given, unit = "" }: { title: string; rows: { name: string; value: number }[]; unit?: string }) {
  if (!given.length) return null;
  const rows = given.map((r) => ({ ...r, name: dated(r.name) }));
  const top = roundUp(Math.max(...rows.map((r) => r.value))), say = (v: number) => (Math.round(v * 10) / 10).toLocaleString() + (unit ? " " + unit : ""), best = rows.reduce((a, b) => (b.value > a.value ? b : a));
  const ends = rows.length > 2 ? [rows[0], rows[Math.floor((rows.length - 1) / 2)], rows[rows.length - 1]] : rows;
  return <figure className="lc"><figcaption><strong>{title}</strong><span>{best.value ? `Highest: ${say(best.value)}, ${best.name}` : "None"}</span></figcaption>
    <div className="lc-plot"><div className="lc-scale" aria-hidden>{[1, 0.5, 0].map((f) => <span key={f}>{f === 1 ? say(top) : (top * f).toLocaleString()}</span>)}</div>
      <div className="ch-cols" role="img" aria-label={`${title}. ${rows.map((r) => `${r.name}: ${say(r.value)}`).join(", ")}`}>{rows.map((r) => <span key={r.name} title={`${r.name}: ${say(r.value)}`}><i style={{ height: (r.value / top) * 100 + "%" }} /></span>)}</div>
      <div className="lc-axis" style={rows.length === 1 ? { justifyContent: "center" } : undefined}>{ends.map((r) => <span key={r.name}>{r.name}</span>)}</div></div></figure>;
}

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const SHADES = ["#e6eeff", "#b9ccf5", "#7f9fe6", "#4a72d2", "#2451bd"];
/** When it is usually busy: one square for each hour of the week, darker for more. */
export function WeekMap({ metric, title, unit }: { metric: string; title: string; unit: string }) {
  const data = usePoll<{ hours: Values }>("/api/ops/trends/week?metric=" + metric, 3_600_000), [at, setAt] = useState<number | null>(null);
  const hours = data?.hours ?? [], top = Math.max(0, ...hours.map((v) => v ?? 0)), full = hours.filter((v) => v !== null).length;
  const best = hours.indexOf(hours.reduce<number | null>((b, v) => (v !== null && (b === null || v > b) ? v : b), null)), i = at ?? best;
  const say = (k: number) => `${DAYS[Math.floor(k / 24)]} ${String(k % 24).padStart(2, "0")}:00, ${hours[k] === null ? "no reading" : (Math.round(hours[k]! * 10) / 10).toLocaleString() + " " + unit}`;
  return <Panel title={title} note="Average of the last four weeks, in hotel time.">{data === null ? <div className="empty" role="alert">Can’t be read right now.</div> : !data ? <div className="empty">Loading…</div> : full < 24 || !top ? <div className="empty">This fills in after a day of readings.</div>
    : <div className="cx-pad"><div className="ch-week" role="img" aria-label={title + ". Busiest: " + say(best)} onPointerLeave={() => setAt(null)}>
      {DAYS.map((d, r) => <div key={d}><span>{d.slice(0, 3)}</span>{hours.slice(r * 24, r * 24 + 24).map((v, h) => <i key={h} data-none={v === null || undefined} style={v === null ? undefined : { background: SHADES[Math.min(4, Math.floor((v / top) * 5))] }} onPointerEnter={() => setAt(r * 24 + h)} />)}</div>)}
      <div className="ch-hours"><span />{[0, 6, 12, 18].map((h) => <b key={h}>{String(h).padStart(2, "0")}:00</b>)}</div></div>
      <p className="ch-say">{at === null ? "Busiest: " : ""}{i >= 0 ? say(i) : ""}</p></div>}</Panel>;
}
