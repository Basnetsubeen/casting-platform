"use client";

import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import { clock } from "../../lib/local-time";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { Num, Open, Panel, Pick, Table, Text, Tick } from "../gateway/kit";
import Said from "../Said";

type Offer = { id?: string; name: string; about: string; minutes: number; opens: number; closes: number; days: number[]; places: number; most: number; ahead: number; notice: number; isActive: boolean; booked?: number };
type Row = { id: string; bookableId: string; what: string; at: string; day: string; time: string; minutes: number; people: number; room: string | null; guest: string | null; left: boolean; label: string; source: string };
type Day = { day: string; times: { at: string; time: string; left: number }[] };
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ALL = [0, 1, 2, 3, 4, 5, 6], FROM: Record<string, string> = { tv: "Room TV", ipad: "Room iPad", phone: "Guest’s phone", staff: "Front desk" };
const IDEAS: Offer[] = [
  { name: "Massage", about: "One hour in the spa, on level 1. Please come ten minutes early.", minutes: 60, opens: 600, closes: 1200, days: ALL, places: 2, most: 2, ahead: 7, notice: 120, isActive: true },
  { name: "Table for dinner", about: "In the restaurant. The table is yours for two hours.", minutes: 120, opens: 1080, closes: 1320, days: ALL, places: 40, most: 8, ahead: 14, notice: 60, isActive: true },
  { name: "Tennis court", about: "Rackets are at the front desk.", minutes: 60, opens: 480, closes: 1200, days: ALL, places: 4, most: 4, ahead: 7, notice: 30, isActive: true },
];
const dayName = (day: string) => new Date(day + "T12:00").toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
const minutesOf = (v: string) => { const [h, m] = v.split(":").map(Number); return (h || 0) * 60 + (m || 0); };
const daysOf = (d: number[]) => (d.length === 7 ? "Every day" : [...d].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((x) => DAYS[x].slice(0, 3)).join(", "));

const peopleOf = (n: number) => n + (n === 1 ? " person" : " people");

/** Rooms and devices → Orders and bills → Bookings: who comes when, and what guests can book. */
export default function Bookings() {
  const { act, busy, version, said } = useAct();
  const offers = usePoll<Offer[]>("/api/ops/bookables?v=" + version, 60_000), rows = usePoll<Row[]>("/api/ops/bookings?v=" + version, 30_000);
  const [only, setOnly] = useState(""), [one, setOne] = useState<Offer | null>(null), [adding, setAdding] = useState<{ bookableId: string; day: string; at: string; people: number; room: string; label: string } | null>(null);
  const shown = (rows ?? []).filter((r) => !only || r.bookableId === only), ideas = IDEAS.filter((i) => offers && !offers.some((o) => o.name === i.name)), by = new Map<string, Row[]>();
  for (const r of shown) by.set(r.day, [...by.get(r.day) ?? [], r]);
  const save = async () => { const { id, booked: _, ...body } = one!; if (await act(id ? "PUT" : "POST", "/api/ops/bookables" + (id ? "/" + id : ""), body, "Saved.")) setOne(null); };
  const book = async () => { const a = adding!; if (await act("POST", "/api/ops/bookings", { bookableId: a.bookableId, at: a.at, people: a.people, label: a.label, ...(a.room.trim() && { room: a.room.trim() }) }, "Booked.")) setAdding(null); };
  return <>
    {!one && !adding && <Said said={said} />}
    <Panel title="Coming up" note="From today. Guests get a reminder on their TV an hour before." action={<button type="button" className="btn btn-sm" disabled={!offers?.length} onClick={() => setAdding({ bookableId: only || offers![0].id!, day: "", at: "", people: 1, room: "", label: "" })}>Add booking</button>}>
      {(offers?.length ?? 0) > 1 && <div className="cx-pad"><Pick label="Show" value={only} none="Everything" options={offers!.map((o) => [o.id!, o.name])} onChange={setOnly} /></div>}
      <Table head={["Time", "What", "People", "For", "Booked on", ""]} empty={rows === null ? "Can’t be read right now." : !rows ? "Loading…" : "No bookings yet."}>{[...by].flatMap(([day, list]) => [
        <tr key={day} style={{ cursor: "default" }}><th colSpan={6} scope="rowgroup" style={{ textAlign: "left" }}>{dayName(day)}, {peopleOf(list.reduce((n, r) => n + r.people, 0))}</th></tr>,
        ...list.map((r) => <tr key={r.id} style={{ cursor: "default" }}><td className="cx-num">{r.time}</td><td>{r.what}</td><td className="cx-num">{r.people}</td>
          <td style={{ whiteSpace: "normal" }}>{r.room ? <strong>Room {r.room}</strong> : r.label}{r.room && (r.guest || r.label) && <small className="cx-hint">{[r.guest, r.label].filter(Boolean).join(", ")}</small>}{r.left && <small className="cx-hint">Has checked out</small>}</td>
          <td>{FROM[r.source] ?? r.source}</td><td><button type="button" className="btn btn-sm" disabled={busy} aria-label={`Cancel ${r.what}, ${r.time}`} onClick={() => { if (confirm(`Cancel ${r.what} at ${r.time}?${r.room && !r.left ? " The guest is told on their TV." : ""}`)) void act("DELETE", "/api/ops/bookings/" + r.id, undefined, "Cancelled."); }}>Cancel</button></td></tr>)])}</Table></Panel>
    <Panel title="What guests can book" note="On the room TV under Guest services, on the room iPad, and on their own phone where that is on." action={<button type="button" className="btn btn-sm" onClick={() => setOne({ ...IDEAS[0], name: "", about: "" })}>Add</button>}>
      <Table head={["Name", "When", "Takes", "People at once", "Booked", "State"]} empty={offers === null ? "Can’t be read right now." : !offers ? "Loading…" : "Nothing yet. Guests see no bookings until you add something."}>{(offers ?? []).map((o) => <tr key={o.id} className={o.isActive ? undefined : "cx-off"} onClick={() => setOne(o)}>
        <td><Open onClick={() => setOne(o)}>{o.name}</Open></td><td>{daysOf(o.days)}, {clock(o.opens)} to {clock(o.closes % 1440)}</td><td>{o.minutes} min</td><td className="cx-num">{o.places}</td><td className="cx-num">{o.booked}</td><td><span className={"status " + (o.isActive ? "status-online" : "")}>{o.isActive ? "On" : "Off"}</span></td></tr>)}</Table>
      {ideas.length > 0 && <div className="cx-pad cx-buttons"><span className="cx-hint">Start from:</span>{ideas.map((i) => <button key={i.name} type="button" className="btn btn-sm" onClick={() => setOne(i)}>{i.name}</button>)}</div>}</Panel>

    {one && <Drawer title={one.id ? "Edit " + one.name : "Something to book"} onClose={() => setOne(null)}><Said said={said} /><div className="form-grid">
      <Text label="Name" wide value={one.name} onChange={(name) => setOne({ ...one, name: name.slice(0, 60) })} placeholder="Massage" />
      <label className="field span-2"><span>What the guest should know</span><textarea className="input" rows={3} maxLength={300} value={one.about} onChange={(e) => setOne({ ...one, about: e.target.value })} /><small className="cx-hint">Where it is and what it costs. Nothing is put on the room bill by itself.</small></label>
      <label className="field"><span>Opens</span><input className="input" type="time" required value={clock(one.opens)} onChange={(e) => setOne({ ...one, opens: minutesOf(e.target.value) })} /></label>
      <label className="field"><span>Closes</span><input className="input" type="time" required value={clock(one.closes % 1440)} onChange={(e) => setOne({ ...one, closes: minutesOf(e.target.value) || 1440 })} /><small className="cx-hint">The last booking ends by then.</small></label>
      <Num label="One booking takes, in minutes" min={5} max={720} value={one.minutes} onChange={(minutes) => setOne({ ...one, minutes })} />
      <Num label="People at the same time" min={1} max={500} value={one.places} onChange={(places) => setOne({ ...one, places })} hint="Over all rooms together." />
      <Num label="People in one booking" min={1} max={50} value={one.most} onChange={(most) => setOne({ ...one, most })} />
      <Num label="Days ahead" min={0} max={60} value={one.ahead} onChange={(ahead) => setOne({ ...one, ahead })} />
      <Num label="At least this many minutes before" min={0} max={10080} value={one.notice} onChange={(notice) => setOne({ ...one, notice })} hint="Staff can still book later than that." /></div>
      <fieldset className="cx-plain" style={{ margin: "16px 0" }}><legend>Days</legend><div className="cx-buttons">{[1, 2, 3, 4, 5, 6, 0].map((d) => <label key={d} className="cx-tick"><input type="checkbox" checked={one.days.includes(d)} onChange={(e) => setOne({ ...one, days: e.target.checked ? [...one.days, d] : one.days.filter((x) => x !== d) })} /><span>{DAYS[d]}</span></label>)}</div></fieldset>
      <Tick label="Guests can book this" checked={one.isActive} onChange={(isActive) => setOne({ ...one, isActive })} />
      <div className="cx-actions">{one.id && <button type="button" className="btn btn-danger" disabled={busy} onClick={async () => { if (confirm(`Delete “${one.name}”?`) && await act("DELETE", "/api/ops/bookables/" + one.id, undefined, "Deleted.")) setOne(null); }}>Delete</button>}<span className="cx-grow" />
        <button type="button" className="btn btn-primary" disabled={busy || !one.name.trim() || !one.days.length} onClick={() => void save()}>Save</button></div></Drawer>}
    {adding && <Drawer title="Add booking" onClose={() => setAdding(null)}><Said said={said} /><div className="form-grid">
      <Pick label="What" wide value={adding.bookableId} options={offers!.map((o) => [o.id!, o.name])} onChange={(bookableId) => setAdding({ ...adding, bookableId, day: "", at: "" })} />
      <When key={adding.bookableId + version} value={adding} onChange={(v) => setAdding({ ...adding, ...v })} />
      <Num label="People" min={1} max={500} value={adding.people} onChange={(people) => setAdding({ ...adding, people })} />
      <Text label="Room" value={adding.room} onChange={(room) => setAdding({ ...adding, room })} hint="Leave empty for someone who isn’t staying here." />
      <Text label="Note" wide value={adding.label} onChange={(label) => setAdding({ ...adding, label: label.slice(0, 60) })} placeholder="Private party" hint="Guests never see it." /></div>
      <div className="cx-actions"><span className="cx-grow" /><button type="button" className="btn btn-primary" disabled={busy || !adding.at || !(adding.room.trim() || adding.label.trim())} onClick={() => void book()}>Book</button></div></Drawer>}
  </>;
}

/** Only the times that still have room. */
function When({ value, onChange }: { value: { bookableId: string; day: string; at: string }; onChange: (v: { day?: string; at: string }) => void }) {
  const days = usePoll<Day[]>(`/api/ops/bookables/${encodeURIComponent(value.bookableId)}/times`, 30_000), day = days?.find((d) => d.day === value.day);
  return <>
    <Pick label="Day" value={value.day} none={days === null ? "Can’t be read right now" : !days ? "Loading…" : days.length ? "Choose a day" : "Nothing is free"} options={(days ?? []).map((d) => [d.day, dayName(d.day)])} onChange={(d) => onChange({ day: d, at: "" })} />
    <Pick label="Time" value={value.at} none="Choose a time" options={(day?.times ?? []).map((x) => [x.at, `${x.time}, ${x.left} free`])} onChange={(at) => onChange({ at })} />
  </>;
}
