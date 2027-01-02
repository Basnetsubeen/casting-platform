"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useAct } from "../../hooks/useAct";
import { usePoll } from "../console/bits";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { Panel, Table, Tick } from "../gateway/kit";
import Said from "../Said";
import KitchenPrinters from "./KitchenPrinters";
import Till from "./Till";
import { money, when } from "../wifi/shared";
import s from "./rooms.module.css";

type State = "NEW" | "PREPARING" | "ON_THE_WAY" | "DELIVERED" | "CANCELLED";
type Order = { id: string; number: number; room: string; source: string; lines: { name: string; qty: number }[]; note: string | null; totalCents: number; currency: string; state: State; createdAt: string; dueAt: string; doneAt: string | null; handledBy: string | null };
const LANES: [State, title: string, next: State, button: string, empty: string][] = [
  ["NEW", "New", "PREPARING", "Start preparing", "No new orders."], ["PREPARING", "Being prepared", "ON_THE_WAY", "Send to the room", "Nothing in the kitchen."], ["ON_THE_WAY", "On the way", "DELIVERED", "Delivered", "Nothing on its way."],
];
const FROM: Record<string, string> = { tv: " on the TV", ipad: " on the iPad", phone: " on a phone" };
const minutes = (ms: number) => { const m = Math.max(0, Math.round(ms / 60_000)); return m < 60 ? m + " min" : Math.floor(m / 60) + " h " + (m % 60) + " min"; };
const dishes = (o: Order) => o.lines.map((l) => (l.qty > 1 ? l.qty + " × " : "") + l.name).join(", ");

/** Rooms and devices → Room orders: what guests ordered from the TV, iPad or phone, from the kitchen to the bill. */
export default function Orders() {
  const { act, busy, version, said } = useAct(), { can } = useCmsAuth();
  const orders = usePoll<Order[]>("/api/ops/orders?v=" + version, 10_000);
  const phone = usePoll<{ on: boolean }>("/api/ops/orders/phone?v=" + version, 60_000);
  const [sound, setSound] = useState(false), [find, setFind] = useState(""), ctx = useRef<AudioContext | null>(null), known = useRef<number | null>(null);
  const newest = orders?.[0]?.number ?? 0;
  useEffect(() => {
    if (!orders) return;
    if (known.current !== null && newest > known.current && ctx.current) {
      const now = ctx.current.currentTime;
      for (const [i, hz] of [880, 1175].entries()) {
        const tone = ctx.current.createOscillator(), level = ctx.current.createGain();
        tone.frequency.value = hz; level.gain.setValueAtTime(0.2, now + i * 0.18); level.gain.exponentialRampToValueAtTime(0.001, now + i * 0.18 + 0.35);
        tone.connect(level).connect(ctx.current.destination); tone.start(now + i * 0.18); tone.stop(now + i * 0.18 + 0.4);
      }
    }
    known.current = Math.max(known.current ?? 0, newest);
  }, [orders, newest]);
  if (!orders) return <section className="panel"><div className="empty" role={orders === null ? "alert" : undefined}>{orders === null ? "Orders can’t be read right now." : "Loading…"}</div></section>;
  const move = (o: Order, state: State, ask?: string) => { if (!ask || confirm(ask)) void act("POST", `/api/ops/orders/${o.id}/state`, { state }); };
  const today = orders.filter((o) => o.state === "DELIVERED" && new Date(o.createdAt).toDateString() === new Date().toDateString());
  const took = today.map((o) => Date.parse(o.doneAt!) - Date.parse(o.createdAt)), late = orders.filter((o) => LANES.some(([l]) => l === o.state) && Date.parse(o.dueAt) < Date.now()).length;
  const closed = orders.filter((o) => (o.state === "DELIVERED" || o.state === "CANCELLED") && (!find.trim() || o.room === find.trim()));
  return <>
    <Said said={said} />
    <div className="kpis">
      {[["Delivered today", String(today.length)], ["Sales today", today[0] ? money(today.filter((o) => o.currency === today[0].currency).reduce((n, o) => n + o.totalCents, 0), today[0].currency) : "—"],
        ["Average time today", took.length ? minutes(took.reduce((a, b) => a + b, 0) / took.length) : "—"], ["Late now", String(late)]].map(([label, value]) => <div className="kpi" key={label} data-tone={label === "Late now" && late ? "bad" : undefined}><div className="kpi-label">{label}</div><div className="kpi-value">{value}</div></div>)}
    </div>
    <label className="cx-tick" style={{ marginBottom: 16 }}><input type="checkbox" checked={sound} onChange={(e) => { setSound(e.target.checked); ctx.current?.close(); ctx.current = e.target.checked ? new AudioContext() : null; }} /><span>Play a sound for new orders while this page is open</span></label>
    {phone && (can("config.manage")
      ? <div style={{ marginBottom: 16 }}><Tick label="Let guests order from their own phone" checked={phone.on} onChange={(on) => void act("PUT", "/api/ops/orders/phone", { on }, on ? "On. The room TVs show the code within a minute." : "Off. Phones can’t order any more.")}
          hint="The room TV shows a code under Dining. The guest scans it on the hotel Wi-Fi, then orders and sends requests from the phone for a day, or until check-out. The phone never shows the guest’s name or bill." /></div>
      : <p className={s.quiet}>Ordering from a guest’s phone is {phone.on ? "on" : "off"}.</p>)}
    <div className={s.lane}>{LANES.map(([state, title, next, button, empty]) => {
      const mine = orders.filter((o) => o.state === state).reverse();
      return <section key={state} aria-label={title}><h2>{title} ({mine.length})</h2>
        {!mine.length && <p className={s.quiet}>{empty}</p>}
        {mine.map((o) => { const over = Date.now() - Date.parse(o.dueAt); return <article key={o.id} className={s.order} data-late={over > 0 || undefined}>
          <div className={s.head}><strong>Room {o.room}</strong><span>Order {o.number}</span></div>
          <ul>{o.lines.map((l, i) => <li key={i}><b>{l.qty} ×</b>{l.name}</li>)}</ul>
          {o.note && <p className={s.note}>{o.note}</p>}
          <p className={s.quiet}>{money(o.totalCents, o.currency)}, ordered {minutes(Date.now() - Date.parse(o.createdAt))} ago{FROM[o.source] ?? ""}. {over > 0 ? <strong>{minutes(over)} late.</strong> : `Due in ${minutes(-over)}.`}</p>
          <div className="cx-buttons"><button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => move(o, next)}>{button}</button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void act("POST", `/api/ops/orders/${o.id}/print`, {}, `Order ${o.number} was printed again.`)}>Print</button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => move(o, "CANCELLED", `Cancel order ${o.number} for room ${o.room}? The guest sees it was cancelled and pays nothing.`)}>Cancel order</button></div>
        </article>; })}
      </section>; })}</div>
    <KitchenPrinters />
    <Till />
    <Panel title="Finished in the last 7 days" note={<>A delivered order goes on the room bill. If the property system refuses it, it waits under <Link href="/gateway/charges">Room charges</Link>.</>} action={<input className="input" type="search" aria-label="Room number" placeholder="Room number" value={find} onChange={(e) => setFind(e.target.value)} />}>
      <Table head={["Order", "Room", "Dishes", "Total", "Ordered", "Result"]} empty={find ? "No orders for this room." : "Nothing yet. Turn on ordering for a menu under Hotel menus."}>{closed.slice(0, 200).map((o) => <tr key={o.id} style={{ cursor: "default" }}>
        <td>{o.number}</td><td><strong>{o.room}</strong></td><td style={{ whiteSpace: "normal" }}>{dishes(o)}</td><td className="cx-num">{money(o.totalCents, o.currency)}</td><td>{when(o.createdAt)}</td>
        <td><span className={"status " + (o.state === "DELIVERED" ? "status-online" : "")}>{o.state === "DELIVERED" ? "Delivered in " + minutes(Date.parse(o.doneAt!) - Date.parse(o.createdAt)) : "Cancelled"}</span>{o.handledBy && <small className="cx-hint">{o.handledBy}</small>}</td></tr>)}</Table>
    </Panel>
  </>;
}
