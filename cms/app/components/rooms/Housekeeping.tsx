"use client";

import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import { usePoll } from "../console/bits";
import RoomWall from "../console/RoomWall";
import Drawer from "../Drawer";
import { Panel, Pick, Table, Text } from "../gateway/kit";
import Said from "../Said";
import { when } from "../wifi/shared";

type State = "CLEAN" | "INSPECTED" | "DIRTY";
type Data = { people: { id: string; name: string }[]; rooms: { room: string; occupied: boolean; leaves: boolean; state: State | null; at: string | null; by: string | null; refill: number }[] };
const SAYS: Record<State, string> = { DIRTY: "To be cleaned", CLEAN: "Clean", INSPECTED: "Inspected" }, STATES = Object.entries(SAYS) as [State, string][];

const onWall = (r: Data["rooms"][number]) => ({ id: r.room, room: r.room, state: r.state === "DIRTY" ? "warn" as const : r.state ? "ok" as const : "none" as const, text: `${r.state ? SAYS[r.state] : "Not marked yet"}, ${r.leaves ? "leaves today" : r.occupied ? "staying" : "empty"}` });

/** Rooms and devices → Rooms → Housekeeping: which rooms are clean, and who may say so on the room’s TV. */
export default function Housekeeping() {
  const { act, busy, version, said } = useAct();
  const data = usePoll<Data>("/api/ops/housekeeping?v=" + version, 15_000);
  const [only, setOnly] = useState(""), [codes, setCodes] = useState(false), [name, setName] = useState(""), [pin, setPin] = useState("");
  if (!data) return <section className="panel"><div className="empty" role={data === null ? "alert" : undefined}>{data === null ? "Housekeeping can’t be read right now." : "Loading…"}</div></section>;
  const n = (s: State | null) => data.rooms.filter((r) => r.state === s).length;
  const rooms = data.rooms.filter((r) => !only || (only === "none" ? !r.state : r.state === only));
  const add = async () => { if (await act("POST", "/api/ops/housekeepers", { name, pin }, `${name} can now use “Hotel staff” on the room TVs.`)) { setName(""); setPin(""); } };
  return <>
    {!codes && <Said said={said} />}
    <Panel title="Rooms" note="A room is to be cleaned again when its guest leaves, and each morning of a stay." action={<div className="cx-buttons" style={{ alignItems: "end" }}><button type="button" className="btn" onClick={() => setCodes(true)}>Staff codes ({data.people.length})</button><Pick label="Show" value={only} none={`All rooms (${data.rooms.length})`} onChange={setOnly} options={[...STATES.map(([s, t]): [string, string] => [s, `${t} (${n(s)})`]), ["none", `Not marked yet (${n(null)})`]]} /></div>}>
      {!!data.rooms.length && <RoomWall names={{ ok: "Clean", warn: "To be cleaned", none: "Not marked yet" }} empty="" plain={null} open={(room) => { setOnly(""); requestAnimationFrame(() => document.getElementById("hk-" + room)?.scrollIntoView({ block: "center" })); }}
        {...{ all: data.rooms.map(onWall), rooms: rooms.map(onWall) }} />}
      <Table head={["Room", "Guest", "Cleaning", "Minibar", ""]} empty="No rooms here.">{rooms.map((r) => <tr key={r.room} id={"hk-" + r.room} style={{ cursor: "default" }}><td><strong>{r.room}</strong></td>
        <td>{r.leaves ? "Leaves today" : r.occupied ? "Staying" : "Empty"}</td>
        <td>{r.state ? SAYS[r.state] : "Not marked yet"}{r.at && <><br /><small className="cx-hint">{r.by}, {when(r.at)}</small></>}</td><td>{r.refill ? "To refill" : ""}</td>
        <td><div className="cx-buttons">{STATES.filter(([s]) => s !== r.state).map(([s, t]) => <button key={s} type="button" className="btn btn-sm" aria-label={`${t}: room ${r.room}`} disabled={busy}
          onClick={() => void act("POST", `/api/ops/housekeeping/${encodeURIComponent(r.room)}`, { state: s }, `Room ${r.room}: ${t.toLowerCase()}.`)}>{t}</button>)}</div></td></tr>)}</Table></Panel>
    {codes && <Drawer title="Staff codes for the room TV" onClose={() => setCodes(false)}><Said said={said} />
      <p className="cx-hint" style={{ marginBottom: 16 }}>On the TV: Guest services, then Hotel staff. They can mark the room, record the minibar and test the TV’s connection. Give each person their own code.</p>
      <Table head={["Name", ""]} empty="Nobody yet, so “Hotel staff” doesn’t show on the TVs.">{data.people.map((p) => <tr key={p.id} style={{ cursor: "default" }}><td><strong>{p.name}</strong></td>
        <td><button type="button" className="btn btn-sm btn-danger" aria-label={`Remove ${p.name}`} disabled={busy} onClick={() => { if (confirm(`Remove ${p.name}? Their code stops working at once.`)) void act("DELETE", `/api/ops/housekeepers/${p.id}`, undefined, `${p.name} is removed.`); }}>Remove</button></td></tr>)}</Table>
      <form style={{ marginTop: 24 }} onSubmit={(e) => { e.preventDefault(); void add(); }}><div className="form-grid">
        <Text label="Name" value={name} onChange={(v) => setName(v.slice(0, 40))} />
        <label className="field"><span>Code of 6 digits</span><input className="input" type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} /></label></div>
        <div className="cx-actions"><span className="cx-grow" /><button className="btn btn-primary" disabled={busy || !name.trim() || pin.length !== 6}>Add</button></div></form></Drawer>}
  </>;
}
