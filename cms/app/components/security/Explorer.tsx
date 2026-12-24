"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { countryName } from "../../lib/countries";
import { usePoll } from "../console/bits";
import { Panel } from "../gateway/kit";
import LineChart from "../LineChart";
import { Frame, useSecurity } from "./useSecurity";
import { size } from "./LiveTraffic";

type Side = "app" | "device" | "country" | "network";
type Row = { key: string; name?: string; down: number; up: number; connections: number };
type Answer = { range: string; step: number; total: Omit<Row, "key">; series: { times: number[]; down: (number | null)[]; up: (number | null)[] } } & Record<Side, Row[]>;
const SIDES: [Side, string, string][] = [["app", "Apps", "App"], ["device", "Hotel devices", "Device"], ["country", "Countries", "Country"], ["network", "Networks", "Network"]];
const RANGES = [["24h", "24 hours"], ["7d", "7 days"], ["30d", "30 days"], ["90d", "90 days"]] as const;

/** Security → Explore traffic. Choose any row to narrow everything else down to it. */
export default function Explorer() {
  const use = useSecurity(), [range, setRange] = useState("24h"), [only, setOnly] = useState<Partial<Record<Side, string>>>({}), [sort, setSort] = useState<"bytes" | "connections">("bytes");
  const data = usePoll<Answer>("/api/security/explore?" + new URLSearchParams({ range, ...only }), 60_000);
  return <Frame use={use}>{({ status, busy, now, nameOf, appName }) => {
    const name = (side: Side, r: { key: string; name?: string }) => (side === "app" ? appName(r.key) : side === "network" ? nameOf(r.key) : side === "country" ? (r.key ? countryName(r.key) : "Not known") : r.name ?? r.key);
    const chosen = SIDES.filter(([s]) => only[s] !== undefined), value = (r: Omit<Row, "key">) => (sort === "bytes" ? r.down + r.up : r.connections), all = data ? value(data.total) : 0;
    return <>
      {!status.policy.traffic && <p className="notice">Traffic isn’t being measured, so nothing new is added. <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void now(() => ({ traffic: true }))}>Start measuring</button></p>}
      <div className="tl-tools"><div className="segmented" role="group" aria-label="Period">{RANGES.map(([id, text]) => <button key={id} type="button" className="btn btn-sm" aria-pressed={range === id} onClick={() => setRange(id)}>{text}</button>)}</div>
        <div className="segmented" role="group" aria-label="Order by">{([["bytes", "By data"], ["connections", "By connections"]] as const).map(([id, text]) => <button key={id} type="button" className="btn btn-sm" aria-pressed={sort === id} onClick={() => setSort(id)}>{text}</button>)}</div></div>
      {!!chosen.length && <div className="tl-chips" aria-label="Narrowed down to">{chosen.map(([s, , one]) => <button key={s} type="button" aria-pressed onClick={() => setOnly(({ [s]: _gone, ...rest }) => rest)}>{one}: {name(s, data?.[s].find((r) => r.key === only[s]) ?? { key: only[s]! })} <X size={14} aria-label="Remove" /></button>)}<button type="button" onClick={() => setOnly({})}>Clear all</button></div>}
      <Panel title={data ? `${size(data.total.down)} down, ${size(data.total.up)} up` : "Internet use"} note={data ? `${data.total.connections.toLocaleString()} connections. Each point covers ${data.step >= 86_400_000 ? "a day" : data.step / 3_600_000 + (data.step === 3_600_000 ? " hour" : " hours")}.` : undefined}><div className="cx-pad ch-large">
        {data === null ? <p role="alert" className="cx-hint">The history can’t be read right now.</p> : !data ? <div className="ch-wait" aria-busy /> : data.total.connections || data.total.down ? <LineChart title="Internet use" quiet height={190} unit="GB" times={data.series.times} series={[{ name: "Download", values: data.series.down.map((v) => (v === null ? null : v / 1e9)) }, { name: "Upload", values: data.series.up.map((v) => (v === null ? null : v / 1e9)) }]} />
          : <div className="ch-wait"><p className="cx-hint">Nothing recorded for this choice. New traffic appears within five minutes.</p></div>}</div></Panel>
      <div className="ex-grid">{SIDES.filter(([s]) => only[s] === undefined).map(([s, title, one]) => { const rows = [...(data?.[s] ?? [])].sort((a, b) => value(b) - value(a)); return <Panel key={s} title={title} note={s === "device" ? "Only on the hotel’s own networks. Guests are never listed." : s === "country" ? "Where the other side’s address is registered." : undefined}>
        {!rows.length ? <div className="empty">{data ? "Nothing here." : "Loading…"}</div> : <ol className="ex-list">{rows.slice(0, 12).map((r) => <li key={r.key}><button type="button" onClick={() => setOnly({ ...only, [s]: r.key })} aria-label={`Show only ${one.toLowerCase()} ${name(s, r)}`}>
          <span>{name(s, r)}{r.name && <small>{r.key}</small>}</span><b>{sort === "bytes" ? size(r.down + r.up) : r.connections.toLocaleString()}</b><i aria-hidden><em style={{ width: (value(r) / Math.max(1, value(rows[0]))) * 100 + "%" }} /></i><small>{all ? Math.round((value(r) / all) * 100) : 0}%</small></button></li>)}</ol>}</Panel>; })}</div>
    </>;
  }}</Frame>;
}
