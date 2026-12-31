"use client";

import { Plus } from "lucide-react";
import { lineName, lines, nameOf, networksOf, type Net, type Peer, type Plan, type Routing } from "../../lib/gateway";
import { useLiveSecurity } from "../security/Policies";
import { SharedKey } from "../security/Tunnels";
import { useGateway } from "./GatewayProvider";
import { Editor, List, Num, Open, Panel, Pick, Table, Text, Tick, useEditing } from "./kit";

const KIND = { ospf: "OSPF", bgp: "BGP" };
const ago = (s: number | null) => s === null ? "—" : s < 3600 ? Math.floor(s / 60) + " min" : s < 86400 ? Math.floor(s / 3600) + " h" : Math.floor(s / 86400) + (s < 172800 ? " day" : " days");

function Ticks({ legend, hint, nets, value, onChange }: { legend: string; hint: string; nets: Pick<Net, "id" | "name" | "subnet">[]; value: string[]; onChange: (v: string[]) => void }) {
  return <fieldset className="cx-plain"><legend className="cx-label">{legend}</legend><p className="cx-hint">{hint}</p>
    {nets.map((n) => <Tick key={n.id} label={n.name + ", " + n.subnet} checked={value.includes(n.id)} onChange={(on) => onChange(on ? [...value, n.id] : value.filter((v) => v !== n.id))} />)}</fieldset>;
}

/** Routes this gateway learns from other routers, and what it tells them. */
export default function DynamicRouting({ plan }: { plan: Plan }) {
  const { update, locked, state } = useGateway(), live = useLiveSecurity(), edit = useEditing<number>();
  const r = plan.routing, nets = networksOf(plan).filter((n) => n.role !== "HOTSPOT");
  const links = (plan.tunnels ?? []).filter((t) => t.inside).map((t) => ({ id: "ipsec" + t.id, name: (t.name || "IPsec link") + " (IPsec)", subnet: t.inside! }));
  const set = (change: (v: Routing) => void) => update((d) => { change(d.routing!); if (!d.routing!.ospf && !d.routing!.bgp) delete d.routing; });
  const home = nets.find((n) => n.role === "CORPORATE") ?? nets[0];
  const start = (change: (v: Routing) => void) => update((d) => { d.routing = { share: [], accept: [] }; change(d.routing); });
  const ospf = (v: Routing) => { v.ospf = { networks: home ? [home.id] : [], area: 0, key: "" }; }, bgp = (v: Routing) => { v.bgp = { as: 65000, peers: [] }; };
  if (!r) return <Panel title="Routes from other routers"><div className="empty"><p>This gateway can learn the way to other networks from a head office, provider or core router, and tell them about the hotel’s networks.</p>
    <div className="cx-buttons" style={{ justifyContent: "center" }}><button type="button" className="btn" disabled={locked || !nets.length} onClick={() => start(ospf)}>Set up OSPF</button><button type="button" className="btn" disabled={locked} onClick={() => start(bgp)}>Set up BGP</button></div></div></Panel>;

  const now = state?.config.routing ? live?.routing : null, peers = r.bgp?.peers ?? [], p = peers[edit.key ?? -1];
  const setPeer = (change: (v: Peer) => void) => set((v) => change(v.bgp!.peers[edit.key!]));
  const sides: [string, string][] = [...nets.map((n): [string, string] => [n.id, n.name + ", " + n.subnet]), ...lines(plan).filter((l) => l.staticWan).map((l): [string, string] => [l.portId, lineName(l)]), ...links.map((l): [string, string] => [l.id, l.name + ", " + l.subnet])];
  const status = (v: Peer) => {
    if (!state?.config.routing?.bgp?.peers.some((o) => o.address === v.address)) return <span className="muted">Not applied</span>;
    const n = now?.neighbours.find((o) => o.kind === "bgp" && o.address === v.address);
    return n ? <span className={"status " + (n.up ? "status-online" : "status-offline")}>{n.up ? "Connected" : "Down"}</span> : <span className="muted">Not known</span>;
  };
  const near = now?.neighbours.filter((n) => n.kind === "ospf") ?? [];
  return <>
    <Panel title="Routes from other routers" note="Other routers can never move the hotel’s own networks, the guests’ network or the way to the internet."
      action={<button type="button" className="btn btn-sm" disabled={locked} onClick={() => update((d) => { delete d.routing; })}>Stop using this</button>}>
      <fieldset className="cx-plain cx-pad" disabled={locked}><div className="form-grid">
        <Ticks legend="Other routers hear about" hint="Guest networks are never shared." nets={nets} value={r.share} onChange={(v) => set((x) => { x.share = v; })} />
        <List label="Other routers may tell us about" mono value={r.accept} placeholder="172.20.0.0/16" hint="Anything outside these networks is refused. Smaller parts of them are fine." onChange={(v) => set((x) => { x.accept = v; })} />
        <Tick label="Use OSPF" checked={!!r.ospf} onChange={(on) => set((x) => { if (on) ospf(x); else delete x.ospf; })} hint="For routers inside the hotel or company." />
        <Tick label="Use BGP" checked={!!r.bgp} onChange={(on) => set((x) => { if (on) bgp(x); else delete x.bgp; })} hint="For a provider, a data centre or a cloud." />
      </div></fieldset>
    </Panel>
    {r.ospf && <Panel title="OSPF" note="The other router needs the same area and key.">
      <fieldset className="cx-plain cx-pad" disabled={locked}><div className="form-grid">
        <Ticks legend="Other routers are on" hint="Only these are listened to. An IPsec link is listed once it has an address of its own." nets={[...nets, ...links]} value={r.ospf.networks} onChange={(v) => set((x) => { x.ospf!.networks = v; })} />
        <Num label="Area" min={0} max={4294967295} value={r.ospf.area} hint="0 unless the company uses several." onChange={(v) => set((x) => { x.ospf!.area = v; if (!v) delete x.ospf!.kind; })} />
        {r.ospf.area > 0 && <Pick label="Kind of area" value={r.ospf.kind ?? ""} options={[["", "Ordinary"], ["stub", "Stub"], ["nssa", "Not so stubby (NSSA)"]]} hint="It has to be the same on every router in the area." onChange={(v) => set((x) => { if (v) x.ospf!.kind = v as "stub"; else delete x.ospf!.kind; })} />}
        <SharedKey path="/routing-key" min={8} max={16} set={!!r.ospf.key} onKey={(key) => set((x) => { x.ospf!.key = key; })} />
      </div></fieldset>
      <Table head={["Router", "Status", "For"]} empty={now ? "No other router has answered yet. Check its area, its key and that it is on the same network." : "Not known yet. Apply the change first."}>
        {near.map((n) => <tr key={n.address} style={{ cursor: "default" }}><td className="mono">{n.address}</td><td><span className={"status " + (n.up ? "status-online" : "status-offline")}>{n.up ? "Connected" : "Connecting"}</span></td><td>{ago(n.seconds)}</td></tr>)}
      </Table>
    </Panel>}
    {r.bgp && <Panel title="BGP" action={<button type="button" className="btn btn-primary btn-sm" disabled={locked || peers.length >= 16 || !sides.length} onClick={() => edit.add((d) => { d.routing!.bgp!.peers.push({ name: "", network: home?.id ?? sides[0][0], address: "", as: 65001 }); }, peers.length)}><Plus size={15} /> Add router</button>}>
      <fieldset className="cx-plain cx-pad" disabled={locked}><div className="form-grid"><Num label="This hotel’s AS number" min={1} max={4294967294} value={r.bgp.as} hint="64512 to 65534 are free for private use." onChange={(v) => set((x) => { x.bgp!.as = v; })} /></div></fieldset>
      <Table head={["Name", "Address", "AS", "On", "Status", "Routes heard"]} empty="No routers yet.">
        {peers.map((v, k) => <tr key={k} onClick={() => edit.open(k)}><td><Open onClick={() => edit.open(k)}>{v.name || "New router"}</Open></td><td className="mono">{v.address}</td><td>{v.as}</td><td>{nameOf(plan, v.network)}</td><td>{status(v)}</td>
          <td>{now?.neighbours.find((o) => o.kind === "bgp" && o.address === v.address)?.routes ?? "—"}</td></tr>)}
      </Table>
    </Panel>}
    {now && now.total > 0 && <Panel title="Routes heard" note={now.total > now.routes.length ? `The first ${now.routes.length} of ${now.total.toLocaleString()}.` : undefined}>
      <Table head={["Network", "Next router", "From", "Used"]} empty="">
        {now.routes.map((v) => <tr key={v.kind + v.to} style={{ cursor: "default" }}><td className="mono">{v.to}</td><td className="mono">{v.via}</td><td>{KIND[v.kind]}</td><td>{v.used ? "Yes" : <span className="muted">No, refused or not the best way</span>}</td></tr>)}
      </Table>
    </Panel>}
    {p && <Editor title={p.name || "New router"} edit={edit} onRemove={() => set((x) => { x.bgp!.peers.splice(edit.key!, 1); })}>
      <Text label="Name" wide value={p.name} placeholder="Head office" onChange={(v) => setPeer((x) => { x.name = v; })} />
      <Pick label="It is on" wide value={p.network} options={sides} onChange={(v) => setPeer((x) => { x.network = v; })} />
      <Text label="Its address" mono value={p.address} placeholder="10.10.40.254" onChange={(v) => setPeer((x) => { x.address = v.trim(); })} />
      <Num label="Its AS number" min={1} max={4294967294} value={p.as} onChange={(v) => setPeer((x) => { x.as = v; })} />
      <SharedKey key={edit.key} path="/routing-key" min={8} max={16} set={!!p.key} onKey={(key) => setPeer((x) => { x.key = key; })} />
    </Editor>}
  </>;
}
