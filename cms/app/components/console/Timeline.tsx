"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { describeChange } from "../../lib/audit";
import { hrefFor, LEVEL, LEVELS, PRODUCT, type HotelEvent, type Level, type ProductId } from "../../lib/events";
import { Panel } from "../gateway/kit";
import { usePoll } from "./bits";

type Answer = { events: HotelEvent[]; missing: string[]; cut: boolean };
const HOUR = 3_600_000, DAY = 24 * HOUR, RANGES = { "24h": ["24 hours", DAY, HOUR], "7d": ["7 days", 7 * DAY, 6 * HOUR], "31d": ["31 days", 31 * DAY, DAY] } as const;
export const said = (e: HotelEvent) => (e.change ? `${e.change.user}: ${describeChange(e.change.method, e.change.route, e.change.target) ?? e.title}${e.change.status >= 400 ? " (refused)" : ""}` : e.title);
const hint = (e: HotelEvent) => [e.room && !e.title.includes("oom " + e.room) && "Room " + e.room, e.detail].filter(Boolean).join(". ");
const serious = (e: HotelEvent) => LEVELS.indexOf(e.level) >= 3;

/** One line for each event. */
export function Events({ events, days }: { events: HotelEvent[]; days?: boolean }) {
  const day = (at: number) => new Date(at).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  return <ol className="tl-list">{events.map((e, i) => <li key={e.id + i}>
    {days && (!i || day(events[i - 1].at) !== day(e.at)) && <h3>{day(e.at)}</h3>}
    <div className="tl-row"><time dateTime={new Date(e.at).toISOString()}>{new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
      <span className="tl-product">{PRODUCT[e.product]}</span>
      <div><Link href={hrefFor(e)}>{said(e)}</Link>{(e.count ?? 1) > 1 && <span className="muted"> {e.count!.toLocaleString()} times</span>}{hint(e) && <small className="cx-hint">{hint(e)}</small>}</div>
      <span className={"status " + LEVEL[e.level][1]}>{LEVEL[e.level][0]}</span></div></li>)}</ol>;
}

/** System → What happened. Every product on one line of time. */
export default function Timeline() {
  const [range, setRange] = useState<keyof typeof RANGES>("24h"), [products, setProducts] = useState<ProductId[]>([]), [least, setLeast] = useState<Level>("info"), [text, setText] = useState(""), [from, setFrom] = useState<number | null>(null), [many, setMany] = useState(100);
  const [, length, step] = RANGES[range];
  // Rounded, so the address stays the same between two readings.
  const [end, start] = useMemo(() => { const e = Math.floor(Date.now() / step) * step + step; return [e, e - length]; }, [step, length]);
  const data = usePoll<Answer>(`/api/ops/timeline?from=${start}&to=${end}`, 15_000), q = text.trim().toLowerCase();
  const kept = (data?.events ?? []).filter((e) => (!products.length || products.includes(e.product)) && LEVELS.indexOf(e.level) >= LEVELS.indexOf(least) && (!q || `${said(e)} ${e.detail ?? ""} ${e.room ?? ""}`.toLowerCase().includes(q)));
  const steps = Array.from({ length: Math.round(length / step) }, (_, i) => start + i * step), count = steps.map(() => [0, 0]);
  for (const e of kept) { const c = count[Math.floor((e.at - start) / step)]; if (c) c[serious(e) ? 1 : 0]++; }
  const top = Math.max(1, ...count.map(([a, b]) => a + b)), shown = from === null ? kept : kept.filter((e) => e.at >= from && e.at < from + step);
  const label = (t: number) => new Date(t).toLocaleString([], step >= DAY ? { day: "numeric", month: "short" } : { weekday: "short", hour: "2-digit", minute: "2-digit" });
  return <>
    <div className="tl-tools"><div className="segmented" role="group" aria-label="Period">{Object.entries(RANGES).map(([id, [name]]) => <button key={id} type="button" className="btn btn-sm" aria-pressed={range === id} onClick={() => { setRange(id as "24h"); setFrom(null); }}>{name}</button>)}</div>
      <label className="field"><span>Find</span><input className="input" type="search" value={text} placeholder="Room, device or word" onChange={(e) => setText(e.target.value)} /></label>
      <label className="field"><span>Severity</span><select className="input" value={least} onChange={(e) => setLeast(e.target.value as Level)}>{LEVELS.map((l) => <option key={l} value={l}>{l === "info" ? "Everything" : l === "critical" ? "Critical only" : LEVEL[l][0] + " or worse"}</option>)}</select></label></div>
    <div className="tl-chips" role="group" aria-label="Products">{(Object.keys(PRODUCT) as ProductId[]).map((p) => <button key={p} type="button" aria-pressed={products.includes(p)} onClick={() => setProducts((v) => (v.includes(p) ? v.filter((x) => x !== p) : [...v, p]))}>{PRODUCT[p]} <b>{(data?.events ?? []).filter((e) => e.product === p).length.toLocaleString()}</b></button>)}</div>
    {!!data?.missing.length && <p className="notice notice-error" role="alert">Not included, because it can’t be read right now: {data.missing.join(", ")}.</p>}
    {data?.cut && <p className="notice">There was more than one page can hold. Choose a shorter time to see everything.</p>}
    <Panel title={kept.length.toLocaleString() + (kept.length === 1 ? " event" : " events")} note="Choose a bar to see only that time." action={<span className="lc-key"><span><i style={{ background: "#2451bd" }} aria-hidden />Other</span><span><i style={{ background: "#b4530a" }} aria-hidden />High and critical</span></span>}>
      <div className="cx-pad"><div className="tl-bars">{steps.map((t, i) => { const [a, b] = count[i]; return <button key={t} type="button" aria-pressed={from === t} disabled={!(a + b)} aria-label={`${label(t)}: ${a + b} events, ${b} high or critical`} title={`${label(t)}: ${a + b}`} onClick={() => setFrom(from === t ? null : t)}>
        <i data-high style={{ height: (b / top) * 100 + "%" }} /><i style={{ height: (a / top) * 100 + "%" }} /></button>; })}</div>
        <div className="tl-axis" aria-hidden>{[0, 0.25, 0.5, 0.75].map((f) => <span key={f}>{label(steps[Math.floor(f * steps.length)])}</span>)}</div></div>
    </Panel>
    <Panel title={from === null ? "What happened" : "What happened from " + label(from)} action={from !== null && <button type="button" className="btn btn-sm" onClick={() => setFrom(null)}>Show all</button>}>
      {!shown.length ? <div className="empty">{data === null ? "This can’t be read right now." : data ? "Nothing matches." : "Loading…"}</div> : <Events events={shown.slice(0, many)} days={range !== "24h"} />}
      {shown.length > many && <div className="cx-pad"><button type="button" className="btn btn-sm" onClick={() => setMany((n) => n + 200)}>Show more</button></div>}
    </Panel>
  </>;
}
