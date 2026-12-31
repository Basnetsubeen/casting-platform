"use client";

import { useState } from "react";
import { figures } from "../lib/report";
import Report from "./Report";

/** Checked for contrast and colour blindness on white. The order never changes, so a line keeps its colour. */
const COLOURS = ["#2451bd", "#b4530a"];
export type Series = { name: string; values: (number | null)[] };
const HOUR = 3_600_000;
/** A time when the chart covers a day or two, a date when it covers more. */
const stamp = (t: number, span: number, full = false) => new Date(t).toLocaleString([], full && span > 36 * HOUR ? { weekday: "short", day: "numeric", month: "short", ...(span < 40 * 24 * HOUR && { hour: "2-digit", minute: "2-digit" }) }
  : span > 36 * HOUR ? { day: "numeric", month: "short" } : { hour: "2-digit", minute: "2-digit" });
/** The next round number, so the scale reads 0, 50, 100 and not 0, 43, 86. */
export function roundUp(v: number) {
  const unit = 10 ** Math.floor(Math.log10(Math.max(v, 1)));
  return (([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((n) => n * unit >= v)) ?? 10) * unit;
}
const num = (v: number) => (Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10).toLocaleString();

/** One or two lines over time on a single scale, with the same readings as a table underneath. Gaps mean there was no reading. */
export default function LineChart({ title, times, series, unit, max, height = 120, quiet }: { title: string; times: number[]; series: Series[]; unit: string; max?: number; height?: number; quiet?: boolean }) {
  const [at, setAt] = useState<number | null>(null);
  if (times.length < 2) return <p className="cx-hint">{title}: the chart starts after two readings.</p>;
  const W = 1000, H = 100, top = max ?? roundUp(Math.max(1, ...series.flatMap((s) => s.values.map((v) => v ?? 0))));
  const span = times[times.length - 1] - times[0] || 1, x = (i: number) => ((times[i] - times[0]) / span) * W, y = (v: number) => H - (Math.min(v, top) / top) * H;
  const path = (values: (number | null)[]) => values.map((v, i) => (v === null ? "" : (i && values[i - 1] !== null ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1) + (i === values.length - 1 || values[i + 1] === null ? i && values[i - 1] !== null ? "" : "h1" : ""))).join("");
  // The wash under a single line, one piece for each unbroken stretch.
  const area = (values: (number | null)[]) => { let out = "", from = -1; values.forEach((v, i) => { if (v !== null && from < 0) from = i; if (from >= 0 && (v === null || i === values.length - 1)) { const to = v === null ? i - 1 : i; out += `M${x(from)} ${H}` + values.slice(from, to + 1).map((p, k) => `L${x(from + k).toFixed(1)} ${y(p!).toFixed(1)}`).join("") + `L${x(to)} ${H}Z`; from = -1; } }); return out; };
  // A forecast runs on past today, and is never the latest reading.
  const today = Date.now(), last = (s: Series) => { for (let k = s.values.length - 1; k >= 0; k--) if (s.values[k] !== null && times[k] <= today) return k; return s.values.length - 1; };
  const show = (v: number | null) => (v === null ? "No reading" : num(v) + (unit ? " " + unit : "")), i = at ?? Math.max(...series.map(last));
  const near = (clientX: number, box: DOMRect) => { const t = times[0] + ((clientX - box.left) / box.width) * span; return times.reduce((best, v, k) => (Math.abs(v - t) < Math.abs(times[best] - t) ? k : best), 0); };
  const keys = (e: React.KeyboardEvent) => { const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (by) { e.preventDefault(); setAt(Math.min(times.length - 1, Math.max(0, i + by))); } };
  const step = Math.max(1, Math.ceil(times.length / 24)), rows = times.map((_, k) => k).filter((k) => k % step === 0 || k === times.length - 1);
  /** Every reading, not only the ones the table shows. */
  const save = () => {
    const lines = [["Time (UTC)", ...series.map((s) => s.name + (unit ? ` (${unit})` : ""))], ...times.map((t, k) => [new Date(t).toISOString(), ...series.map((s) => s.values[k] ?? "")])];
    const url = URL.createObjectURL(new Blob([lines.map((l) => l.join(",")).join("\r\n")], { type: "text/csv" }));
    Object.assign(document.createElement("a"), { href: url, download: title.toLowerCase().replace(/[^a-z0-9]+/g, "-") + ".csv" }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <figure className="lc">
    <figcaption>{!quiet && <strong>{title}</strong>}<span className="lc-key">{series.map((s, n) => <span key={s.name}><i style={{ background: COLOURS[n] }} aria-hidden />{s.name} <b>{show(s.values[i])}</b></span>)}<span className="muted">{at === null ? "Latest" : stamp(times[i], span, true)}</span></span></figcaption>
    <div className="lc-plot">
      <div className="lc-scale" aria-hidden>{[1, 0.5, 0].map((f) => <span key={f}>{num(top * f)}{f === 1 && unit ? " " + unit : ""}</span>)}</div>
      <div className="lc-area" style={{ height }} tabIndex={0} role="img" onKeyDown={keys} onBlur={() => setAt(null)} aria-label={title + ". " + series.map((s) => s.name + " " + show(s.values[i])).join(", ") + ", " + stamp(times[i], span, true)}
        onPointerMove={(e) => setAt(near(e.clientX, e.currentTarget.getBoundingClientRect()))} onPointerLeave={() => setAt(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
          {[0, 0.5, 1].map((f) => <path key={f} className="lc-grid" d={`M0 ${H * f}h${W}`} />)}
          {series.length === 1 && <path d={area(series[0].values)} fill={COLOURS[0]} opacity="0.08" />}
          {series.map((s, n) => <path key={s.name} d={path(s.values)} fill="none" stroke={COLOURS[n]} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />)}
        </svg>
        {at !== null && <><u style={{ left: x(at) / 10 + "%" }} aria-hidden />{series.map((s, n) => s.values[at] !== null && <em key={s.name} style={{ left: x(at) / 10 + "%", top: y(s.values[at]!) + "%", background: COLOURS[n] }} aria-hidden />)}</>}
      </div>
      <div className="lc-axis">{[0, 0.25, 0.5, 0.75, 1].map((f) => <span key={f}>{stamp(times[0] + span * f, span)}</span>)}</div>
    </div>
    <details className="cx-details"><summary>Show as a table</summary><p className="cx-buttons"><Report title={title} sub={`${stamp(times[0], span, true)} to ${stamp(times[times.length - 1], span, true)}`}>{() => <>
      <LineChart title={title} times={times} series={series} unit={unit} max={max} height={260} />
      <div className="table-wrap"><table className="dtable"><thead><tr><th>Figures</th><th className="cx-num">Average</th><th className="cx-num">Highest</th><th className="cx-num">Lowest</th></tr></thead>
        <tbody>{series.map((s) => { const f = figures(s.values); return <tr key={s.name} style={{ cursor: "default" }}><td>{s.name}</td><td className="cx-num">{show(f && f.average)}</td><td className="cx-num">{show(f && f.highest)}</td><td className="cx-num">{show(f && f.lowest)}</td></tr>; })}</tbody></table></div>
      <div className="table-wrap" style={{ marginTop: 18 }}><table className="dtable"><thead><tr><th>Time</th>{series.map((s) => <th key={s.name} className="cx-num">{s.name}</th>)}</tr></thead>
        <tbody>{rows.map((k) => <tr key={k} style={{ cursor: "default" }}><td>{stamp(times[k], span, true)}</td>{series.map((s) => <td key={s.name} className="cx-num">{show(s.values[k])}</td>)}</tr>)}</tbody></table></div></>}</Report>
      <button type="button" className="btn btn-sm" onClick={save}>Download as CSV</button></p><div className="table-wrap"><table className="dtable"><thead><tr><th>Time</th>{series.map((s) => <th key={s.name}>{s.name}</th>)}</tr></thead>
      <tbody>{rows.map((k) => <tr key={k} style={{ cursor: "default" }}><td>{stamp(times[k], span, true)}</td>{series.map((s) => <td key={s.name} className="cx-num">{show(s.values[k])}</td>)}</tr>)}</tbody></table></div></details>
  </figure>;
}
