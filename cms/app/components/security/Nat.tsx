"use client";

import Link from "next/link";
import { Plus } from "lucide-react";
import { lineName, lines, nameOf, networksOf, settingsOf } from "../../lib/gateway";
import { useLiveSecurity } from "./Policies";
import { useGateway } from "../gateway/GatewayProvider";
import { Editor, Ends, lineOptions, List, netOptions, Num, Open, Panel, Pick, Table, Text, Tick, useEditing, when, WithPlan } from "../gateway/kit";

export default function Nat() {
  return <WithPlan>{() => <><Leaving /><Outgoing /><Incoming /><OneToOne /></>}</WithPlan>;
}
/** How every network looks from the internet, so nobody has to open each one. */
function Leaving() {
  const { plan, state, update } = useGateway(), edit = useEditing<string>(), d = plan!, nets = networksOf(d).filter((n) => n.role !== "PMS"), n = nets.find((v) => v.id === edit.key), wans = lines(d).map(lineName).join(", ") || "—";
  const own = (id: string) => (d.nat ?? []).filter((r) => r.from === id), steered = (id: string) => (d.steering ?? []).filter((r) => r.from === id);
  return <>
    <Panel title="NAT for each network" note="With NAT, devices share the hotel’s internet address. Without it they keep their own, and the provider needs a route back.">
      <Table head={["Network", "Addresses inside", "NAT", "Leaves as", "Through", "Internet"]} empty="No networks yet.">
        {nets.map((v) => { const live = networksOf(state!.config).find((o) => o.id === v.id), on = v.settings.nat !== false; return <tr key={v.id} onClick={() => edit.open(v.id)}><td><Open onClick={() => edit.open(v.id)}>{v.name}</Open></td><td className="mono">{v.subnet}</td>
          <td><span className={"status " + (on ? "status-online" : "")}>{on ? "On" : "Off"}</span>{(!live || (live.settings.nat !== false) !== on) && <small className="cx-hint" style={{ display: "block" }}>After you apply</small>}</td>
          <td className="mono">{!on ? "Its own addresses" : own(v.id).map((r) => r.address).join(", ") || <span className="muted">The line’s own address</span>}</td><td>{steered(v.id).length ? [...new Set(steered(v.id).map((r) => nameOf(d, r.wan)))].join(", ") + " first" : wans}</td><td>{v.internet ? "Yes" : <span className="muted">No</span>}</td></tr>; })}
      </Table>
    </Panel>
    {n && <Editor title={"NAT for " + n.name} edit={edit}>
      <Tick label="Share the hotel’s internet address (NAT)" checked={n.settings.nat !== false} onChange={(on) => update((x) => { const s = settingsOf(x, n.id)!; if (on) delete s.nat; else s.nat = false; })} hint={n.settings.nat === false ? "Devices keep their own addresses. Your internet provider needs a route back to " + n.subnet + "." : undefined} />
      <Tick label="Devices can use the internet" checked={n.internet} onChange={(on) => update((x) => { settingsOf(x, n.id)!.internet = on; })} />
      <p className="cx-hint span-2">Everything else about it is under <Link href={"/network/networks?open=" + n.id}>Networks and VLANs</Link>. To choose its internet line, use <Link href="/security/sd-wan">SD-WAN</Link>.</p>
    </Editor>}
  </>;
}
function Incoming() {
  const { plan, state, update, locked } = useGateway();
  const edit = useEditing<number>(), live = useLiveSecurity();
  const d = plan!, list = d.forwards ?? [], i = edit.key ?? -1, f = list[i], wans = lines(d);
  const set = (change: (v: (typeof list)[number]) => void) => update((x) => change(x.forwards![i])), range = (v: (typeof list)[number]) => (v.portEnd ? "-" + v.portEnd : "");
  const used = (v: (typeof list)[number], k: number) => JSON.stringify(state!.config.forwards?.[k]) !== JSON.stringify(v) ? "Not applied" : v.off ? "Off" : !live?.forwards ? "—" : live.forwards[k]?.packets ? live.forwards[k].packets.toLocaleString() + " connections" : "Not since the last change";
  return <>
    <Panel title="Port forwarding (DNAT)" note="Lets the internet reach one device, such as a camera recorder. Support access and the VPN don’t need this."
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked || !wans.length} onClick={() => edit.add((x) => { (x.forwards ??= []).push({ name: "", protocol: "tcp", port: 8443, to: "", toPort: 443, ...(wans.length > 1 ? { wan: wans[0].portId } : {}) }); }, list.length)}><Plus size={15} /> Forward a port</button>}>
      <Table head={["Name", "Outside", "Goes to", "Allowed from", "Used"]} empty="Nothing inside can be reached from the internet.">
        {list.map((v, k) => <tr key={k} className={v.off ? "cx-off" : undefined} onClick={() => edit.open(k)}><td><Open onClick={() => edit.open(k)}>{v.name || "New port forward"}</Open>{v.until && <small className="cx-hint">{v.until <= Date.now() ? "Ended" : "Until"} {when(v.until)}</small>}</td>
          <td>{v.address ? <span className="mono">{v.address}</span> : wans.length > 1 ? nameOf(d, v.wan ?? wans[0].portId) : "Internet"}, {v.protocol.toUpperCase()} {v.port}{range(v)}</td><td className="mono">{v.to}:{v.toPort}{range(v)}</td>
          <td>{v.sources?.join(", ") ?? <span className="status status-degraded">Anyone</span>}</td><td>{used(v, k)}</td></tr>)}
      </Table>
    </Panel>
    {f && <Editor title={f.name || "New port forward"} edit={edit} onRemove={() => update((x) => { x.forwards!.splice(i, 1); if (!x.forwards!.length) delete x.forwards; })}>
      <Text label="Name" wide value={f.name} placeholder="Cameras" onChange={(v) => set((x) => { x.name = v; })} />
      {wans.length > 1 && <Pick label="Internet line" wide value={f.wan ?? wans[0].portId} options={lineOptions(d)} onChange={(v) => set((x) => { x.wan = v; delete x.address; })} />}
      <Pick label="Protocol" value={f.protocol} options={[["tcp", "TCP"], ["udp", "UDP"]]} onChange={(v) => set((x) => { x.protocol = v as "tcp"; })} />
      <Text label="Outside port or range" value={(f.port || "") + (f.portEnd !== undefined ? "-" + (f.portEnd || "") : "")} placeholder="8443 or 9000-9010" onChange={(v) => { const [a, b] = v.replace(/[^\d-]/g, "").split("-"); set((x) => { x.port = Number(a); if (b === undefined) delete x.portEnd; else { x.portEnd = Number(b); x.toPort = x.port; } }); }} />
      <Text label="Device address" mono value={f.to} placeholder="10.10.60.10" hint="Reserve it under DHCP so it stays the same." onChange={(v) => set((x) => { x.to = v.trim(); })} />
      {f.portEnd === undefined ? <Num label="Device port" value={f.toPort} min={1} max={65535} onChange={(v) => set((x) => { x.toPort = v; })} /> : <p className="cx-hint">A range goes to the same ports on the device.</p>}
      <Ends value={f.until} onChange={(v) => set((x) => { if (v) x.until = v; else delete x.until; })} />
      <Text label="Another public address (optional)" wide mono value={f.address ?? ""} placeholder="Uses the line’s own address" hint="From the block your provider gave you." onChange={(v) => set((x) => { if (v.trim()) x.address = v.trim(); else delete x.address; })} />
      <List label="Allowed from" wide mono value={f.sources} placeholder="203.0.113.8" hint={f.sources?.length ? undefined : "Anyone on the internet can try this port. Add the addresses you connect from."} onChange={(v) => set((x) => { if (v.length) x.sources = v; else delete x.sources; })} />
      <Tick label="Use this port forward" checked={!f.off} onChange={(on) => set((x) => { if (on) delete x.off; else x.off = true; })} />
    </Editor>}
  </>;
}
function OneToOne() {
  const { plan, update, locked } = useGateway();
  const edit = useEditing<number>();
  const d = plan!, list = d.mappings ?? [], i = edit.key ?? -1, m = list[i], fixed = lines(d).filter((p) => p.staticWan);
  const set = (change: (v: (typeof list)[number]) => void) => update((x) => change(x.mappings![i]));
  const ports = (k: "tcp" | "udp" | "sources") => (v: string[]) => set((x) => { if (v.length) x[k] = v; else delete x[k]; });
  return <>
    <Panel title="One-to-one addresses" note="Gives one device its own public address, for traffic out and in. Use it for a phone system, a property management server or a partner’s equipment."
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked || !fixed.length} onClick={() => edit.add((x) => { (x.mappings ??= []).push({ name: "", wan: fixed[0].portId, address: "", to: "" }); }, list.length)}><Plus size={15} aria-hidden /> Add address</button>}>
      <Table head={["Name", "Public address", "Device", "Open from outside", "Allowed from"]} empty={fixed.length ? "No device has a public address of its own." : "To add one, give an internet port a fixed address first."}>
        {list.map((v, k) => {
          const open = [...(v.tcp?.length ? ["TCP " + v.tcp.join(", ")] : []), ...(v.udp?.length ? ["UDP " + v.udp.join(", ")] : [])];
          return <tr key={k} onClick={() => edit.open(k)}><td><Open onClick={() => edit.open(k)}>{v.name || "New address"}</Open></td><td>{v.address ? <span className="mono">{v.address}</span> : "Not set"}{fixed.length > 1 && ", " + nameOf(d, v.wan)}</td><td className="mono">{v.to}</td>
            <td>{open.join("; ") || "Nothing"}</td><td>{!open.length ? "—" : v.sources?.join(", ") ?? <span className="status status-degraded">Anyone</span>}</td></tr>;
        })}
      </Table>
    </Panel>
    {m && <Editor title={m.name || "New one-to-one address"} edit={edit} onRemove={() => update((x) => { x.mappings!.splice(i, 1); if (!x.mappings!.length) delete x.mappings; })}>
      <Text label="Name" wide value={m.name} placeholder="Phone system" onChange={(v) => set((x) => { x.name = v; })} />
      <Pick label="Internet line" wide value={m.wan} options={fixed.map((p) => [p.portId, lineName(p)])} onChange={(v) => set((x) => { x.wan = v; })} />
      <Text label="Public address" mono value={m.address} hint={"An unused address inside " + (fixed.find((p) => p.portId === m.wan)?.staticWan?.address ?? "the line’s block") + "."} onChange={(v) => set((x) => { x.address = v.trim(); })} />
      <Text label="Device address" mono value={m.to} placeholder="10.10.60.10" hint="Reserve it under DHCP so it stays the same." onChange={(v) => set((x) => { x.to = v.trim(); })} />
      <List label="Open TCP ports" mono value={m.tcp} placeholder="443, 8000-8010" onChange={ports("tcp")} />
      <List label="Open UDP ports" mono value={m.udp} placeholder="5060" onChange={ports("udp")} />
      <List label="Allowed from" wide mono value={m.sources} placeholder="203.0.113.8" hint={m.sources?.length || !(m.tcp || m.udp) ? "Leave the ports empty if the device only needs to go out with this address." : "Anyone on the internet can try these ports. Add the addresses that connect to it."} onChange={ports("sources")} />
    </Editor>}
  </>;
}
function Outgoing() {
  const { plan, update, locked } = useGateway();
  const edit = useEditing<number>();
  const d = plan!, list = d.nat ?? [], i = edit.key ?? -1, n = list[i], fixed = lines(d).filter((p) => p.staticWan);
  const set = (change: (v: (typeof list)[number]) => void) => update((x) => change(x.nat![i]));
  const plain = networksOf(d).filter((v) => v.internet && !list.some((r) => r.from === v.id));
  return <>
    <Panel title="Source addresses (SNAT)" note="Networks share their internet line’s address. Give one its own when a partner only trusts that address."
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked || !fixed.length} onClick={() => edit.add((x) => { (x.nat ??= []).push({ name: "", from: networksOf(x)[0]?.id ?? "", wan: fixed[0].portId, address: "" }); }, list.length)}><Plus size={15} /> Add source address</button>}>
      <Table head={["Name", "Network", "Through", "Leaves as"]} empty="">
        {[...list.map((v, k) => <tr key={k} onClick={() => edit.open(k)}><td><Open onClick={() => edit.open(k)}>{v.name || "New source address"}</Open></td><td>{nameOf(d, v.from)}</td><td>{nameOf(d, v.wan)}</td><td className="mono">{v.address}</td></tr>),
          <tr key="rest" style={{ cursor: "default" }}><td className="muted">Everything else</td><td style={{ whiteSpace: "normal" }}>{plain.map((v) => v.name).join(", ") || "—"}</td><td>{lines(d).map(lineName).join(", ") || "—"}</td><td className="muted">The line’s own address</td></tr>]}
      </Table>
      {!fixed.length && <p className="cx-hint cx-pad">To add one, give an internet port a fixed address first.</p>}
    </Panel>
    {n && <Editor title={n.name || "New source address"} edit={edit} onRemove={() => update((x) => { x.nat!.splice(i, 1); if (!x.nat!.length) delete x.nat; })}>
      <Text label="Name" wide value={n.name} placeholder="Payments" onChange={(v) => set((x) => { x.name = v; })} />
      <Pick label="Network" wide value={n.from} options={netOptions(d)} onChange={(v) => set((x) => { x.from = v; })} />
      <Pick label="Through" value={n.wan} options={fixed.map((p) => [p.portId, lineName(p)])} onChange={(v) => set((x) => { x.wan = v; })} />
      <Text label="Leaves as" mono value={n.address} hint={"An address inside " + (fixed.find((p) => p.portId === n.wan)?.staticWan?.address ?? "the line’s block") + "."} onChange={(v) => set((x) => { x.address = v.trim(); })} />
    </Editor>}
  </>;
}
