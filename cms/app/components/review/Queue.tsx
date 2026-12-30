"use client";

import Link from "next/link";
import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import Said from "../Said";
import { usePoll } from "../console/bits";
import { Panel, Table } from "../gateway/kit";
import { time } from "../security/useSecurity";
import { PRODUCT, type Item, type Product, type Review } from "./shared";

const ago = (at: number) => { const m = Math.max(0, Math.round((Date.now() - at) / 60_000)); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

function Card({ item, busy, onChoose }: { item: Item; busy: boolean; onChoose: (item: Item, choice: Item["choices"][number], note: string) => void }) {
  const [note, setNote] = useState("");
  return <li className="rv-item" data-level={item.settled ? undefined : item.level}>
    <div className="rv-what">
      <p className="rv-tag"><span className={"status " + (item.settled ? "" : item.level === "critical" ? "status-offline" : "status-degraded")}>{item.settled ? "Kept out" : PRODUCT[item.product]}</span><time dateTime={new Date(item.at).toISOString()} title={time(item.at)}>{ago(item.at)}</time></p>
      <h3>{item.title}</h3>
      <p>{item.detail}</p>
      <dl>{item.facts.map((f) => <div key={f.label}><dt>{f.label}</dt><dd className={/address|sender/i.test(f.label) ? "mono" : undefined}>{f.value.split("\n").map((v) => <span key={v}>{v}</span>)}</dd></div>)}</dl>
      {item.settled && <p className="cx-hint">Decided by {item.settled.by} on {time(item.settled.at)}{item.settled.note ? `: ${item.settled.note}` : "."}</p>}
    </div>
    <div className="rv-do">
      {item.choices.map((c, i) => <div key={c.id}><button type="button" className={"btn" + (i === 0 && !item.settled ? " btn-primary" : "")} disabled={busy} aria-describedby={`rv-${item.id}-${c.id}`}
        onClick={() => (!c.danger || confirm(`${c.label}? ${c.does}`)) && onChoose(item, c, note)}>{c.label}</button><small id={`rv-${item.id}-${c.id}`}>{c.does}</small></div>)}
      {!!item.choices.length && <label className="field"><span>Note</span><input className="input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>}
    </div>
  </li>;
}

/** Review: what the platform did by itself, and the decisions it leaves to people. */
export default function Queue() {
  const { act, busy, version, said } = useAct(), { can } = useCmsAuth();
  const data = usePoll<Review>("/api/ops/review?v=" + version, 10_000), [only, setOnly] = useState<Product | "">("");
  const waiting = (data?.items ?? []).filter((i) => !i.settled), settled = (data?.items ?? []).filter((i) => i.settled), here = [...new Set(waiting.map((i) => i.product))];
  const choose = (item: Item, c: Item["choices"][number], note: string) => void act("POST", "/api/ops/review/" + item.source, { id: item.id, choice: c.id, note }, `${item.title}: ${c.label.toLowerCase()}. Done.`);
  const list = (items: Item[]) => <ul className="rv-list">{items.map((i) => <Card key={i.source + i.id + i.at} item={i} busy={busy} onChoose={choose} />)}</ul>;
  return <>
    <Said said={said} />
    {!!data?.missing.length && <p className="notice notice-error" role="alert">{data.missing.join(" and ")} can’t be read right now, so something may be missing from this list.</p>}
    <Panel title={!data ? "Waiting for you" : waiting.length ? `${waiting.length} waiting for you` : "Nothing is waiting for you"} note={waiting.length ? "Blocked devices and sign-ins stay blocked until someone decides." : undefined}
      action={here.length > 1 && <div className="rv-seg" role="group" aria-label="Show">{(["", ...here] as const).map((p) => <button key={p} type="button" className="btn btn-sm" aria-pressed={only === p} onClick={() => setOnly(p)}>{p ? PRODUCT[p] : "All"}</button>)}</div>}>
      {data === undefined ? <div className="empty">Loading…</div> : data === null ? <div className="empty"><p role="alert">The review list can’t be read right now.</p></div>
        : waiting.length ? list(waiting.filter((i) => !only || i.product === only))
        : <div className="empty"><p>{can("network.manage") ? <>When the platform cuts off a device, holds a sign-in or gives up on a repair, it appears here. <Link href="/review/automatic">See what acts by itself</Link></> : "When something needs your decision, it appears here."}</p></div>}
    </Panel>
    {!!settled.length && <Panel title="Kept out" note="Someone decided these devices stay cut off.">{list(settled)}</Panel>}
  </>;
}

export function Decisions() {
  const data = usePoll<Review>("/api/ops/review", 30_000);
  return <Panel title="Latest first">
    <Table head={["When", "Product", "What", "Decision", "By"]} empty={data === undefined ? "Loading…" : data === null ? "This can’t be read right now." : "Nothing has been decided yet."}>
      {(data?.past ?? []).map((p) => <tr key={p.id} style={{ cursor: "default" }}><td>{time(p.at)}</td><td>{PRODUCT[p.product]}</td><td style={{ whiteSpace: "normal" }}>{p.title}{p.note && <small className="cx-hint">{p.note}</small>}</td><td>{p.decision}</td><td>{p.by}</td></tr>)}
    </Table>
  </Panel>;
}
