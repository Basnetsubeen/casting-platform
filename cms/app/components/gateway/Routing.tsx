"use client";

import { DynamicRouting } from "./DynamicRouting";
import { Plus } from "lucide-react";
import { lineName, ROLES, site, type Plan, type Port } from "../../lib/gateway";
import { useGateway } from "./GatewayProvider";
import { Editor, List, Num, Open, Panel, Pick, Table, Text, useEditing, WithPlan } from "./kit";

const name = (p?: Port) => p ? (p.role === "WAN" ? lineName(p) : p.name || ROLES[p.role]) : "Removed port";

export function Routes() {
  return <WithPlan>{(plan) => <RouteList plan={plan} />}</WithPlan>;
}
function RouteList({ plan }: { plan: Plan }) {
  const { update, locked } = useGateway();
  const edit = useEditing<number>();
  const usable = plan.ports.filter((p) => p.role !== "HOTSPOT" && (p.staticWan || p.subnet));
  const i = edit.key ?? -1, r = plan.routes[i];
  const set = (change: (v: Plan["routes"][number]) => void) => update((d) => change(d.routes[i]));
  return <>
    <Panel title="Routes you added" note="Everything else already goes out through the internet lines."
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked || !usable.length} onClick={() => edit.add((d) => { d.routes.push({ portId: usable[0].portId, destination: "", gateway: "", metric: 100 }); }, plan.routes.length)}><Plus size={15} /> Add route</button>}>
      <Table head={["Destination", "Through", "Next router", "Second router", "Metric"]} empty={usable.length ? "No static routes. Add one to reach a network behind another router." : "Routes need a port with a fixed address."}>
        {plan.routes.map((v, k) => <tr key={k} onClick={() => edit.open(k)}><td className="mono"><Open onClick={() => edit.open(k)}>{v.destination || "New route"}</Open></td><td>{name(plan.ports.find((p) => p.portId === v.portId))}</td><td className="mono">{v.gateway}</td><td className="mono">{v.alternate ?? "—"}</td><td>{v.metric}</td></tr>)}
      </Table>
    </Panel>
    <DynamicRouting plan={plan} />
    {r && <Editor title={r.destination ? "Route to " + r.destination : "New route"} edit={edit} onRemove={() => update((d) => { d.routes.splice(i, 1); })}>
      <Text label="Destination network" wide mono value={r.destination} placeholder="172.16.0.0/16" onChange={(v) => set((x) => { x.destination = v.trim(); })} />
      <Pick label="Through" wide value={r.portId} options={usable.map((p) => [p.portId, name(p)])} onChange={(v) => set((x) => { x.portId = v; })} />
      <Text label="Next router" mono value={r.gateway} placeholder="10.10.40.254" onChange={(v) => set((x) => { x.gateway = v.trim(); })} />
      <Text label="Second router (optional)" mono value={r.alternate ?? ""} hint="Shares the traffic. Its health is not checked." onChange={(v) => set((x) => { if (v.trim()) x.alternate = v.trim(); else delete x.alternate; })} />
      <Num label="Metric" value={r.metric} min={1} max={65535} hint="The lowest number wins when two routes match." onChange={(v) => set((x) => { x.metric = v; })} />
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
  return <>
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
