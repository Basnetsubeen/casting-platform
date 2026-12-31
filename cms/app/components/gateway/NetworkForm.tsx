"use client";

import Link from "next/link";
import { useState } from "react";
import { address, defaultPool, guestPool, freePorts, freeVlan, gatewayOf, isSocket, kindOfNew, lineName, lines, moveNetwork, networksOf, placeOf, portNumber, reach, removeNetwork, ROLES, setNative, setReach, setSockets, setSubnet, setVlan, settingsOf, site, SUBNET, usedBy, type Net, type NetSettings, type NewNetwork, type Plan, type Tag } from "../../lib/gateway";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import type { Area } from "../wifi/shared";
import { putInArea } from "./areas";
import { useGateway } from "./GatewayProvider";
import { Editor, LeasePick, List, Num, Pick, Text, Tick, type useEditing } from "./kit";

const KINDS: [NewNetwork["kind"], string, string][] = [
  ["GUEST", "Guest network", "Guests sign in on a page before they get internet."],
  ["LAN", "Private network", "Cameras, door locks, offices or phones. Kept apart from guests."],
  ["TV", "TV network", "TVs, Chromecasts and set-top boxes. No internet unless you allow it."],
  ["APPS", "Container network", "For software that runs on this device, such as a link to the property system. It needs no port."],
];
/** Whether devices get their address here. Guests do unless it is switched off; elsewhere it takes a range as well. */
export const hands = (n: Net) => isSocket(n) && n.role !== "PMS" && n.settings.dhcp !== false && (n.role === "HOTSPOT" || !!n.settings.pool);
export const setDhcp = (d: Plan, id: string, on: boolean) => { const n = networksOf(d).find((v) => v.id === id)!, s = n.settings; delete s.relay; if (!on) s.dhcp = false; else { delete s.dhcp; if (n.role !== "HOTSPOT") s.pool ??= defaultPool(s.subnet!); } };
const Part = ({ title, children }: { title: string; children: React.ReactNode }) => <fieldset className="cx-sub cx-plain span-2"><legend className="cx-subhead">{title}</legend><div className="form-grid">{children}</div></fieldset>;

/** Everything about one network, on one screen, for a new one and for one that is there already. */
export default function NetworkForm({ edit, fresh, guest, areas, onSaved }: { edit: ReturnType<typeof useEditing<string>>; fresh?: boolean; guest?: boolean; areas?: Area[] | null; onSaved: () => void }) {
  const { plan, state, update, areaWish, wishArea } = useGateway(), d = plan!, nets = networksOf(d), n = nets.find((v) => v.id === edit.key);
  if (!n) return null;
  const s = n.settings, users = usedBy(d, n.id), kind = kindOfNew(n), movable = n.role !== "CORPORATE" && n.role !== "PMS", inside = !isSocket(n), good = SUBNET.test(n.subnet);
  const set = (change: (v: NetSettings) => void) => update((v) => change(settingsOf(v, n.id)!));
  /** For changes that can give the network another id. The panel stays on it. */
  const become = (change: (v: Plan) => string) => { const copy = structuredClone(d), id = change(copy); update((v) => { change(v); }); wishArea(n.id, null); if (areaWish[n.id] !== undefined) wishArea(id, areaWish[n.id]); edit.move(id); };
  const port = d.ports.find((p) => p.portId === n.portId)!, tagged = n.vlan !== undefined;
  const label = (id: string) => "Port " + portNumber(id), ways = new Map<string, string>();
  for (const p of d.ports) {
    const mine = p.portId === n.portId && !inside, free = freePorts(d).includes(p) || (mine && (p.tags?.length ?? 1) === 1);
    if (!isSocket(p) || !(mine || free || p.role === "VLAN_TRUNK")) continue;
    ways.set("v" + p.portId, label(p.portId) + ", on a VLAN");
    if (free) ways.set("p" + p.portId, label(p.portId) + ", the whole port");
  }
  const sockets = (s as Tag).ports ?? [], more = [...sockets, ...freePorts(d).map((p) => p.portId)].sort(), plain = nets.find((v) => v.portId === n.portId && v.vlan === port.native && v.vlan !== undefined);
  const nat = (d.nat ?? []).filter((r) => r.from === n.id), fixed = lines(d).filter((p) => p.staticWan), wans = lines(d).map(lineName).join(" or ");
  const free = good ? 2 ** (32 - Number(n.subnet.split("/")[1])) - 3 : 0, applied = networksOf(state!.config).some((v) => v.id === n.id);
  const link = (label: string): [string, string] => label.startsWith("Policy") || label.startsWith("Zone") ? ["/security/policies", label] : label.startsWith("Route") ? ["/network/routes", label] : label.startsWith("Router") || label.startsWith("Dynamic") ? ["/network/routes", label]
    : label.startsWith("Source") ? ["/security/nat", label] : label.startsWith("VPN") ? ["/security/vpn", label] : label.startsWith("TV multicast") ? ["/network/multicast", label] : label.startsWith("IPv6") ? ["/network/networks", label] : ["/security/sd-wan", label];
  return <Editor title={fresh ? (guest ? "New guest network" : "New network") : n.name} edit={edit} blocked={fresh ? undefined : [...users, ...(n.role === "CORPORATE" ? ["the staff network, which every hotel needs"] : [])]} onRemove={fresh ? undefined : () => update((v) => removeNetwork(v, n.id))}>
    {fresh && !guest && <div className="cx-choices span-2" style={{ marginBottom: 0 }}>{KINDS.map(([id, title, text]) => <label key={id} className="cx-choice"><input type="radio" name="kind" checked={kind === id} disabled={!isSocket({ portId: n.portId }) && id !== "APPS" && !freePorts(d).length && !d.ports.some((p) => p.role === "VLAN_TRUNK" && isSocket(p))}
      onChange={() => become((v) => moveNetwork(v, n.id, { kind: id }))} /><span><strong>{title}</strong>{text}</span></label>)}</div>}
    <Text label="Name" value={s.name ?? ""} wide={fresh || !movable} placeholder={inside ? "Property system link" : kind === "GUEST" ? "Conference" : kind === "TV" ? "Tower TVs" : n.role === "CORPORATE" ? ROLES.CORPORATE : "Cameras"} onChange={(v) => set((x) => { if (v) x.name = v; else delete x.name; })} />
    {!fresh && movable && <Pick label="Type" value={kind} options={KINDS.filter(([id]) => id === kind || !users.length).map(([id, title]) => [id, title])} hint={users.length ? "To change it, first change what uses this network." : undefined} onChange={(v) => become((x) => moveNetwork(x, n.id, { kind: v as "LAN" }))} />}
    {movable && <Tick label="Network is on" checked={!s.off} onChange={(v) => set((x) => { if (v) delete x.off; else x.off = true; })} hint={s.off ? "Nothing on it can connect. Its settings are kept." : undefined} />}

    {inside ? <p className="cx-hint span-2">Choose which containers use it under <Link href="/network/containers">Containers</Link>. They get their addresses from this device, and policies treat them like any other network.</p> : <Part title="Interface">
      {movable ? <Pick label="Connects through" wide={!tagged} value={(tagged ? "v" : "p") + n.portId} options={[...ways]} onChange={(v) => become((x) => moveNetwork(x, n.id, { on: v.slice(1), vlan: v[0] === "v" ? n.vlan ?? freeVlan(x) : undefined }))} />
        : <p className="cx-hint span-2">{placeOf(n)}. Move it to another port under <Link href="/network/interfaces">Interfaces and IPs</Link>.</p>}
      {tagged && <Num label="VLAN" min={1} max={4094} value={n.vlan} hint={"Set the same number on the switch behind port " + portNumber(n.portId) + "."} onChange={(v) => {
        // Two networks can't share a number, even for one keystroke, or both would answer to it.
        if (v < 1 || v > 4094 || nets.some((o) => o.vlan === v)) return;
        become((x) => { setVlan(x, n.id, v); return "vlan" + v; });
      }} />}
      {tagged && <Tick label={"Devices on port " + portNumber(n.portId) + " need no VLAN number"} checked={port.native === n.vlan} onChange={(on) => update((v) => setNative(v, n.id, on))}
        hint={plain && plain.id !== n.id ? "Now it is " + plain.name + ". Only one network on a port can have this." : "The switch must then send this network without a number too."} />}
      {movable && <div className="span-2"><strong className="cx-label">Bridge: other ports on this network</strong>
        {more.length ? <div className="cx-inline">{more.map((id) => <label key={id} className="cx-tick"><input type="checkbox" checked={sockets.includes(id)} onChange={(e) => { const next = e.target.checked ? [...sockets, id] : sockets.filter((v) => v !== id); become((v) => setSockets(v, n.id, next)); }} /><span>{label(id)}</span></label>)}</div> : null}
        <p className="cx-hint">{more.length ? "What you plug into them joins this network, as on a switch. No VLAN number is needed there." : "Every other port is in use. Set one to Unused under Interfaces and IPs to add it here."}</p></div>}
    </Part>}

    <Part title="Addresses">
      <Text label="Network" mono value={n.subnet} placeholder="10.20.0.0/22" hint={good && free > 0 ? free.toLocaleString() + " addresses for devices." : "Write it like 10.20.0.0/22."} onChange={(v) => update((x) => setSubnet(x, n.id, v.trim()))} />
      {inside ? <p className="cx-hint">This device answers on {good ? address(n.subnet, 1) : "the first address"}, which containers use as their gateway.</p>
        : <div style={{ display: "contents" }} onBlur={() => { if (s.gateway === "") set((x) => { delete x.gateway; }); }}>
          <Text label="Default gateway" mono value={s.gateway ?? (good ? address(n.subnet, 1) : "")} hint="This device’s own address on the network." onChange={(v) => set((x) => { x.gateway = v.trim(); if (good && x.gateway === address(n.subnet, 1)) delete x.gateway; })} /></div>}
      {!inside && n.role !== "HOTSPOT" && <List label="Also answers on" mono value={s.also} placeholder="10.20.0.254" hint="Optional. More addresses of this device in the same range, for equipment that still points at an old router." onChange={(v) => set((x) => { if (v.length) x.also = v; else delete x.also; })} />}
    </Part>

    {!inside && n.role !== "PMS" && <Part title="DHCP">
      <Tick label="Give devices an address" checked={hands(n)} onChange={(on) => update((v) => setDhcp(v, n.id, on))} hint={hands(n) ? undefined : s.relay ? "Another server gives them: " + s.relay.join(" and ") + "." : "Devices need a fixed address, or another DHCP server on this network."} />
      {hands(n) && n.role === "HOTSPOT" && <Tick label="Choose the range and lease time" checked={!!s.pool} onChange={(on) => { if (!on && (s.pool?.options || s.pool?.reserved) && !confirm("This also removes its options and reserved addresses.")) return; set((x) => { if (on) x.pool = guestPool(x.subnet!); else delete x.pool; }); }} hint={s.pool ? undefined : "Now guests get addresses from the whole network, for 4 hours."} />}
      {hands(n) && s.pool && <>
        <Text label="First address" mono value={s.pool.start} onChange={(v) => set((x) => { x.pool!.start = v.trim(); })} />
        <Text label="Last address" mono value={s.pool.end} onChange={(v) => set((x) => { x.pool!.end = v.trim(); })} />
        <LeasePick value={s.pool.lease} onChange={(v) => set((x) => { x.pool!.lease = v; })} />
        {n.role !== "HOTSPOT" ? <List label="Name servers (DNS)" mono value={s.pool.dns} placeholder="The internet line’s own" onChange={(v) => set((x) => { if (v.length) x.pool!.dns = v; else delete x.pool!.dns; })} /> : <span />}
      </>}
      {n.role !== "HOTSPOT" && <Tick label="Only known devices may connect" checked={!!s.known} onChange={(on) => set((x) => { if (on) x.known = true; else delete x.known; })}
        hint={s.pool?.reserved?.length ? s.pool.reserved.length + (s.pool.reserved.length === 1 ? " device is" : " devices are") + " on the list. Any other gets no address and reaches nothing past this network." : "The list is the devices with a reserved address. Reserve one first."} />}
      <p className="cx-hint span-2">Reserved addresses, options and who has an address now are under <Link href={"/network/dhcp?open=" + n.id}>DHCP</Link>.</p>
    </Part>}

    {n.role !== "PMS" && <Part title="Internet and NAT">
      <Tick label="Devices can use the internet" checked={n.internet} onChange={(v) => set((x) => { x.internet = v; })} hint={n.role === "HOTSPOT" ? "Guests still sign in first." : undefined} />
      <Tick label="NAT: share the hotel’s internet address" checked={s.nat !== false} onChange={(on) => set((x) => { if (on) delete x.nat; else x.nat = false; })} hint={s.nat === false ? "Devices keep their own addresses. Your internet provider needs a route back to this network." : undefined} />
      {s.nat !== false && (nat.length > 1 || (!nat.length && !fixed.length) ? <p className="cx-hint span-2">{nat.length ? "It leaves as " + nat.map((r) => r.address).join(" or ") + "." : "It leaves with the address of " + (wans || "the internet line") + ". To give it one of its own, a line needs a fixed address."} <Link href="/security/nat">NAT</Link></p>
        : <Text label="Leaves as" mono wide value={nat[0]?.address ?? ""} placeholder={"The address of " + wans} hint={<>An address from {lineName(fixed.find((p) => p.portId === nat[0]?.wan) ?? fixed[0])}, {(fixed.find((p) => p.portId === nat[0]?.wan) ?? fixed[0])?.staticWan?.address}. <Link href="/security/nat">NAT and port forwarding</Link></>}
          onChange={(v) => update((x) => { const list = (x.nat ??= []), i = list.findIndex((r) => r.from === n.id); if (!v.trim()) { if (i >= 0) list.splice(i, 1); } else if (i >= 0) list[i].address = v.trim(); else list.push({ name: n.name, from: n.id, wan: fixed[0].portId, address: v.trim() }); if (!list.length) delete x.nat; })} />)}
      {n.role === "HOTSPOT" ? <>
        <Tick label="Share one speed budget between guests" checked={!!s.qos} onChange={(on) => set((x) => { if (on) x.qos = { downKbps: 100000, upKbps: 20000, priorityKbps: 25000 }; else delete x.qos; })} hint="Each guest still keeps the limit of their plan." />
        {s.qos && <><Num label="Download (Mbps)" value={s.qos.downKbps / 1000} onChange={(v) => set((x) => { x.qos!.downKbps = Math.round(v * 1000); })} />
          <Num label="Upload (Mbps)" value={s.qos.upKbps / 1000} onChange={(v) => set((x) => { x.qos!.upKbps = Math.round(v * 1000); })} />
          <Num label="Plans served first, from (Mbps)" wide value={s.qos.priorityKbps / 1000} onChange={(v) => set((x) => { x.qos!.priorityKbps = Math.round(v * 1000); })} /></>}</>
        : <><Tick label="Limit the speed of this network" checked={!!s.limit} onChange={(on) => set((x) => { if (on) x.limit = { downKbps: 100000, upKbps: 20000 }; else delete x.limit; })} hint="To and from the internet, for all its devices together." />
          {s.limit && <><Num label="Download (Mbps)" value={s.limit.downKbps / 1000} onChange={(v) => set((x) => { x.limit!.downKbps = Math.round(v * 1000); })} />
            <Num label="Upload (Mbps)" value={s.limit.upKbps / 1000} onChange={(v) => set((x) => { x.limit!.upKbps = Math.round(v * 1000); })} /></>}</>}
    </Part>}

    {n.role === "HOTSPOT" && <Part title="Hotspot">
      <Tick label="Captive portal: guests sign in first" checked={s.signIn !== false} onChange={(on) => set((x) => { if (on) delete x.signIn; else x.signIn = false; })}
        hint={s.signIn === false ? "Everyone who joins goes straight online. Blocked devices stay blocked." : <Link href="/gateway/portals">Design the page guests see</Link>} />
      {s.signIn !== false && <AreaPick n={n} applied={applied} areas={areas} onSaved={onSaved} />}
      <List label="Websites guests can open before sign-in" wide value={s.preAuthSites} placeholder="pay.example.com, www.hotel.example" hint="For a payment page, an app sign-in or the hotel’s own site. Each name covers everything under it. Only secure pages open."
        onChange={(v) => set((x) => { if (v.length) x.preAuthSites = v.map(site); else delete x.preAuthSites; })} />
      <List label="Secure addresses guests can open before sign-in" wide mono value={s.preAuthHttps} placeholder="Public IPv4 addresses" onChange={(v) => set((x) => { if (v.length) x.preAuthHttps = v; else delete x.preAuthHttps; })} />
      <p className="cx-hint span-2">Printers and other devices that can’t sign in go under <Link href="/gateway/allowed">Allowed devices</Link>.</p>
    </Part>}

    {!["PMS", "HOTSPOT"].includes(n.role) && <Part title="May open connections to">
      {nets.filter((o) => o.id !== n.id && !["HOTSPOT", "PMS"].includes(o.role)).map((o) => { const to = reach(d, n.id, o.id);
        return <Tick key={o.id} label={o.name} checked={to === "yes"} hint={to === "some" ? "Only some services, by policy." : undefined} onChange={(on) => update((v) => setReach(v, n.id, o.id, on))} />; })}
      {(n.role === "LAN" || n.role === "IPTV") && !inside && <Tick label="Access points and switches here may ask who to let in" checked={!!s.access} onChange={(v) => set((x) => { if (v) x.access = true; else delete x.access; })} hint={<>For <Link href="/gateway/keys">Wi-Fi keys and device access</Link>. The staff network can always ask.</>} />}
      <p className="cx-hint span-2">Each network you tick becomes a policy. For single services, use <Link href="/security/policies">Policies</Link>.</p>
    </Part>}

    {!!users.length && !fresh && <Part title="Used by"><ul className="cx-plainlist span-2">{users.map((v) => { const [to, text] = link(v); return <li key={v}><Link href={to}>{text}</Link></li>; })}</ul></Part>}
  </Editor>;
}

/** Which service area a guest network belongs to. For a network that is live it is saved straight away. For a new one it waits until the network is kept. */
function AreaPick({ n, applied, areas, onSaved }: { n: Net; applied: boolean; areas?: Area[] | null; onSaved: () => void }) {
  const { token } = useCmsAuth(), { areaWish, wishArea } = useGateway(), [busy, setBusy] = useState(false), [note, setNote] = useState("");
  if (!areas) return <p className="cx-hint span-2">{areas === null ? "The service areas can’t be read right now." : "Reading the service areas…"}</p>;
  const mine = areas.find((a) => applied ? a.bindings.some((b) => b.network === n.id) : a.id === areaWish[n.id]);
  const move = async (to: string) => {
    if (!applied) return wishArea(n.id, to || null);
    setBusy(true); setNote("");
    try { await putInArea(token!, areas, n, to); setNote("Saved."); } catch (e) { setNote((e as Error).message); }
    setBusy(false); onSaved();
  };
  return <fieldset className="cx-plain span-2" disabled={busy}><Pick label="Service area" value={mine?.id ?? ""} none="None: the hotel’s own page and sign-in" options={areas.map((a) => [a.id, a.name])} onChange={(v) => void move(v)}
    hint={<>Decides the page, plans and codes guests get here. {mine ? (mine.rememberDays ? `Devices are remembered for ${mine.rememberDays} ${mine.rememberDays === 1 ? "day" : "days"}. ` : "Devices sign in again each time. ") : ""}{applied ? "Saved straight away." : "Saved when you keep the new network."} <Link href="/gateway/areas">Edit areas</Link></>} />{note && <p role="status" className="cx-hint">{note}</p>}</fieldset>;
}
