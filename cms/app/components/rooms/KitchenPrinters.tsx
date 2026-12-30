"use client";

import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { Num, Open, Panel, Pick, Table, Text, Tick } from "../gateway/kit";
import Said from "../Said";
import { when } from "../wifi/shared";

type Printer = { id?: string; name: string; host: string; port: number; menus: string[]; columns: number };
type Listed = Printer & { id: string; fault: { why: string; waiting: number } | null; last: number | null };

/** Rooms and devices → Room orders: receipt printers that get every new order. */
export default function KitchenPrinters() {
  const { act, busy, version, said } = useAct(), { can } = useCmsAuth(), edit = can("content.manage");
  const data = usePoll<{ printers: Listed[]; menus: { id: string; name: string }[] }>("/api/ops/kitchen-printers?v=" + version, 10_000), [one, setOne] = useState<Printer | null>(null);
  const all = data?.printers ?? [], bare = ({ id, name, host, port, menus, columns }: Printer): Printer => ({ id, name, host, port, menus, columns });
  const save = async (list: Printer[], done: string) => { if (await act("PUT", "/api/ops/kitchen-printers", { printers: list.map(bare) }, done)) setOne(null); };
  return <>
    {!one && <Said said={said} />}
    <Panel title="Kitchen printers" note="Every new order prints by itself, and so does a cancellation." action={edit && <button type="button" className="btn btn-sm" disabled={!data} onClick={() => setOne({ name: "", host: "", port: 9100, menus: [], columns: 42 })}>Add printer</button>}>
      <Table head={["Name", "Address", "Prints", "Last ticket", "State"]} empty={data === null ? "Can’t be read right now." : data ? "No printers. Orders only show on this page." : "Loading…"}>{all.map((p) => <tr key={p.id}>
        <td>{edit ? <Open onClick={() => setOne(p)}>{p.name}</Open> : p.name}</td><td className="mono">{p.host}</td><td style={{ whiteSpace: "normal" }}>{p.menus.length ? p.menus.map((m) => data!.menus.find((x) => x.id === m)?.name ?? "Removed menu").join(", ") : "Every menu"}</td>
        <td>{p.last ? when(new Date(p.last).toISOString()) : "None since the server started"}</td>
        <td style={{ whiteSpace: "normal" }}>{p.fault ? <><span className="status status-offline">Not printing, {p.fault.waiting} waiting</span><small className="cx-hint">{p.fault.why}</small></> : p.last ? <span className="status status-online">Printing</span> : <span className="muted">Not used yet</span>}</td></tr>)}</Table></Panel>
    {one && <Drawer title={one.id ? "Edit printer" : "New printer"} onClose={() => setOne(null)}><Said said={said} /><div className="form-grid">
      <Text label="Name" wide value={one.name} placeholder="Hot kitchen" onChange={(name) => setOne({ ...one, name: name.slice(0, 40) })} />
      <Text label="Address" mono value={one.host} placeholder="10.10.40.30" hint="Give it a fixed address under Networks, Addresses." onChange={(host) => setOne({ ...one, host: host.trim() })} />
      <Num label="Port" value={one.port} min={9100} max={9109} onChange={(port) => setOne({ ...one, port })} />
      <Pick label="Paper" wide value={String(one.columns)} options={[["42", "80 mm"], ["48", "80 mm, small letters"], ["32", "58 mm"]]} hint="If lines break in the wrong place on a test, choose the other 80 mm." onChange={(v) => setOne({ ...one, columns: Number(v) })} />
      <fieldset className="span-2 cx-plain"><legend className="cx-label">Prints</legend>
        <Tick label="Every menu" checked={!one.menus.length} onChange={(on) => setOne({ ...one, menus: on ? [] : (data?.menus ?? []).slice(0, 1).map((m) => m.id) })} />
        {one.menus.length > 0 && data?.menus.map((m) => <Tick key={m.id} label={m.name} checked={one.menus.includes(m.id)} onChange={(on) => setOne({ ...one, menus: on ? [...one.menus, m.id] : one.menus.filter((x) => x !== m.id) })} />)}</fieldset></div>
      <p className="cx-hint">Works with receipt printers that have a network port and understand ESC/POS. Letters without accents are printed, and other alphabets show as question marks.</p>
      <div className="cx-actions">{one.id && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => { if (confirm(`Remove “${one.name}”? New orders no longer print there.`)) void save(all.filter((p) => p.id !== one.id), "Removed."); }}>Remove</button>}
        <button type="button" className="btn" disabled={busy || !one.name.trim() || !one.host} onClick={() => void act("POST", "/api/ops/kitchen-printers/test", bare(one), "A test was printed.")}>Print a test</button>
        <button type="button" className="btn btn-primary" disabled={busy || !one.name.trim() || !one.host} onClick={() => void save(one.id ? all.map((p) => (p.id === one.id ? one : p)) : [...all, one], "Saved.")}>Save</button></div></Drawer>}
  </>;
}
