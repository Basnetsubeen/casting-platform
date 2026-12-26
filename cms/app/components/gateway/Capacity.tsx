"use client";

import Link from "next/link";
import { useState } from "react";
import { usePoll } from "../console/bits";
import LineChart from "../LineChart";
import { Open, Panel, Table } from "./kit";

/** Mirrors backend/src/capacity.ts. */
type Forecast = { state: "learning"; days: number } | { state: "steady" | "full" | "later"; now: number; weekly: number } | { state: "filling"; now: number; weekly: number; inDays: number; early: number; late: number | null };
type Item = { id: string; kind: string; name: string; unit: string; limit: number; full: number; next: string; points: [day: string, value: number][]; forecast: Forecast; planned: { by: string; at: number; note: string } | null };
const DAY = 86_400_000, num = (v: number) => (v >= 100 ? Math.round(v) : Math.round(v * 10) / 10).toLocaleString(), month = (days: number) => new Date(Date.now() + days * DAY).toLocaleDateString([], { month: "long", year: "numeric" });
const soon = (f: Forecast) => f.state === "full" || (f.state === "filling" && f.inDays <= 60);
function verdict(f: Forecast): [text: string, tone: string] {
  if (f.state === "learning") return [f.days ? `${f.days} of 28 days read` : "Reading started", ""];
  if (f.state === "full") return ["Nearly full now", "status-offline"];
  if (f.state === "filling") return [month(f.inDays), f.inDays <= 60 ? "status-offline" : f.inDays <= 365 ? "status-degraded" : "status-online"];
  return [f.state === "later" ? "Not within two years" : "Not growing", "status-online"];
}
const range = (f: Forecast) => { if (f.state !== "filling") return null; const [a, b] = [month(f.early), f.late === null ? null : month(f.late)]; return b === a ? null : b ? `Between ${a} and ${b}` : `${a} at the earliest`; };

/** Network → Line use and speed → What fills up next. */
export default function Capacity() {
  const data = usePoll<{ at: number | null; items: Item[] }>("/api/ops/capacity", 300_000), [picked, pick] = useState("");
  if (!data) return <Panel title="What fills up next"><div className="empty">{data === null ? <p role="alert">The forecast can’t be read right now.</p> : "Loading…"}</div></Panel>;
  const { items } = data, near = items.filter((i) => soon(i.forecast)), it = items.find((i) => i.id === picked) ?? items[0];
  const first = items.find((i) => i.forecast.state === "filling"), ready = items.some((i) => i.forecast.state !== "learning");
  return <>
    <Panel title={near.length ? `${near.length} ${near.length === 1 ? "thing is" : "things are"} nearly full within two months` : first?.forecast.state === "filling" ? `${first.name} fills up first, around ${month(first.forecast.inDays)}` : ready ? "Nothing is filling up" : "Four weeks of readings are needed first"}
      note="Read every hour. Each week counts with its three busiest days, so weekends are included and one big event is not.">
      <Table head={["What", "In use on busy days", "Growth each month", "Nearly full", "What helps"]} empty="Nothing is measured yet. An internet line needs one speed test, under Line use and speed.">{items.map((i) => { const f = i.forecast, [text, tone] = verdict(f), learnt = f.state !== "learning", more = learnt ? f.weekly * 4.35 : 0, used = learnt ? f.now : i.points.at(-1)?.[1] ?? 0;
        return <tr key={i.id} onClick={() => pick(i.id)} aria-selected={i === it}><td className="eq-text"><Open onClick={() => pick(i.id)}>{i.name}</Open></td>
          <td><div className="cap-bar" data-tone={used >= i.limit * i.full ? "bad" : undefined}><i style={{ width: Math.min(100, (used / i.limit) * 100) + "%" }} /></div><small className="cx-hint">{num(used)} of {num(i.limit)} {i.unit}</small></td>
          <td className="cx-num">{!learnt ? "—" : Math.abs(more) < i.limit * 0.002 ? "None" : `${more > 0 ? "+" : "−"}${num(Math.abs(more))} ${i.unit}`}</td><td><span className={"status " + tone}>{text}</span>{range(f) && <small className="cx-hint">{range(f)}</small>}</td>
          <td className="eq-text">{i.planned ? <>Planned by {i.planned.by}{i.planned.note && `: ${i.planned.note}`}</> : soon(f) || (f.state === "filling" && f.inDays <= 365) ? i.next : "—"}</td></tr>; })}</Table>
      <p className="cx-pad cx-hint">{near.length > 0 && <>What is nearly full also waits under <Link href="/review">Review</Link>, where you can say that something is planned. </>}“Nearly full” means 85% of an internet line, because pages get slow before it is full, and 90% of anything else. A forecast continues what happened before. It can’t know about a renovation or a holiday season.</p>
    </Panel>
    {it && <Chart it={it} />}
  </>;
}

/** Every day so far, and the trend carried on to where it counts as nearly full. */
function Chart({ it }: { it: Item }) {
  // Today isn't over, so its busiest time may still come.
  const now = new Date(), today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`, points = it.points.filter(([d]) => d < today);
  const f = it.forecast, at = (d: string) => Date.parse(d + "T12:00"), past = points.map(([d]) => at(d)), last = past.at(-1) ?? Date.now(), ahead = f.state === "filling" ? Math.min(f.inDays + 21, Math.max(90, past.length)) : f.state === "learning" ? 0 : 30;
  const next = Array.from({ length: Math.ceil(ahead / 7) }, (_, i) => last + (i + 1) * 7 * DAY), trend = (t: number) => (f.state === "learning" ? null : Math.max(0, f.now + (f.weekly * (t - last)) / (7 * DAY)));
  return <Panel title={it.name} note={f.state === "learning" ? "The trend is drawn after four weeks." : `${num(it.limit * it.full)} ${it.unit} counts as nearly full.`}><div className="cx-pad">
    <LineChart title={it.name} times={[...past, ...next]} unit={it.unit} max={it.limit} height={170} series={[{ name: "Busiest time of each day", values: [...points.map(([, v]) => v), ...next.map(() => null)] }, { name: "Trend", values: [...past.map((t) => (f.state === "learning" ? null : trend(t))), ...next.map(trend)] }]} /></div></Panel>;
}
