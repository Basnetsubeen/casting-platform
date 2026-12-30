"use client";

import Link from "next/link";
import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import { usePoll } from "../console/bits";
import { Panel, Pick, Table } from "../gateway/kit";
import Said from "../Said";
import { money, when } from "../wifi/shared";

type Data = { currency: string; menus: { name: string; items: { id: string; name: string; priceCents: number }[] }[]; rooms: string[]; refill: { room: string; since: string; until: string; items: { name: string; qty: number }[] }[] };

/** Rooms and devices → Orders and bills → Minibar: what to refill, and what housekeeping found missing. */
export default function Minibar() {
  const { act, busy, version, said } = useAct();
  const data = usePoll<Data>("/api/ops/minibar?v=" + version, 30_000);
  const [room, setRoom] = useState(""), [taken, setTaken] = useState<Record<string, number>>({});
  if (!data) return <section className="panel"><div className="empty" role={data === null ? "alert" : undefined}>{data === null ? "The minibar can’t be read right now." : "Loading…"}</div></section>;
  const items = data.menus.flatMap((m) => m.items), lines = items.filter((i) => taken[i.id]).map((i) => ({ id: i.id, qty: taken[i.id] }));
  const total = items.reduce((n, i) => n + (taken[i.id] ?? 0) * i.priceCents, 0);
  const load = new Map<string, number>();
  for (const r of data.refill) for (const i of r.items) load.set(i.name, (load.get(i.name) ?? 0) + i.qty);
  const save = async () => { if (await act("POST", "/api/ops/minibar", { room, lines }, `Saved. ${money(total, data.currency)} goes on the bill of room ${room}.`)) { setTaken({}); setRoom(""); } };
  return <>
    <Said said={said} />
    {!items.length && <p className="notice" role="status">No minibar list yet. Under <Link href="/iptv/menus">Hotel menus</Link>, add a menu, mark it as the minibar and give its items prices.</p>}
    <Panel title={`To refill (${data.refill.length})`} note={load.size ? "Take along: " + [...load].map(([name, n]) => `${n} × ${name}`).join(", ") + "." : "What guests took goes on the bill at once and is listed here."}>
      <Table head={["Room", "Put back", "Since", ""]} empty="Every minibar is full.">{data.refill.map((r) => <tr key={r.room} style={{ cursor: "default" }}><td><strong>{r.room}</strong></td><td style={{ whiteSpace: "normal" }}>{r.items.map((i) => `${i.qty} × ${i.name}`).join(", ")}</td><td>{when(r.since)}</td>
        <td><button type="button" className="btn btn-sm" disabled={busy} onClick={() => void act("POST", `/api/ops/minibar/${encodeURIComponent(r.room)}/refilled`, { until: r.until }, `Room ${r.room} is refilled.`)}>Refilled</button></td></tr>)}</Table></Panel>
    {items.length > 0 && <Panel title="Record what is missing" note="For housekeeping. If the guest has already left, the charge waits under Room charges."><form className="cx-pad" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="form-grid"><Pick label="Room" value={room} none="Choose a room" onChange={setRoom} options={data.rooms.map((r) => [r, r])} />
        {items.map((i) => <label key={i.id} className="field"><span>{i.name}, {money(i.priceCents, data.currency)}</span><input className="input" type="number" min={0} max={20} value={taken[i.id] ?? 0} onChange={(e) => setTaken({ ...taken, [i.id]: Math.min(20, Math.max(0, Math.round(Number(e.target.value) || 0))) })} /></label>)}</div>
      <div className="cx-actions"><span className="cx-grow" /><button className="btn btn-primary" disabled={busy || !room || !lines.length}>Put {money(total, data.currency)} on the bill</button></div></form></Panel>}
  </>;
}
