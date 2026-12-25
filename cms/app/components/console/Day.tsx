"use client";

import { useState } from "react";
import type { Trends } from "../charts";
import { LEVELS, type HotelEvent } from "../../lib/events";

type Values = (number | null)[];
const LANES: { name: string; unit: string; of: (t: Trends) => Values | undefined; top?: number }[] = [
  { name: "Internet use", unit: "Mbps", of: (t) => t.series.down },
  { name: "Guest devices", unit: "online", of: (t) => t.series.guests },
  { name: "TVs casting", unit: "now", of: (t) => t.series.casting },
  { name: "Chromecasts answering", unit: "%", top: 100, of: (t) => t.series.castsUp?.map((v, i) => (v === null || !t.series.casts?.[i] ? null : (v / t.series.casts[i]!) * 100)) },
];
/** An area under the readings. A missing reading leaves a gap, never a zero. */
function area(v: Values, top: number) {
  const n = v.length - 1 || 1, x = (i: number) => ((i / n) * 100).toFixed(2), y = (p: number) => (38 - (Math.min(p, top) / top) * 34).toFixed(1);
  let line = "", fill = "", from = -1;
  v.forEach((p, i) => {
    if (p === null) return;
    if (i === 0 || v[i - 1] === null) { from = i; line += `M${x(i)} ${y(p)}`; fill += `M${x(i)} 40L${x(i)} ${y(p)}`; } else { line += `L${x(i)} ${y(p)}`; fill += `L${x(i)} ${y(p)}`; }
    if (i === v.length - 1 || v[i + 1] === null) { fill += `L${x(i)} 40Z`; if (from === i) line += "h.3"; }
  });
  return { line, fill };
}
const near = (v: Values, i: number) => { for (let d = 0; d < 3; d++) if (v[i - d] != null) return v[i - d]; return null; };

/** The last day of the whole hotel on one time line. Moving along it takes the building back to that moment. */
export default function Day({ trends, events, at, setAt }: { trends: Trends | null | undefined; events: HotelEvent[]; at: number | null; setAt: (at: number | null) => void }) {
  const [pin, setPin] = useState<number | null>(null);
  if (!trends?.times.length) return <section className="dy panel"><header><h2>The last 24 hours</h2></header><div className="empty">{trends === null ? "The history can’t be read right now." : trends ? "Nothing recorded yet. A reading is taken every five minutes." : "Loading…"}</div></section>;
  const { times } = trends, from = times[0], to = times.at(-1)! + trends.step, span = to - from, moment = at ?? to, i = Math.max(0, Math.min(times.length - 1, Math.floor((moment - from) / trends.step))), left = ((moment - from) / span) * 100;
  const say = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), marks = events.filter((e) => e.at >= from && e.at <= to && e.level !== "info" && e.kind !== "change"), round = (v: number) => (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10).toLocaleString();
  const pick = (t: number | null) => { setPin(t); setAt(t); };
  return <section className="dy panel"><header><h2>The last 24 hours</h2><p>{at === null ? "Move along the chart to see the building at that moment." : `${new Date(moment).toLocaleDateString([], { weekday: "long" })}, ${say(moment)}`}</p>{pin !== null && <button type="button" className="btn btn-sm" onClick={() => pick(null)}>Back to now</button>}</header>
    <div className="dy-grid">
      <div className="dy-names">{LANES.map((l) => <span key={l.name}>{l.name}</span>)}<span>Faults and threats</span></div>
      <div className="dy-plot" onPointerMove={(e) => { if (e.pointerType !== "mouse") return; const r = e.currentTarget.getBoundingClientRect(); setAt(from + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * span); }} onPointerLeave={() => setAt(pin)}>
        {LANES.map((l) => { const v = l.of(trends) ?? [], a = area(v, l.top ?? Math.max(1, ...v.map((x) => x ?? 0))); return <svg key={l.name} viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden><path d={a.fill} className="dy-fill" /><path d={a.line} className="dy-line" vectorEffect="non-scaling-stroke" /></svg>; })}
        <div className="dy-marks" aria-hidden>{marks.map((e, k) => <i key={e.id + k} data-high={LEVELS.indexOf(e.level) >= 3 || undefined} style={{ left: ((e.at - from) / span) * 100 + "%" }} />)}</div>
        <b className="dy-now" style={{ left: left + "%" }} aria-hidden />
        <input type="range" min={from} max={to} step={trends.step} value={moment} aria-label="Moment in the last 24 hours" aria-valuetext={at === null ? "Now" : say(moment)} onChange={(e) => pick(Number(e.target.value) >= to ? null : Number(e.target.value))} />
      </div>
      <div className="dy-read">{LANES.map((l) => { const v = near(l.of(trends) ?? [], i); return <span key={l.name}>{v === null ? "No reading" : <><strong>{round(v)}</strong> {l.unit}</>}</span>; })}<span>{(() => { const n = marks.filter((e) => Math.abs(e.at - moment) < 15 * 60_000 && e.at <= moment + trends.step).length; return n ? <><strong>{n}</strong> then</> : "None then"; })()}</span></div>
      <div className="dy-scale" aria-hidden>{[0, 0.25, 0.5, 0.75].map((p) => <span key={p}>{say(from + p * span)}</span>)}<span>Now</span></div>
    </div>
  </section>;
}
