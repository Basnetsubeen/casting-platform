"use client";

import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import Drawer from "../Drawer";
import { Num, Open, Panel, Table, Text } from "../gateway/kit";
import Said from "../Said";
import { usePoll } from "./bits";

export type Asset = { id: string; name: string; quantity: number; place: string; serials: string; supplier: string; warrantyUntil: string | null; supportUntil: string | null; note: string; settledAt: string | null; ending: { what: string; until: string; days: number } | null };
export const date = (d: string | null) => (d ? new Date(d + "T12:00:00").toLocaleDateString(undefined, { dateStyle: "medium" }) : "—");
const EMPTY = { name: "", quantity: 1, place: "", serials: "", supplier: "", warrantyUntil: null, supportUntil: null, note: "" };

/** System → Equipment → Warranties: what the hotel bought, and until when it is repaired for free. */
export default function Assets() {
  const { act, busy, version, said } = useAct();
  const rows = usePoll<Asset[]>("/api/ops/assets?v=" + version, 120_000), [one, setOne] = useState<Partial<Asset> & typeof EMPTY | null>(null);
  const save = async () => { const { id, name, quantity, place, serials, supplier, warrantyUntil, supportUntil, note } = one!; if (await act(id ? "PUT" : "POST", "/api/ops/assets" + (id ? "/" + id : ""), { name, quantity, place, serials, supplier, warrantyUntil, supportUntil, note }, "Saved.")) setOne(null); };
  const state = (a: Asset) => !a.ending ? <span className="status status-online">Nothing due</span> : a.settledAt ? <span className="status">Arranged</span> : <span className={"status " + (a.ending.days < 0 ? "status-offline" : "status-degraded")}>{a.ending.days < 0 ? "Ended" : `${a.ending.days} days left`}</span>;
  const day = (label: string, k: "warrantyUntil" | "supportUntil", hint: string) => <label className="field"><span>{label}</span><input className="input" type="date" value={one![k] ?? ""} onChange={(e) => setOne({ ...one!, [k]: e.target.value || null })} /><small className="cx-hint">{hint}</small></label>;
  return <>
    {!one && <Said said={said} />}
    <Panel title="Equipment and warranties" note="A reminder appears under Review, and in alert emails, 60 days before a date." action={<button type="button" className="btn btn-sm" onClick={() => setOne(EMPTY)}>Add equipment</button>}>
      <Table head={["Equipment", "How many", "Where", "Supplier", "Warranty until", "Support until", "State"]} empty={rows === null ? "Can’t be read right now." : rows ? "Nothing here yet. Add one line for each model you bought." : "Loading…"}>
        {(rows ?? []).map((a) => <tr key={a.id} onClick={() => setOne(a as typeof one)}><td><Open onClick={() => setOne(a as typeof one)}>{a.name}</Open></td><td className="cx-num">{a.quantity}</td><td>{a.place || "—"}</td><td style={{ whiteSpace: "normal" }}>{a.supplier || "—"}</td><td>{date(a.warrantyUntil)}</td><td>{date(a.supportUntil)}</td><td>{state(a)}</td></tr>)}</Table></Panel>
    {one && <Drawer title={one.id ? "Edit equipment" : "Add equipment"} onClose={() => setOne(null)}><Said said={said} /><div className="form-grid">
      <Text label="Equipment" wide value={one.name} onChange={(name) => setOne({ ...one, name: name.slice(0, 80) })} placeholder="Room TVs, 43 inch" />
      <Num label="How many" min={1} max={100000} value={one.quantity} onChange={(quantity) => setOne({ ...one, quantity })} /><Text label="Where" value={one.place} onChange={(place) => setOne({ ...one, place: place.slice(0, 80) })} placeholder="Floors 2 to 9" />
      {day("Warranty until", "warrantyUntil", "The last day it is repaired for free.")}{day("Maker’s support until", "supportUntil", "The last day it gets security updates.")}
      <Text label="Supplier" wide value={one.supplier} onChange={(supplier) => setOne({ ...one, supplier: supplier.slice(0, 200) })} hint="Who to call, and the order or contract number." />
      <label className="field span-2"><span>Serial numbers</span><textarea className="input" rows={3} maxLength={4000} value={one.serials} onChange={(e) => setOne({ ...one, serials: e.target.value })} /></label>
      <Text label="Note" wide value={one.note} onChange={(note) => setOne({ ...one, note: note.slice(0, 500) })} /></div>
      <div className="cx-actions">{one.id && <button type="button" className="btn btn-danger" disabled={busy} onClick={async () => { if (confirm(`Remove “${one.name}”?`) && await act("DELETE", "/api/ops/assets/" + one.id, undefined, "Removed.")) setOne(null); }}>Remove</button>}<span className="cx-grow" />
        <button type="button" className="btn btn-primary" disabled={busy || !one.name.trim() || !(one.quantity >= 1)} onClick={() => void save()}>Save</button></div></Drawer>}
  </>;
}
