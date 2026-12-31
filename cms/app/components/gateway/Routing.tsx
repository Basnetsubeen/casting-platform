"use client";

import Link from "next/link";
import { useState } from "react";
import { LiveRouting } from "./LiveRouting";
import { Plus } from "lucide-react";
import { address, gatewayOf, isSocket, lineName, lines, nameOf, networksOf, routeRows, site, SUBNET, type LiveRoute, type Plan, type RouteRow } from "../../lib/gateway";
import { usePoll } from "../console/bits";
import DynamicRouting from "./DynamicRouting";
import { useGateway } from "./GatewayProvider";
import { Editor, List, Num, Open, Panel, Pick, Table, Text, Tick, useEditing, WithPlan } from "./kit";
import { hands } from "./NetworkForm";

const KINDS: Record<RouteRow["kind"], string> = { internet: "Internet", network: "Hotel network", static: "Static", vpn: "VPN", learned: "Learned", device: "This device" };
const STATES: Record<RouteRow["state"], [string, string]> = { used: ["status-online", "In use"], idle: ["status-offline", "Not in use"], off: ["", "Switched off"], draft: ["", "After you apply"], unknown: ["", "Not known"] };
const PLACE: Partial<Record<RouteRow["kind"], (r: RouteRow) => string>> = { network: (r) => "/network/networks?open=" + r.port, internet: () => "/network/lines", vpn: () => "/security/vpn" };
const number = (ip: string) => ip.split(".").reduce((n, v) => n * 256 + Number(v), 0), covers = (net: string, ip: string) => { const [at, bits] = net.split("/"), size = 2 ** (32 - Number(bits)); return Math.floor(number(at) / size) === Math.floor(number(ip) / size); };

export function Routes() {
  return <WithPlan>{(plan) => <><RouteList plan={plan} /><DynamicRouting plan={plan} /></>}</WithPlan>;
}
function RouteList({ plan }: { plan: Plan }) {
  const { state, update, locked } = useGateway(), edit = useEditing<number>();
  const live = usePoll<{ routes: LiveRoute[] }>("/api/network/gateway/tables", 15_000), [find, setFind] = useState(""), [kind, setKind] = useState<RouteRow["kind"] | "">("");
  const wans = lines(plan).filter((p) => p.staticWan), usable: [string, string][] = [...networksOf(plan).filter((n) => n.role !== "HOTSPOT").map((n): [string, string] => [n.id, n.name + ", " + n.subnet]), ...wans.map((p): [string, string] => [p.portId, lineName(p) + ", " + p.staticWan!.address])];
  const i = edit.key ?? -1, r = plan.routes[i], set = (change: (v: Plan["routes"][number]) => void) => update((d) => change(d.routes[i]));
  const all = routeRows(plan, state!.config, state!.simulation || !live ? null : live.routes), needle = find.trim().toLowerCase(), ip = /^(\d{1,3}\.){3}\d{1,3}$/.test(needle);
  // For one address: every route that covers it, the closest fit first. That is the one the gateway takes.
  const size = (v: RouteRow) => Number(v.to.split("/")[1]), way = ip ? all.filter((v) => covers(v.to, needle)).sort((a, b) => size(b) - size(a) || (a.metric ?? 0) - (b.metric ?? 0)) : null, first = way?.find((v) => v.state === "used");
  const rows = (way ?? all.filter((v) => !needle || [v.to, v.via ?? "", v.name, nameOf(plan, v.port)].some((x) => x.toLowerCase().includes(needle)))).filter((v) => !kind || v.kind === kind);
  const through = (v: RouteRow) => v.port === "wg-hotel" ? "VPN" : v.kind === "vpn" && v.port.startsWith("ipsec") ? "IPsec link" : v.kind === "device" ? v.name : usable.find(([id]) => id === v.port)?.[1].split(",")[0] ?? (v.kind === "internet" ? v.name : nameOf(plan, v.port));
  const add = () => edit.add((d) => { const n = networksOf(d).find((v) => v.role === "CORPORATE"); d.routes.push({ portId: n?.id ?? usable[0][0], destination: "", gateway: "", metric: 100 }); }, plan.routes.length);
  const hop = r && networksOf(plan).find((n) => n.id === r.portId);
  return <>
    <Panel title="All routes" note="Where this gateway sends traffic, for every network, internet line and link."
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked || !usable.length} onClick={add}><Plus size={15} /> Add static route</button>}>
      <div className="cx-tools"><input className="input" type="search" aria-label="Find a route" placeholder="Name, network or address" title="Type an address to see which way it goes" value={find} onChange={(e) => setFind(e.target.value)} />
        {(["", ...Object.keys(KINDS)] as (RouteRow["kind"] | "")[]).filter((k) => !k || all.some((v) => v.kind === k)).map((k) => <button key={k} type="button" className="btn btn-sm" aria-pressed={kind === k} onClick={() => setKind(k)}>{k ? KINDS[k] : "All"} {k ? all.filter((v) => v.kind === k).length : all.length}</button>)}</div>
      {ip && <p className="cx-hint cx-pad" role="status">{first?.block ? <>Traffic to <span className="mono">{needle}</span> is dropped here.</> : first ? <>Traffic to <span className="mono">{needle}</span> goes {first.via ? "to " + first.via + " " : ""}through {through(first)}.</> : live ? "No route that is in use covers this address." : "The gateway can’t say which routes are in use right now."}</p>}
      <Table head={["Destination", "Name", "Type", "Next router", "Through", "Metric", "State"]} empty="No route matches.">
        {rows.map((v, k) => { const to = PLACE[v.kind]?.(v), [tone, text] = v.kind === "internet" && v.state === "idle" && all.some((o) => o.to === v.to && o.state === "used") ? ["", "Backup, waiting"] : STATES[v.state], at = v.at; return <tr key={v.kind + v.to + v.port + v.via + k} className={v.state === "off" ? "cx-off" : undefined} style={at === undefined ? { cursor: "default" } : undefined} onClick={at === undefined ? undefined : () => edit.open(at)}>
          <td className="mono">{at !== undefined ? <Open onClick={() => edit.open(at)}>{v.to || "New route"}</Open> : v.to === "0.0.0.0/0" ? "Everywhere else" : v.to}</td><td>{to ? <Link href={to}>{v.name}</Link> : v.name}</td><td>{KINDS[v.kind]}</td>
          <td className={v.block ? undefined : "mono"}>{v.block ? "Blocked" : v.via ?? <span className="muted">Direct</span>}{at !== undefined && plan.routes[at].alternate && <small className="cx-hint" style={{ display: "block" }}>and {plan.routes[at].alternate}</small>}</td><td>{v.block ? "—" : through(v)}</td><td>{v.metric ?? "—"}</td>
          <td><span className={"status " + tone}>{text}</span></td></tr>; })}
      </Table>
    </Panel>
    <LiveRouting plan={plan} />
    {r && <Editor title={r.name || (r.destination ? "Route to " + r.destination : "New static route")} edit={edit} onRemove={() => update((d) => { d.routes.splice(i, 1); })}>
      <Text label="Name" wide value={r.name ?? ""} placeholder="Head office" onChange={(v) => set((x) => { if (v) x.name = v; else delete x.name; })} />
      <Pick label="What it does" wide value={r.block ? "block" : "send"} options={[["send", "Sends traffic to another router"], ["block", "Blocks: nothing goes there"]]}
        hint={r.block ? "A closer route still wins, so the hotel’s own networks and links stay reachable. With a higher metric than a link, it stops traffic from going out over the internet while the link is down." : undefined}
        onChange={(v) => set((x) => { if (v === "block") { x.block = true; delete x.portId; delete x.gateway; delete x.alternate; } else { delete x.block; x.portId = usable[0][0]; x.gateway = ""; } })} />
      <Text label="Destination network" wide mono value={r.destination} placeholder={r.block ? "10.0.0.0/8" : "172.16.0.0/16"} hint={r.block ? undefined : "The network behind the other router."} onChange={(v) => set((x) => { x.destination = v.trim(); })} />
      {!r.block && <><Pick label="The other router is on" wide value={r.portId ?? ""} options={usable} onChange={(v) => set((x) => { x.portId = v; })} />
      <Text label="Next router" mono value={r.gateway ?? ""} placeholder={hop && SUBNET.test(hop.subnet) ? address(hop.subnet, 2) : "10.10.40.254"} hint={hop?.settings.pool ? "Outside the DHCP range, " + hop.settings.pool.start + " – " + hop.settings.pool.end + "." : undefined} onChange={(v) => set((x) => { x.gateway = v.trim(); })} />
      <Text label="Second router (optional)" mono value={r.alternate ?? ""} hint="Shares the traffic. Its health is not checked." onChange={(v) => set((x) => { if (v.trim()) x.alternate = v.trim(); else delete x.alternate; })} /></>}
      <Num label="Metric" value={r.metric} min={1} max={65535} hint="The lowest number wins when two routes match." onChange={(v) => set((x) => { x.metric = v; })} />
      <Tick label="Use this route" checked={!r.off} onChange={(on) => set((x) => { if (on) delete x.off; else x.off = true; })} />
      {!r.block && <p className="cx-hint span-2">A route only shows the way. What may use it is decided under <Link href="/security/policies">Policies</Link>.</p>}
    </Editor>}
  </>;
}

function setDns(d: Plan, change: (dns: NonNullable<Plan["guestDns"]>) => void) {
  const dns = d.guestDns ?? {};
  change(dns);
  if (!dns.servers?.length) delete dns.servers;
  if (!dns.names?.length) delete dns.names;
  if (Object.keys(dns).length) d.guestDns = dns; else delete d.guestDns;
}
export function Dns() {
  return <WithPlan>{(plan) => <DnsForm plan={plan} />}</WithPlan>;
}
function DnsForm({ plan }: { plan: Plan }) {
  const { update, locked } = useGateway();
  const edit = useEditing<number>();
  const names = plan.guestDns?.names ?? [], i = edit.key ?? -1, n = names[i];
  const nets = networksOf(plan).filter((v) => isSocket(v) && v.role !== "PMS"), line = "The internet line’s own", theirs = plan.guestDns?.servers?.join(", ") || line;
  return <>
    <Panel title="Name servers on each network" note="What devices are told to ask when they get their address.">
      <Table head={["Network", "Devices ask", "Which asks", "Hotel names work"]} empty="Add a network first.">
        {nets.map((v) => { const guest = v.role === "HOTSPOT", on = hands(v), own = v.settings.pool?.dns; return <tr key={v.id} style={{ cursor: "default" }}><td><Link href={"/network/dhcp?open=" + v.id}>{v.name}</Link></td>
          <td className={on && (guest || own) ? "mono" : undefined}>{!on ? <span className="muted">What is set on each device</span> : guest ? gatewayOf(v) : own?.join(", ") ?? line}</td><td>{guest && on ? theirs : <span className="muted">—</span>}</td><td>{guest && on ? "Yes" : "No"}</td></tr>; })}
      </Table>
    </Panel>
    <Panel title="Guest name servers" note="Guests look up websites through this gateway. Changing this restarts guest Wi-Fi for a few seconds.">
      <fieldset className="cx-plain cx-pad" disabled={locked}><List label="Servers (up to 3)" mono value={plan.guestDns?.servers} placeholder="The internet line’s own" onChange={(v) => update((d) => setDns(d, (x) => { x.servers = v; }))} /></fieldset>
    </Panel>
    <Panel title="Hotel names" note="Point a name at a server inside the hotel, such as a TV or booking system."
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked} onClick={() => edit.add((d) => setDns(d, (x) => { (x.names ??= []).push({ name: "", address: "" }); }), names.length)}><Plus size={15} /> Add name</button>}>
      <Table head={["Name", "Address"]} empty="No hotel names yet.">
        {names.map((v, k) => <tr key={k} onClick={() => edit.open(k)}><td><Open onClick={() => edit.open(k)}>{v.name || "New name"}</Open></td><td className="mono">{v.address}</td></tr>)}
      </Table>
    </Panel>
    {n && <Editor title={n.name || "New name"} edit={edit} onRemove={() => update((d) => setDns(d, (x) => { x.names!.splice(i, 1); }))}>
      <Text label="Name" wide value={n.name} placeholder="tv.hotel.example" onChange={(v) => update((d) => { d.guestDns!.names![i].name = site(v); })} />
      <Text label="Address" wide mono value={n.address} placeholder="10.10.40.5" onChange={(v) => update((d) => { d.guestDns!.names![i].address = v.trim(); })} />
    </Editor>}
  </>;
}
