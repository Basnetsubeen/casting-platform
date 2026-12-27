"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { defaultPool, DHCP_OPTIONS, networksOf, readReserved, settingsOf, SUBNET, type Pool } from "../../lib/gateway";
import { useGateway } from "./GatewayProvider";
import { Editor, List, Num, Open, Panel, Pick, Table, Text, Tick, useEditing, WithPlan } from "./kit";

const hours = (s: number) => s % 86400 === 0 ? s / 86400 + (s === 86400 ? " day" : " days") : s % 3600 === 0 ? s / 3600 + (s === 3600 ? " hour" : " hours") : Math.round(s / 60) + " min";
const LEASES: [string, string][] = [["3600", "1 hour"], ["14400", "4 hours"], ["43200", "12 hours"], ["86400", "1 day"], ["259200", "3 days"], ["604800", "7 days"]];

export default function Dhcp() {
  return <WithPlan>{() => <Scopes />}</WithPlan>;
}
function Scopes() {
  const { plan, update } = useGateway();
  const edit = useEditing<string>();
  const nets = networksOf(plan!).filter((n) => n.role !== "PMS");
  const n = nets.find((v) => v.id === edit.key), pool = n?.settings.pool;
  const set = (change: (p: Pool) => void) => update((d) => change(settingsOf(d, edit.key!)!.pool!));
  const fixed = nets.filter(v => !v.settings.relay).flatMap((v) => (v.settings.pool?.reserved ?? []).map((r) => ({ ...r, net: v })));
  const drop = <T,>(list: T[], i: number) => { list.splice(i, 1); return list.length ? list : undefined; };
  return <>
    <Panel title="Address ranges">
      <Table head={["Network", "Range", "Lease", "Name servers", "Options", "Reserved"]} empty="Add a network first.">
        {nets.map((v) => { const p = v.settings.pool; return <tr key={v.id} onClick={() => edit.open(v.id)}>
          <td><Open onClick={() => edit.open(v.id)}>{v.name}</Open></td>
          <td className="mono">{v.settings.relay ? "Relay to " + v.settings.relay.join(", ") : v.settings.dhcp === false ? <span className="muted">Off</span> : p ? p.start + " – " + p.end : v.role === "HOTSPOT" ? <span className="muted">Set automatically</span> : <span className="muted">Off</span>}</td>
          <td>{p && !v.settings.relay ? hours(p.lease) : "—"}</td><td className="mono">{v.settings.relay ? "Upstream" : p?.dns?.join(", ") ?? <span className="muted">{p ? "This gateway" : "—"}</span>}</td>
          <td>{v.settings.relay ? "—" : p?.options?.length ?? 0}</td><td>{v.settings.relay ? "—" : p?.reserved?.length ?? 0}</td></tr>; })}
      </Table>
    </Panel>
    <Panel title="Reserved addresses" note="Devices that always get the same address, such as printers, phones and controllers.">
      <Table head={["Name", "Address", "MAC address", "Network"]} empty="None yet. Open a network above to add one.">
        {fixed.map((r) => <tr key={r.net.id + r.mac + r.address} onClick={() => edit.open(r.net.id)}><td><Open onClick={() => edit.open(r.net.id)}>{r.name || "New device"}</Open></td><td className="mono">{r.address}</td><td className="mono">{r.mac}</td><td>{r.net.name}</td></tr>)}
      </Table>
    </Panel>
    {n && <Editor title={"DHCP on " + n.name} edit={edit}>
      {n.role === "HOTSPOT" && <>
        <Pick label="Address assignment" value={n.settings.relay ? "relay" : n.settings.dhcp === false ? "off" : "local"}
          options={[["local","Local DHCP server"],["relay","DHCP relay"],["off","Off"]]}
          onChange={mode=>update(d=>{const s=settingsOf(d,n.id)!;
            if (mode==="local") delete s.dhcp; else s.dhcp=false;
            if (mode==="relay") s.relay=[""]; else delete s.relay;
          })}/>
        {n.settings.relay && <>
          <Text label="Staff DHCP server" mono value={n.settings.relay[0]} onChange={ip=>update(d=>{settingsOf(d,n.id)!.relay![0]=ip.trim();})}/>
          <Text label="Second server (optional)" mono value={n.settings.relay[1]??""} onChange={ip=>update(d=>{const s=settingsOf(d,n.id)!; s.relay=[s.relay![0], ...(ip.trim()?[ip.trim()]:[])];})}/>
          <p className="cx-hint span-2">Use fixed addresses on the staff subnet. Both servers receive requests. Configure the guest scope, gateway, DNS, portal and renewal handling upstream. Local reservations and lease monitoring are unavailable on this network.</p>
        </>}
      </>}
      {!n.settings.relay && <Tick label={n.role === "HOTSPOT" ? "Choose the range and options myself" : "Give devices an address"} checked={!!pool && (n.role === "HOTSPOT" || n.settings.dhcp !== false)} hint={n.role === "HOTSPOT" ? "When this is off, guests get addresses from the whole network." : undefined}
        onChange={(on) => { if (n.role !== "HOTSPOT" && pool) return update((d) => { const s = settingsOf(d, n.id)!; if (on) delete s.dhcp; else s.dhcp = false; }); if (!on && (pool?.options || pool?.reserved) && !confirm("This also removes its options and reserved addresses.")) return;
          update((d) => { const s = settingsOf(d, n.id)!; if (on) s.pool = defaultPool(s.subnet!); else delete s.pool; }); }} />}
      {!n.settings.relay && n.settings.dhcp === false && <p className="cx-hint span-2">DHCP is off on this network, so devices need another DHCP server or a fixed address. {n.role === "HOTSPOT" && "Turn it on under Networks and VLANs."}</p>}
      {pool && !n.settings.relay && <>
        <Text label="First address" mono value={pool.start} onChange={(v) => set((p) => { p.start = v.trim(); })} />
        <Text label="Last address" mono value={pool.end} onChange={(v) => set((p) => { p.end = v.trim(); })} />
        <Pick label="Keep an address for" value={String(pool.lease)} options={LEASES.some(([v]) => v === String(pool.lease)) ? LEASES : [[String(pool.lease), hours(pool.lease)], ...LEASES]} onChange={(v) => set((p) => { p.lease = Number(v); })} hint="Shorter suits busy guest networks." />
        <Text label="Domain" value={pool.domain ?? ""} placeholder="hotel.example" onChange={(v) => set((p) => { if (v) p.domain = v.trim().toLowerCase(); else delete p.domain; })} />
        {n.role !== "HOTSPOT" && <List label="Name servers" wide mono value={pool.dns} placeholder="This gateway" onChange={(v) => set((p) => { if (v.length) p.dns = v; else delete p.dns; })} />}
        <div className="span-2 cx-sub"><div className="cx-subhead"><strong>Options</strong><button type="button" className="btn btn-sm" onClick={() => set((p) => { const code = Object.keys(DHCP_OPTIONS).map(Number).find((c) => !p.options?.some((o) => o.code === c)); if (code) (p.options ??= []).push({ code, value: "" }); })}><Plus size={14} /> Add option</button></div>
          {!pool.options?.length && <p className="cx-hint">For phones, access points and set-top boxes that need to find their controller.</p>}
          {pool.options?.map((o, i) => <div className="cx-row" key={i}>
            <Pick label="Option" value={String(o.code)} options={Object.entries(DHCP_OPTIONS).map(([c, [name]]) => [c, name])} onChange={(v) => set((p) => { p.options![i].code = Number(v); })} />
            <Text label="Value" mono value={o.value} placeholder={DHCP_OPTIONS[o.code]?.[1]} onChange={(v) => set((p) => { p.options![i].value = v.trim(); })} />
            <button type="button" className="icon-btn" aria-label={"Remove option " + o.code} onClick={() => set((p) => { const left = drop(p.options!, i); if (!left) delete p.options; })}><Trash2 size={16} /></button></div>)}
        </div>
        <div className="span-2 cx-sub"><div className="cx-subhead"><strong>Reserved addresses</strong><button type="button" className="btn btn-sm" onClick={() => set((p) => { (p.reserved ??= []).push({ name: "", mac: "", address: "" }); })}><Plus size={14} /> Reserve</button></div>
          {pool.reserved?.map((r, i) => <div className="cx-row" key={i}>
            <Text label="Name" value={r.name} placeholder="Front desk printer" onChange={(v) => set((p) => { p.reserved![i].name = v; })} />
            <Text label="MAC address" mono value={r.mac} placeholder="00:11:22:33:44:55" onChange={(v) => set((p) => { p.reserved![i].mac = v.trim().toLowerCase().replace(/-/g, ":"); })} />
            <Text label="Address" mono value={r.address} placeholder={SUBNET.test(n.subnet) ? pool.start : ""} onChange={(v) => set((p) => { p.reserved![i].address = v.trim(); })} />
            <button type="button" className="icon-btn" aria-label={"Remove " + (r.name || "reserved address")} onClick={() => set((p) => { const left = drop(p.reserved!, i); if (!left) delete p.reserved; })}><Trash2 size={16} /></button></div>)}
          <Import free={256 - (pool.reserved?.length ?? 0)} onAdd={(list) => set((p) => { p.reserved = [...(p.reserved ?? []).filter((r) => !list.some((v) => v.mac === r.mac)), ...list]; })} />
        </div>
      </>}
    </Editor>}
  </>;
}

/** Many reserved addresses at once, pasted from a spreadsheet or another gateway's export. */
function Import({ free, onAdd }: { free: number; onAdd: (list: ReturnType<typeof readReserved>["list"]) => void }) {
  const [text, setText] = useState(""), [note, setNote] = useState(""), { list, bad } = readReserved(text);
  return <details><summary className="cx-hint">Import a list</summary>
    <label className="field"><span>One device on each line: name, MAC address, address</span><textarea className="input mono" rows={5} value={text} onChange={(e) => { setText(e.target.value); setNote(""); }} placeholder="Front desk printer, 00:11:22:33:44:55, 10.10.40.20" /></label>
    {!!bad.length && <p role="alert" className="cx-hint">Can’t read {bad.length === 1 ? "this line" : "these lines"}: {bad.slice(0, 3).join(" | ")}</p>}
    {list.length > free && <p role="alert" className="cx-hint">A network can have 256 reserved addresses. {free} are free here.</p>}
    <button type="button" className="btn btn-sm" disabled={!list.length || !!bad.length || list.length > free} onClick={() => { onAdd(list); setNote(list.length + " added. Apply the change to use them."); setText(""); }}>Add {list.length || ""} reserved</button>
    {note && <span role="status" className="cx-hint"> {note}</span>}</details>;
}
