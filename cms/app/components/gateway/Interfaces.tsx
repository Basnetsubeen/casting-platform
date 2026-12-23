"use client";

import Link from "next/link";
import { assign, address, lines, networksOf, portNumber, ROLES, usedBy, type Port, type Role, type State } from "../../lib/gateway";
import { useGateway, useLive } from "./GatewayProvider";
import { Editor, List, Num, Open, Panel, Pick, Table, Text, Tick, useEditing, WithPlan } from "./kit";

const where = (p: Port) => p.subnet ? address(p.subnet, 1) + "/" + p.subnet.split("/")[1]
  : p.staticWan?.address || (p.role === "WAN" ? "Automatic (DHCP)" : p.role === "MGMT" ? "10.254.254.1/24" : p.tags ? p.tags.length + (p.tags.length === 1 ? " VLAN" : " VLANs") : "—");
export const portName = (p: Port) => p.name || (p.role === "SPARE" ? "Port " + portNumber(p.portId) : ROLES[p.role]);
function link(live: State["ports"][number] | undefined, simulation: boolean): [string, string] {
  if (simulation) return ["", "Simulated"];
  if (!live?.present) return ["status-offline", "Not detected"];
  return live.state === "up" ? ["status-online", "Up"] : ["", "No link"];
}

/** Management → Interfaces and IPs: what every port is for, on one screen. */
export default function Interfaces() {
  return <WithPlan>{() => <Ports />}</WithPlan>;
}
function Ports() {
  const { plan, state, update, locked } = useGateway();
  const { current } = useLive();
  const edit = useEditing<string>();
  const live = (id: string) => (current ?? state!).ports.find((v) => v.portId === id);
  const p = plan!.ports.find((v) => v.portId === edit.key);
  const set = (change: (v: Port) => void) => update((d) => change(d.ports.find((v) => v.portId === edit.key)!));
  // The staff, property system and management ports exist once, so choosing one on another port moves it.
  const role = (r: Role) => { update((d) => assign(d, d.ports.find((v) => v.portId === edit.key)!, r)); };
  return <>
    <section className="panel cx-face" aria-label="Front panel">
      {plan!.ports.map((v) => { const [tone, text] = link(live(v.portId), state!.simulation); return <button key={v.portId} type="button" onClick={() => edit.open(v.portId)} aria-label={`Port ${portNumber(v.portId)}, ${portName(v)}, ${text}`}>
        <small>{portNumber(v.portId)}</small>
        <svg viewBox="0 0 88 44" width="64" aria-hidden><path fill="#0b1622" stroke="#7496a9" strokeWidth="2" d="M10 5h68v27H60v7H28v-7H10Z" />
          {Array.from({ length: 8 }, (_, n) => <path key={n} stroke="#d5ae66" strokeWidth="3" d={"M" + (23 + n * 6) + " 7v10"} />)}
          <circle cx="17" cy="26" r="3" fill={tone === "status-online" ? "#4bd4a6" : "#8f9aaa"} /></svg>
        <strong>{portName(v)}</strong></button>; })}
    </section>
    <Panel title="Ports">
      <Table head={["Port", "Name", "Used for", "Address", "Link", "Speed", "MAC address"]} empty="No ports are mapped on this server.">
        {plan!.ports.map((v) => { const l = live(v.portId), [tone, text] = link(l, state!.simulation); return <tr key={v.portId} onClick={() => edit.open(v.portId)}>
          <td><Open onClick={() => edit.open(v.portId)}>{portNumber(v.portId)}</Open></td><td>{portName(v)}</td><td>{ROLES[v.role]}</td><td className="mono">{where(v)}</td>
          <td><span className={"status " + tone}>{text}</span></td><td>{l?.speed ? l.speed + " Mbps" : "—"}</td><td className="mono">{l?.mac || "—"}</td></tr>; })}
      </Table>
    </Panel>
    {p && <Editor title={"Port " + portNumber(p.portId)} edit={edit}>
      <Pick label="Used for" wide value={p.role} options={Object.entries(ROLES)} onChange={(v) => {
        const users = usedBy(plan!, p.portId).concat((p.tags ?? []).flatMap((t) => usedBy(plan!, "vlan" + t.id)));
        if (!["CORPORATE", "PMS", "MGMT"].includes(v) && users.length && !confirm("These use this port and need changing afterwards: " + users.join(", ") + ". Continue?")) return;
        role(v as Role);
      }} hint={{ MGMT: "For a laptop at the device. It opens http://10.254.254.1 and this console, and nothing else.", PMS: "A private link to the property system. Set its address under Property system.", SPARE: "Nothing connects through this port.", VLAN_TRUNK: "Carries several networks to a switch, each on its own VLAN." }[p.role as string]} />
      {p.role !== "SPARE" && <Text label="Name" wide value={p.name ?? ""} placeholder={ROLES[p.role]} onChange={(v) => set((x) => { if (v) x.name = v; else delete x.name; })} />}
      {p.role === "WAN" && <Wan p={p} set={set} many={lines(plan!).length > 1} />}
      {p.subnet !== undefined && <>
        <Text label="Network" wide mono value={p.subnet} placeholder="10.10.50.0/24" onChange={(v) => set((x) => { x.subnet = v; })} hint={/\/\d+$/.test(p.subnet) ? <>This device answers on {address(p.subnet, 1)}.</> : undefined} />
        <p className="cx-hint span-2">Internet access, DHCP and sign-in are under <Link href="/management/networks">Networks and VLANs</Link>.</p>
      </>}
      {p.tags && <div className="span-2"><strong>Networks on this port</strong><ul className="cx-plainlist">{networksOf(plan!).filter((n) => n.portId === p.portId).map((n) => <li key={n.id}>VLAN {n.vlan} · {n.name} · <span className="mono">{n.subnet}</span></li>)}</ul>
        <Link href="/management/networks">Edit networks and VLANs</Link></div>}
    </Editor>}
    {locked && <p className="cx-hint">Editing is paused while a change waits to be kept.</p>}
  </>;
}

function Wan({ p, set, many }: { p: Port; set: (change: (v: Port) => void) => void; many: boolean }) {
  return <>
    <Pick label="Address" wide value={p.staticWan ? "static" : "dhcp"} options={many ? [["static", "Fixed address"]] : [["dhcp", "Automatic from the provider (DHCP)"], ["static", "Fixed address"]]}
      hint={many ? "With more than one internet line, each needs a fixed address." : undefined}
      onChange={(v) => set((x) => { if (v === "static") x.staticWan ??= { address: "", gateway: "", dns: [""] }; else delete x.staticWan; })} />
    {p.staticWan && <>
      <Text label="Address and prefix" mono value={p.staticWan.address} placeholder="192.0.2.10/29" onChange={(v) => set((x) => { x.staticWan!.address = v.trim(); })} />
      <Text label="Provider’s router" mono value={p.staticWan.gateway} placeholder="192.0.2.9" onChange={(v) => set((x) => { x.staticWan!.gateway = v.trim(); })} />
      <List label="DNS servers" wide mono value={p.staticWan.dns} placeholder="9.9.9.9, 149.112.112.112" onChange={(v) => set((x) => { x.staticWan!.dns = v; })} />
    </>}
    {p.uplink && <LineHealth p={p} set={set} />}
  </>;
}
export function LineHealth({ p, set }: { p: Port; set: (change: (v: Port) => void) => void }) {
  const u = p.uplink!;
  return <>
    <Text label="Check this address" mono value={u.target} placeholder="9.9.9.9" hint="Something reliable that answers through this line." onChange={(v) => set((x) => { x.uplink!.target = v.trim(); })} />
    <Num label="On port" value={u.port} min={1} max={65535} onChange={(v) => set((x) => { x.uplink!.port = v; })} />
    <Num label="Priority (1–4)" value={u.tier} min={1} max={4} hint="Lines with the lowest number are used first." onChange={(v) => set((x) => { x.uplink!.tier = v; })} />
    <Num label="Share of traffic (1–100)" value={u.weight} min={1} max={100} hint="Between lines with the same priority." onChange={(v) => set((x) => { x.uplink!.weight = v; })} />
    <Tick label="Stop using this line when it is slow" checked={u.maxMs !== undefined} onChange={(on) => set((x) => { if (on) x.uplink!.maxMs = 200; else delete x.uplink!.maxMs; })} />
    {u.maxMs !== undefined && <Num label="Slower than (ms)" value={u.maxMs} min={20} max={2000} onChange={(v) => set((x) => { x.uplink!.maxMs = v; })} />}
  </>;
}
