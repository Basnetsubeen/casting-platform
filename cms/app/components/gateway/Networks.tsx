"use client";

import Link from "next/link";
import { useState } from "react";
import { Plus } from "lucide-react";
import { addNetwork, address, defaultPool, freePorts, isSocket, kindOf, placeOf, freeSubnet, freeVlan, networksOf, portNumber, reach, removeNetwork, ROLES, setReach, setVlan, settingsOf, SUBNET, toGuest, usedBy, type Net, type NetSettings, type NewNetwork } from "../../lib/gateway";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import type { Area } from "../wifi/shared";
import Drawer from "../Drawer";
import Ipv6 from "./Ipv6";
import { useGateway } from "./GatewayProvider";
import { Editor, List, Num, Open, Panel, Pick, Table, Text, Tick, useEditing, WithPlan } from "./kit";
import { site } from "../../lib/gateway";

/** Who gives devices on a network their address. */
const range = (n: Net) => n.settings.dhcp === false ? null : n.settings.pool ? n.settings.pool.start + " – " + n.settings.pool.end : n.role === "HOTSPOT" && SUBNET.test(n.subnet) ? address(n.subnet, 10) + " – " + address(n.subnet, -6) : null;
const Off = () => <span className="muted">Off</span>;

/** Management → Networks and VLANs. `guest` shows only the networks with a sign-in page, for the gateway pages. */
export default function Networks({ guest = false }: { guest?: boolean }) {
  return <WithPlan>{(plan) => <><NetworkList guest={guest} />{!guest && <Ipv6 plan={plan} />}</>}</WithPlan>;
}
function NetworkList({ guest }: { guest: boolean }) {
  const { plan, state, update, locked } = useGateway();
  const [saved, setSaved] = useState(0), areas = usePoll<Area[]>("/api/wifi/areas?" + saved);
  const edit = useEditing<string>();
  const [adding, setAdding] = useState(false);
  const nets = networksOf(plan!).filter((n) => !guest || n.role === "HOTSPOT");
  const n = nets.find((v) => v.id === edit.key);
  const set = (change: (v: NetSettings) => void) => update((d) => change(settingsOf(d, edit.key!)!));
  const active = (id: string) => networksOf(state!.config).some((v) => v.id === id);
  return <>
    <Panel title={guest ? "Guest networks" : "Networks"} note={guest ? undefined : "New connections between networks are blocked until a policy allows them."}
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked} onClick={() => setAdding(true)}><Plus size={15} /> {guest ? "New guest network" : "Add network"}</button>}>
      <Table head={["Name", "Type", "Connects through", "Network", "DHCP", "Captive portal", "NAT", "Internet", "Service area"]} empty={guest ? "No guest network yet." : "No networks yet. Add one to get started."}>
        {nets.map((v) => <tr key={v.id} onClick={() => edit.open(v.id)}>
          <td><Open onClick={() => edit.open(v.id)}>{v.name}</Open>{v.settings.off && <span className="status status-offline">Switched off</span>}</td><td>{kindOf(v)}</td>
          <td>{placeOf(v)}</td><td className="mono">{v.subnet}</td>
          <td className="mono">{range(v) ?? <Off />}</td><td>{v.role === "HOTSPOT" && v.settings.signIn !== false ? "On" : <Off />}</td><td>{v.role === "PMS" || v.settings.nat === false ? <Off /> : "On"}</td>
          <td>{v.role === "PMS" ? <span className="muted">Never</span> : v.internet ? "Yes" : <span className="muted">No</span>}</td>
          <td onClick={(e) => e.stopPropagation()}>{v.role !== "HOTSPOT" ? <span className="muted">—</span> : !active(v.id) ? <span className="muted">After you apply</span>
            : <Link href="/gateway/areas">{areas?.find((a) => a.bindings.some((b) => b.network === v.id))?.name ?? "No area yet"}</Link>}</td>
        </tr>)}
      </Table>
    </Panel>
    {adding && <AddNetwork guest={guest} onClose={() => setAdding(false)} onAdd={(v) => { edit.add((d) => { addNetwork(d, v); }, addNetwork(structuredClone(plan!), v)); setAdding(false); }} />}
    {n && <Editor title={n.name} edit={edit} blocked={[...usedBy(plan!, n.id), ...(n.role === "CORPORATE" ? ["the staff network, which every hotel needs"] : [])]} onRemove={() => update((d) => removeNetwork(d, n.id))}>
      <Text label="Name" wide={n.vlan === undefined || !isSocket(n)} value={n.settings.name ?? ""} placeholder={ROLES[n.role]} onChange={(v) => set((x) => { if (v) x.name = v; else delete x.name; })} />
      {n.vlan !== undefined && isSocket(n) && <Num label="VLAN" min={1} max={4094} value={n.vlan} hint={"Set the same number on the switch behind port " + portNumber(n.portId) + "."} onChange={(v) => {
        // Two networks can't share a number, even for one keystroke, or both would answer to it.
        if (networksOf(plan!).some((o) => o.vlan === v)) return;
        update((d) => setVlan(d, n.id, v)); edit.move("vlan" + v);
      }} />}
      <Text label="Network" wide mono value={n.subnet} placeholder="10.20.0.0/22" hint={SUBNET.test(n.subnet) ? "This device answers on " + address(n.subnet, 1) + "." : "Write it like 10.20.0.0/22."}
        onChange={(v) => set((x) => { x.subnet = v; })} />
      {n.role !== "PMS" && n.role !== "CORPORATE" && <Tick label="Network is on" checked={!n.settings.off} onChange={(v) => set((x) => { if (v) delete x.off; else x.off = true; })} hint={n.settings.off ? "Nothing on it can connect. Its settings are kept." : undefined} />}
      {n.role !== "PMS" && <Tick label="Devices can use the internet" checked={n.internet} onChange={(v) => set((x) => { x.internet = v; })} hint={n.role === "HOTSPOT" ? "Guests still sign in first." : undefined} />}
      {(n.role === "LAN" || n.role === "IPTV") && isSocket(n) && <Tick label="Access points and switches here may ask who to let in" checked={!!n.settings.access} onChange={(v) => set((x) => { if (v) x.access = true; else delete x.access; })} hint={<>For <Link href="/gateway/keys">Wi-Fi keys and device access</Link>. The staff network can always ask.</>} />}
      {!isSocket(n) && <p className="cx-hint span-2">Choose which containers use it under <Link href="/network/containers">Containers</Link>. They get their addresses from this device, and policies treat them like any other network.</p>}
      {n.role !== "PMS" && isSocket(n) && <Tick label="DHCP: give devices an address" checked={!!range(n)}
        onChange={(on) => set((x) => { if (!on) x.dhcp = false; else { delete x.dhcp; if (n.role !== "HOTSPOT") x.pool ??= defaultPool(x.subnet!); } })}
        hint={range(n) ? <Link href="/network/dhcp">Options and reserved addresses are under DHCP</Link> : "Devices need a fixed address, or another DHCP server on this network."} />}
      {n.role === "HOTSPOT" && n.settings.dhcp !== false && <Tick label="Choose the address range" checked={!!n.settings.pool} onChange={(on) => set((x) => { if (on) x.pool = defaultPool(x.subnet!); else delete x.pool; })} />}
      {n.settings.pool && n.settings.dhcp !== false && <><Text label="First address" mono value={n.settings.pool.start} onChange={(v) => set((x) => { x.pool!.start = v.trim(); })} />
        <Text label="Last address" mono value={n.settings.pool.end} onChange={(v) => set((x) => { x.pool!.end = v.trim(); })} /></>}
      {n.role === "HOTSPOT" && <Tick label="Captive portal: guests sign in first" checked={n.settings.signIn !== false} onChange={(on) => set((x) => { if (on) delete x.signIn; else x.signIn = false; })}
        hint={n.settings.signIn === false ? "Everyone who joins goes straight online. Blocked devices stay blocked." : <Link href="/gateway/portals">Design the page guests see</Link>} />}
      {n.role === "LAN" && isSocket(n) && <Tick label="Captive portal: people sign in first" checked={false} hint={usedBy(plan!, n.id).length ? "First change what uses this network: " + usedBy(plan!, n.id).join(", ") + "." : "This makes it a guest network. Its devices can no longer reach other networks."}
        onChange={() => { if (!usedBy(plan!, n.id).length) update((d) => toGuest(d, n.id)); }} />}
      {n.role !== "PMS" && <Tick label="NAT: share the hotel’s internet address" checked={n.settings.nat !== false} onChange={(on) => set((x) => { if (on) delete x.nat; else x.nat = false; })}
        hint={n.settings.nat === false ? "Devices keep their own addresses. Your internet provider needs a route back to this network." : undefined} />}
      {n.role === "HOTSPOT" && n.settings.signIn !== false && <AreaPick n={n} ready={active(n.id)} areas={areas} onSaved={() => setSaved((v) => v + 1)} />}
      {!["PMS", "HOTSPOT"].includes(n.role) && <fieldset className="cx-sub cx-plain span-2"><legend className="cx-subhead">May open connections to</legend>
        {networksOf(plan!).filter((o) => o.id !== n.id && !["HOTSPOT", "PMS"].includes(o.role)).map((o) => { const to = reach(plan!, n.id, o.id);
          return <Tick key={o.id} label={o.name} checked={to === "yes"} hint={to === "some" ? "Only some services, by policy." : undefined} onChange={(on) => update((d) => setReach(d, n.id, o.id, on))} />; })}
        <p className="cx-hint">Each tick is a policy. For single services, use <Link href="/security/policies">Policies</Link>.</p></fieldset>}
      {n.role === "HOTSPOT" && <>
        <Tick label="Share one speed budget between guests" checked={!!n.settings.qos} onChange={(on) => set((x) => { if (on) x.qos = { downKbps: 100000, upKbps: 20000, priorityKbps: 25000 }; else delete x.qos; })} hint="Each guest still keeps the limit of their plan." />
        {n.settings.qos && <><Num label="Download (Mbps)" value={n.settings.qos.downKbps / 1000} onChange={(v) => set((x) => { x.qos!.downKbps = Math.round(v * 1000); })} />
          <Num label="Upload (Mbps)" value={n.settings.qos.upKbps / 1000} onChange={(v) => set((x) => { x.qos!.upKbps = Math.round(v * 1000); })} />
          <Num label="Plans served first, from (Mbps)" wide value={n.settings.qos.priorityKbps / 1000} onChange={(v) => set((x) => { x.qos!.priorityKbps = Math.round(v * 1000); })} /></>}
        <List label="Websites guests can open before sign-in" wide value={n.settings.preAuthSites} placeholder="pay.example.com, www.hotel.example" hint="For a payment page, an app sign-in or the hotel’s own site. Each name covers everything under it. Only secure pages open."
          onChange={(v) => set((x) => { if (v.length) x.preAuthSites = v.map(site); else delete x.preAuthSites; })} />
        <List label="Secure addresses guests can open before sign-in" wide mono value={n.settings.preAuthHttps} placeholder="Public IPv4 addresses" onChange={(v) => set((x) => { if (v.length) x.preAuthHttps = v; else delete x.preAuthHttps; })} />
      </>}
    </Editor>}
  </>;
}

/** Which service area a guest network belongs to. It is saved straight away, because areas are not part of the gateway's draft. */
function AreaPick({ n, ready, areas, onSaved }: { n: Net; ready: boolean; areas?: Area[] | null; onSaved: () => void }) {
  const { token } = useCmsAuth(), [busy, setBusy] = useState(false), [note, setNote] = useState("");
  const mine = areas?.find((a) => a.bindings.some((b) => b.network === n.id));
  const move = async (to: string) => {
    if (!token) return;
    const save = (a: Area, bindings: Area["bindings"]) => { const { id, passwordNow: _now, brand, ...rest } = a; return api(token, "/api/wifi/areas/" + id, { method: "PUT", body: { ...rest, bindings, brand: brand && { url: brand.url, fallback: brand.fallback } } }); };
    const next = areas!.find((a) => a.id === to);
    setBusy(true); setNote("");
    try {
      if (mine) await save(mine, mine.bindings.filter((b) => b.network !== n.id));
      // Without this the network would be left in no area when the new one refuses it.
      if (next) await save(next, [...next.bindings, { network: n.id, subnet: n.subnet }]).catch(async (e) => { if (mine) await save(mine, mine.bindings); throw e; });
      setNote("Saved.");
    } catch (e) { setNote((e as Error).message); }
    setBusy(false); onSaved();
  };
  if (!ready || !areas) return <p className="cx-hint span-2">{ready ? "Reading the service areas…" : "After you apply, choose its service area here."}</p>;
  return <fieldset className="cx-plain span-2" disabled={busy}><Pick label="Service area" value={mine?.id ?? ""} none="None: the hotel’s own page and sign-in" options={areas.map((a) => [a.id, a.name])} onChange={(v) => void move(v)}
    hint={<>Decides the page, plans and codes guests get here. Saved straight away. <Link href="/gateway/areas">Edit areas</Link></>} />{note && <p role="status" className="cx-hint">{note}</p>}</fieldset>;
}

const KINDS: [NewNetwork["kind"], string, string][] = [
  ["GUEST", "Guest network", "Guests sign in on a page before they get internet."],
  ["LAN", "Private network", "Cameras, door locks, offices or phones. Kept apart from guests."],
  ["TV", "TV network", "TVs, Chromecasts and set-top boxes. No internet unless you allow it."],
  ["APPS", "Container network", "For software that runs on this device, such as a link to the property system. It needs no port."],
];
function AddNetwork({ guest, onClose, onAdd }: { guest: boolean; onClose: () => void; onAdd: (v: NewNetwork) => void }) {
  const plan = useGateway().plan!;
  const trunks = plan.ports.filter((p) => p.role === "VLAN_TRUNK" && isSocket(p)), spare = freePorts(plan);
  const ways: [string, string][] = [...trunks.map((p): [string, string] => ["v" + p.portId, "Port " + portNumber(p.portId) + ", on a VLAN"]),
    ...spare.flatMap((p): [string, string][] => [["v" + p.portId, "Port " + portNumber(p.portId) + " (unused), on a VLAN"], ["p" + p.portId, "Port " + portNumber(p.portId) + " (unused), the whole port"]])];
  const [kind, setKind] = useState<NewNetwork["kind"]>("GUEST"), [name, setName] = useState(""), [way, setWay] = useState(ways[0]?.[0] ?? "");
  const [vlan, setVlanId] = useState(freeVlan(plan)), [subnet, setSubnet] = useState(freeSubnet(plan));
  const inside = kind === "APPS", tagged = !inside && way.startsWith("v");
  const problem = !inside && !way ? "Every port is in use. Free one under Interfaces and IPs." : !name.trim() ? "Give the network a name." : !SUBNET.test(subnet) ? "Write the network like 10.20.0.0/22."
    : tagged && (vlan < 1 || vlan > 4094 || plan.ports.some((p) => p.vlanIds.includes(vlan))) ? "Choose a VLAN number nobody uses." : "";
  return <Drawer title={guest ? "New guest network" : "Add network"} onClose={onClose}>
    <form onSubmit={(e) => { e.preventDefault(); if (!problem) onAdd({ kind, name: name.trim(), on: way.slice(1), vlan: tagged ? vlan : undefined, subnet }); }}>
      {!guest && <div className="cx-choices">{KINDS.map(([id, title, text]) => <label key={id} className="cx-choice"><input type="radio" name="kind" checked={kind === id} onChange={() => setKind(id)} /><span><strong>{title}</strong>{text}</span></label>)}</div>}
      <div className="form-grid">
        <Text label="Name" wide value={name} placeholder={inside ? "Property system link" : kind === "GUEST" ? "Conference" : kind === "LAN" ? "Cameras" : "Tower TVs"} onChange={setName} />
        {!inside && <Pick label="Connects through" wide={!tagged} value={way} options={ways} onChange={setWay} />}
        {tagged && <Num label="VLAN" min={1} max={4094} value={vlan} onChange={setVlanId} />}
        <Text label="Network" wide mono value={subnet} onChange={setSubnet} hint={!SUBNET.test(subnet) ? undefined : inside ? "This device answers on " + address(subnet, 1) + ", and containers get the addresses after it." : "Devices get addresses from " + address(subnet, 10) + " to " + address(subnet, -6) + "."} />
      </div>
      {kind === "GUEST" && <p className="cx-hint">It starts with the hotel’s own sign-in page. After you apply, give it a page of its own under Captive portals.</p>}
      <div className="cx-actions"><span className="cx-hint cx-grow" role="status">{problem}</span><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={!!problem}>Continue</button></div>
    </form>
  </Drawer>;
}
