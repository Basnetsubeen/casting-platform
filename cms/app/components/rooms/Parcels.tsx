"use client";

import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { Open, Panel, Pick, Table, Text, when } from "../gateway/kit";
import Said from "../Said";

type Kind = "parcel" | "found";
type Item = { id: string; kind: Kind; what: string; shelf: string; foundAt: string; label: string; room: string | null; guest: string | null; left: boolean; maybe: string[]; keepUntil: string | null; at: string; by: string; done: { at: string; by: string; outcome: string; note: string } | null };
type Draft = { id?: string; kind: Kind; what: string; shelf: string; foundAt: string; label: string; room: string; keepUntil: string };
const DONE: [string, string][] = [["collected", "Collected by the owner"], ["sent", "Sent to the owner"], ["given", "Given away or to the police"], ["discarded", "Thrown away"], ["mistake", "Recorded by mistake"]];
const dateIn = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const dateName = (day: string) => new Date(day + "T12:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const daysSince = (at: string) => { const n = Math.floor((Date.now() - +new Date(at)) / 86_400_000); return n < 1 ? "Today" : n === 1 ? "1 day" : n + " days"; };

/** Rooms and devices → Guests and rooms → Parcels and lost property. */
export default function Parcels() {
  const { act, busy, version, said } = useAct();
  const all = usePoll<Item[]>("/api/ops/kept?v=" + version, 30_000);
  const [one, setOne] = useState<Draft | null>(null), [over, setOver] = useState<{ item: Item; outcome: string; note: string } | null>(null), [find, setFind] = useState("");
  const wanted = find.trim().toLowerCase(), rows = (all ?? []).filter((r) => !wanted || [r.what, r.label, r.guest, r.room, r.foundAt, r.shelf, r.done?.note].some((x) => x?.toLowerCase().includes(wanted)));
  const waiting = (kind: Kind) => rows.filter((r) => r.kind === kind && !r.done), handed = rows.filter((r) => r.done), today = dateIn(0);
  const empty = (words: string) => (all === null ? "Can’t be read right now." : !all ? "Loading…" : wanted ? "Nothing matches." : words);
  const start = (kind: Kind) => setOne({ kind, what: kind === "parcel" ? "Parcel" : "", shelf: "", foundAt: "", label: "", room: "", keepUntil: kind === "found" ? dateIn(90) : "" });
  const edit = (r: Item, room = r.room ?? "") => setOne({ id: r.id, kind: r.kind, what: r.what, shelf: r.shelf, foundAt: r.foundAt, label: r.label, room, keepUntil: r.keepUntil ?? "" });
  const save = async () => { const { id, room, keepUntil, ...rest } = one!; if (await act(id ? "PUT" : "POST", "/api/ops/kept" + (id ? "/" + id : ""), { ...rest, ...(room.trim() && { room: room.trim() }), ...(keepUntil && { keepUntil }) }, "Saved.")) setOne(null); };
  const hand = (r: Item) => <button type="button" className="btn btn-sm" disabled={busy} aria-label={`Hand over ${r.what}`} onClick={() => setOver({ item: r, outcome: "collected", note: "" })}>Hand over</button>;
  const name = (r: Item) => <Open onClick={() => edit(r)}>{r.what}</Open>;
  return <>
    {!one && !over && <Said said={said} />}
    <Panel title="Parcels waiting" note="The guest is told on their TV, and again on the last day." action={<button type="button" className="btn btn-sm" onClick={() => start("parcel")}>Add parcel</button>}>
      <div className="cx-pad"><Text label="Find" value={find} onChange={setFind} placeholder="Name, room or thing" /></div>
      <Table head={["What", "For", "Kept at", "Here for", ""]} empty={empty("No parcels waiting.")}>{waiting("parcel").map((r) => <tr key={r.id} style={{ cursor: "default" }}>
        <td>{name(r)}</td>
        <td style={{ whiteSpace: "normal" }}>{r.room ? <strong>Room {r.room}</strong> : r.label}{r.room && (r.guest || r.label) && <small className="cx-hint">{r.guest || r.label}</small>}{r.left && <small className="cx-hint">Has checked out</small>}
          {r.maybe.length > 0 && <span className="cx-buttons"><small className="cx-hint">Same last name:</small>{r.maybe.map((n) => <button key={n} type="button" className="btn btn-sm" onClick={() => edit(r, n)}>Room {n}</button>)}</span>}</td>
        <td>{r.shelf || "–"}</td><td>{daysSince(r.at)}</td><td>{hand(r)}</td></tr>)}</Table></Panel>
    <Panel title="Found in the hotel" note="Guests are not told automatically. Ask who it belongs to first." action={<button type="button" className="btn btn-sm" onClick={() => start("found")}>Add found item</button>}>
      <Table head={["What", "Found", "Kept at", "Keep until", ""]} empty={empty("Nothing found is waiting.")}>{waiting("found").map((r) => <tr key={r.id} style={{ cursor: "default" }}>
        <td>{name(r)}</td><td style={{ whiteSpace: "normal" }}>{[r.room && "Room " + r.room, r.foundAt].filter(Boolean).join(", ")}<small className="cx-hint">{when(+new Date(r.at))}{r.label && ", maybe " + r.label}</small></td><td>{r.shelf || "–"}</td>
        <td>{!r.keepUntil ? "No date" : r.keepUntil < today ? <span className="status status-warning">Date has passed</span> : dateName(r.keepUntil)}</td><td>{hand(r)}</td></tr>)}</Table></Panel>
    <Panel title="Handed over" note="Kept for 180 days, then deleted.">
      <Table head={["What", "For or found", "What happened", "When", "By"]} empty={empty("Nothing handed over yet.")}>{handed.map((r) => <tr key={r.id} style={{ cursor: "default" }}>
        <td>{r.what}</td><td style={{ whiteSpace: "normal" }}>{[r.room && "Room " + r.room, r.label, r.foundAt].filter(Boolean).join(", ")}</td><td style={{ whiteSpace: "normal" }}>{DONE.find(([k]) => k === r.done!.outcome)?.[1]}{r.done!.note && <small className="cx-hint">{r.done!.note}</small>}</td><td>{when(+new Date(r.done!.at))}</td><td>{r.done!.by}</td></tr>)}</Table></Panel>

    {one && <Drawer title={(one.id ? "Edit " : "Add ") + (one.kind === "parcel" ? "parcel" : "found item")} onClose={() => setOne(null)}><Said said={said} /><div className="form-grid">
      <Text label="What" wide required value={one.what} onChange={(what) => setOne({ ...one, what: what.slice(0, 120) })} placeholder={one.kind === "parcel" ? "Parcel" : "Black umbrella"} />
      <Text label={one.kind === "parcel" ? "Room" : "Room it was found in"} value={one.room} onChange={(room) => setOne({ ...one, room })} hint={one.kind === "parcel" ? "The guest there is told at once." : "The guest there is not told."} />
      {one.kind === "found" ? <Text label="Place" value={one.foundAt} onChange={(foundAt) => setOne({ ...one, foundAt: foundAt.slice(0, 80) })} placeholder="Pool, under the bed" /> : <Text label="Name on it" value={one.label} onChange={(label) => setOne({ ...one, label: label.slice(0, 80) })} hint="For a guest who arrives later." />}
      <Text label="Kept at" value={one.shelf} onChange={(shelf) => setOne({ ...one, shelf: shelf.slice(0, 60) })} placeholder="Shelf 3" />
      {one.kind === "found" && <><label className="field"><span>Keep until</span><input className="input" type="date" value={one.keepUntil} onChange={(e) => setOne({ ...one, keepUntil: e.target.value })} /><small className="cx-hint">How long depends on local law.</small></label>
        <Text label="Who may own it" wide value={one.label} onChange={(label) => setOne({ ...one, label: label.slice(0, 80) })} /></>}</div>
      <div className="cx-actions"><span className="cx-grow" /><button type="button" className="btn btn-primary" disabled={busy || !one.what.trim() || !(one.room.trim() || (one.kind === "parcel" ? one.label : one.foundAt).trim())} onClick={() => void save()}>Save</button></div></Drawer>}
    {over && <Drawer title={"Hand over " + over.item.what} onClose={() => setOver(null)}><Said said={said} /><div className="form-grid">
      <Pick label="What happened" wide value={over.outcome} options={DONE} onChange={(outcome) => setOver({ ...over, outcome })} />
      <Text label="Note" wide value={over.note} onChange={(note) => setOver({ ...over, note: note.slice(0, 200) })} placeholder="Who took it, or the tracking number" hint="Don’t copy an ID card number here." /></div>
      <div className="cx-actions"><span className="cx-grow" /><button type="button" className="btn btn-primary" disabled={busy} onClick={async () => { if (await act("POST", `/api/ops/kept/${over.item.id}/done`, { outcome: over.outcome, note: over.note }, "Recorded.")) setOver(null); }}>Save</button></div></Drawer>}
  </>;
}
