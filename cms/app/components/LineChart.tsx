"use client";

import { useState } from "react";

const COLOURS = ["#2451bd", "#b4530a"];
export type Series = { name: string; values: (number | null)[] };
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** One or two lines over time on a single scale, with the same readings as a table underneath. Gaps mean there was no reading. */
export default function LineChart({ title, times, series, unit, max }: { title: string; times: number[]; series: Series[]; unit: string; max?: number }) {
  const [at, setAt] = useState<number | null>(null);
  if (times.length < 2) return <p className="cx-hint">{title}: the chart starts after two minutes of readings.</p>;
  const W = 480, H = 120, top = max ?? Math.max(1, ...series.flatMap((s) => s.values.map((v) => v ?? 0))) * 1.15;
  const span = times[times.length - 1] - times[0] || 1, x = (i: number) => ((times[i] - times[0]) / span) * W, y = (v: number) => H - (v / top) * H;
  const path = (values: (number | null)[]) => values.map((v, i) => (v === null ? "" : (i && values[i - 1] !== null ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1))).join("");
  const show = (v: number | null) => (v === null ? "No reading" : (Math.round(v * 10) / 10) + " " + unit), i = at ?? times.length - 1;
  const move = (e: React.PointerEvent<SVGSVGElement>) => { const box = e.currentTarget.getBoundingClientRect(), t = times[0] + ((e.clientX - box.left) / box.width) * span; setAt(times.reduce((best, v, k) => (Math.abs(v - t) < Math.abs(times[best] - t) ? k : best), 0)); };
  const step = Math.max(1, Math.ceil(times.length / 24)), rows = times.map((_, k) => k).filter((k) => k % step === 0 || k === times.length - 1);
  return <figure className="lc">
    <figcaption><strong>{title}</strong><span className="lc-key">{series.map((s, n) => <span key={s.name}><i style={{ background: COLOURS[n] }} aria-hidden />{s.name} <b>{show(s.values[i])}</b></span>)}<span className="muted">{at === null ? "Now" : clock(times[i])}</span></span></figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={title + ". " + series.map((s) => s.name + " " + show(s.values[times.length - 1])).join(", ")} onPointerMove={move} onPointerLeave={() => setAt(null)}>
      {[0, 0.5, 1].map((f) => <path key={f} className="lc-grid" d={`M0 ${H * f}h${W}`} />)}
      {at !== null && <path className="lc-at" d={`M${x(at)} 0V${H}`} />}
      {series.map((s, n) => <path key={s.name} d={path(s.values)} fill="none" stroke={COLOURS[n]} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />)}
    </svg>
    <div className="lc-axis"><span>{clock(times[0])}</span><span>0 to {Math.round(top)} {unit}</span><span>{clock(times[times.length - 1])}</span></div>
    <details className="cx-details"><summary>Show as a table</summary><div className="table-wrap"><table className="dtable"><thead><tr><th>Time</th>{series.map((s) => <th key={s.name}>{s.name}</th>)}</tr></thead>
      <tbody>{rows.map((k) => <tr key={k} style={{ cursor: "default" }}><td>{clock(times[k])}</td>{series.map((s) => <td key={s.name} className="cx-num">{show(s.values[k])}</td>)}</tr>)}</tbody></table></div></details>
  </figure>;
}
