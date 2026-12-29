"use client";

import Link from "next/link";
import { useState } from "react";
import { usePoll } from "../console/bits";
import { Panel, Pick, Table } from "../gateway/kit";
import { time } from "../security/useSecurity";

type Figures = Record<string, number | null>;
type Month = { figures: Figures; measured: number };
const KINDS: [key: string, label: string, what: string][] = [
  ["mendedCasting", "Casting", "Chromecasts that failed a test, were restarted and work again"],
  ["mendedTv", "TV", "Channels taken off the list while dark, and put back"],
  ["mendedNetwork", "Network", "Full internet lines eased, guests’ routers cut off, missing networks added, and harmful changes undone"],
  ["roomsReset", "Rooms", "Rooms looked after when a guest left"],
];
const KEY = "minutes-a-visit";
/** What went right without anyone: the reason to have the platform. Counted, never guessed. */
export default function Fixed() {
  const here = new Date(), [month] = useState(`${here.getFullYear()}-${String(here.getMonth() + 1).padStart(2, "0")}`), [minutes, setMinutes] = useState(() => (typeof window === "undefined" ? "20" : localStorage.getItem(KEY) ?? "20"));
  const data = usePoll<{ now: Month; before: Month }>("/api/ops/month?month=" + month, 300_000), review = usePoll<{ past: { id: string; at: number; title: string; decision: string; note: string; fixed?: true }[]; missing: string[] }>("/api/ops/review", 60_000);
  const sum = (m?: Month) => { const v = KINDS.flatMap(([k]) => m?.figures[k] ?? []); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
  const total = sum(data?.now), last = sum(data?.before), hours = total === null ? null : (total * +minutes) / 60, done = review?.past.filter((p) => p.fixed) ?? [];
  const say = (v: number | null | undefined) => (v == null ? "Not known" : v.toLocaleString());
  return <>
    {data === null && <p className="notice notice-error" role="alert">The counts can’t be read right now.</p>}
    <Panel title="This month" note="Faults put right and rooms looked after without a visit or a call." action={<Pick label="Minutes one visit takes" value={minutes} options={["10", "15", "20", "30", "45", "60"].map((m) => [m, m])} onChange={(v) => { setMinutes(v); localStorage.setItem(KEY, v); }} />}>
      <div className="fx-top">
        <p><strong>{data === undefined ? "…" : say(total)}</strong><span>done by itself{last !== null && `, ${last.toLocaleString()} last month`}</span></p>
        <p><strong>{hours === null ? "—" : hours >= 10 ? Math.round(hours).toLocaleString() + " h" : Math.round(hours * 10) / 10 + " h"}</strong><span>of staff time, at {minutes} minutes each. An estimate.</span></p>
      </div>
      <Table head={["Product", "What it did", "This month", "Last month"]} empty="">{KINDS.map(([k, label, what]) => <tr key={k} style={{ cursor: "default" }}><td>{label}</td><td style={{ whiteSpace: "normal" }}>{what}</td><td>{say(data?.now.figures[k])}</td><td>{say(data?.before.figures[k])}</td></tr>)}</Table>
      <p className="cx-hint fx-foot">Counted every five minutes since this version was installed. Threats that were blocked are in the <Link href="/system/report">monthly report</Link>. Nothing is counted while its <Link href="/review/automatic">automatic action</Link> is off.</p>
    </Panel>
    <Panel title="Latest repairs">
      <Table head={["When", "What", "How"]} empty={review === undefined ? "Loading…" : review === null ? "This can’t be read right now." : "No repair yet. Turn on what may act by itself under Automatic actions."}>
        {done.slice(0, 50).map((p) => <tr key={p.id} style={{ cursor: "default" }}><td>{time(p.at)}</td><td style={{ whiteSpace: "normal" }}>{p.title}{p.note && <small className="cx-hint">{p.note}</small>}</td><td style={{ whiteSpace: "normal" }}>{p.decision}</td></tr>)}
      </Table>
    </Panel>
  </>;
}
