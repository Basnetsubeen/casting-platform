"use client";

import { useState } from "react";
import { Download, Plus } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { api } from "../../lib/api";
import { address, bytes, freeVpnAddress, lines, nameOf, networksOf, portableProfile, rename, SUBNET, usedBy, type Net, type Vpn as VpnPlan } from "../../lib/gateway";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import Drawer from "../Drawer";
import { GATEWAY, useGateway } from "../gateway/GatewayProvider";
import { Editor, List, Num, Open, Panel, Table, Text, Tick, useEditing, WithPlan } from "../gateway/kit";
import { useLiveSecurity } from "./Policies";
import Tunnels from "./Tunnels";

type Keys = { privateKey: string; publicKey: string; gatewayKey: string };
const START: VpnPlan = { port: 51821, subnet: "10.99.0.0/24", staff: [], sites: [] };

export default function Vpn() {
  return <WithPlan>{() => <><VpnPage /><Tunnels /></>}</WithPlan>;
}
export function Access({ nets, value, onChange }: { nets: Net[]; value: string[]; onChange: (v: string[]) => void }) {
  return <fieldset className="span-2 cx-plain"><legend className="cx-label">Can reach everything on</legend><p className="cx-hint">For one service only, leave the network unticked and add a policy that starts from this VPN.</p>
    {nets.map((n) => <Tick key={n.id} label={n.name + ", " + n.subnet} checked={value.includes(n.id)} onChange={(on) => onChange(on ? [...value, n.id] : value.filter((v) => v !== n.id))} />)}</fieldset>;
}
function VpnPage() {
  const { plan, state, update, locked } = useGateway();
  const { token } = useCmsAuth();
  const live = useLiveSecurity();
  const staff = useEditing<number>(), sites = useEditing<number>(), setup = useEditing<true>();
  const [adding, setAdding] = useState(false), [gatewayKey, setGatewayKey] = useState(""), [error, setError] = useState("");
  const d = plan!, vpn = d.vpn;
  if (!vpn) return <Panel title="WireGuard is off"><div className="empty"><p>Staff can reach the hotel’s systems from outside, and hotels can be linked, over an encrypted WireGuard tunnel.</p>
    <button type="button" className="btn btn-primary" disabled={locked} onClick={() => update((x) => { x.vpn = structuredClone(START); })}>Set up VPN</button></div></Panel>;
  const seen = (key: string) => {
    if (!state!.config.vpn || ![...state!.config.vpn.staff, ...state!.config.vpn.sites].some((p) => p.publicKey === key)) return <span className="muted">Not applied</span>;
    const p = live?.peers?.find((v) => v.publicKey === key);
    if (!live?.peers) return <span className="muted">Not known</span>;
    if (!p?.lastSeen) return <span className="muted">Never</span>;
    // A tunnel in use renews itself every two minutes.
    const on = Date.now() - p.lastSeen < 180_000;
    return <span className={"status " + (on ? "status-online" : "")}>{on ? "Connected" : new Date(p.lastSeen).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</span>;
  };
  const traffic = (key: string) => { const p = live?.peers?.find((v) => v.publicKey === key); return p ? "↓ " + bytes(p.tx) + " ↑ " + bytes(p.rx) : "—"; };
  const nets = networksOf(d).filter((n) => n.role !== "HOTSPOT");
  const person = vpn.staff[staff.key ?? -1], hotel = vpn.sites[sites.key ?? -1];
  const names = (ids: string[]) => ids.map((id) => nameOf(d, id)).join(", ") || <span className="status status-degraded">Nothing yet</span>;
  return <>
    <Panel title="Staff access" note="One profile for each person and device. Remove it when they leave." action={<button type="button" className="btn btn-primary btn-sm" disabled={locked} onClick={() => setAdding(true)}><Plus size={15} /> Add person</button>}>
      <Table head={["Name", "Address", "Can reach", "Last connected", "Traffic"]} empty="Nobody can connect yet.">
        {vpn.staff.map((p, k) => <tr key={p.publicKey} onClick={() => staff.open(k)}><td><Open onClick={() => staff.open(k)}>{p.name}</Open></td><td className="mono">{p.address}</td><td style={{ whiteSpace: "normal" }}>{names(p.access)}</td><td>{seen(p.publicKey)}</td><td>{traffic(p.publicKey)}</td></tr>)}
      </Table>
    </Panel>
    <Panel title="Linked sites" note="Connect another hotel or a head office. Each side adds the other’s key." action={<button type="button" className="btn btn-primary btn-sm" disabled={locked} onClick={() => sites.add((x) => { x.vpn!.sites.push({ name: "", publicKey: "", networks: [], access: [] }); }, vpn.sites.length)}><Plus size={15} /> Link a site</button>}>
      <Table head={["Name", "Their networks", "Can reach here", "Last connected", "Traffic"]} empty="No linked sites.">
        {vpn.sites.map((p, k) => <tr key={k} onClick={() => sites.open(k)}><td><Open onClick={() => sites.open(k)}>{p.name || "New site"}</Open></td><td className="mono">{p.networks.join(", ")}</td><td style={{ whiteSpace: "normal" }}>{names(p.access)}</td><td>{seen(p.publicKey)}</td><td>{traffic(p.publicKey)}</td></tr>)}
      </Table>
    </Panel>
    <Panel title="This gateway" action={<div className="cx-buttons"><button type="button" className="btn btn-sm" disabled={locked} onClick={() => setup.open(true)}>Edit</button>
      <button type="button" className="btn btn-sm btn-danger" disabled={locked} onClick={() => { if (confirm("Turn the VPN off and remove every profile? People will need new ones. Policies for the VPN are removed too.")) update((x) => { delete x.vpn; x.rules = x.rules.filter((r) => ![r.from, r.to].some((s) => /^vpn($|:)/.test(s))); }); }}>Turn off</button></div>}>
      <dl className="facts cx-pad"><dt>Port</dt><dd>UDP {vpn.port}</dd><dt>VPN addresses</dt><dd className="mono">{vpn.subnet}</dd><dt>This gateway’s key</dt>
        <dd>{gatewayKey ? <span className="mono cx-key">{gatewayKey}</span> : <button type="button" className="btn btn-sm" onClick={() => { setError(""); api<Keys>(token!, GATEWAY + "/vpn-key", { method: "POST", body: {} }).then((k) => setGatewayKey(k.gatewayKey), (e: Error) => setError(e.message)); }}>Show key</button>}{error && <span className="cx-bar-error" role="alert"> {error}</span>}</dd></dl>
    </Panel>
    {setup.key && <Editor title="VPN settings" edit={setup}>
      <Num label="Port" value={vpn.port} min={1024} max={65535} hint="Profiles already given out stop working when this changes." onChange={(v) => update((x) => { x.vpn!.port = v; })} />
      <Text label="VPN addresses" mono value={vpn.subnet} onChange={(v) => update((x) => { x.vpn!.subnet = v.trim(); })} /></Editor>}
    {person && <Editor title={person.name} edit={staff} blocked={usedBy(d, "vpn:" + person.name)} onRemove={() => update((x) => { x.vpn!.staff.splice(staff.key!, 1); })}>
      <Text label="Name" value={person.name} onChange={(v) => update((x) => { rename(x, "vpn:" + person.name, "vpn:" + v); x.vpn!.staff[staff.key!].name = v; })} />
      <Text label="Address" mono value={person.address} onChange={(v) => update((x) => { x.vpn!.staff[staff.key!].address = v.trim(); })} />
      <Access nets={nets} value={person.access} onChange={(v) => update((x) => { x.vpn!.staff[staff.key!].access = v; })} />
      <p className="cx-hint span-2">Their profile can’t be shown again. If a device is lost, remove this person and add them again. After changing what they can reach, give them a new profile.</p>
    </Editor>}
    {hotel && <Editor title={hotel.name || "New site"} edit={sites} blocked={hotel.name ? usedBy(d, "vpn:" + hotel.name) : undefined} onRemove={() => update((x) => { x.vpn!.sites.splice(sites.key!, 1); })}>
      <Text label="Name" wide value={hotel.name} placeholder="Head office" onChange={(v) => update((x) => { rename(x, "vpn:" + hotel.name, "vpn:" + v); x.vpn!.sites[sites.key!].name = v; })} />
      <Text label="Their key" wide mono value={hotel.publicKey} onChange={(v) => update((x) => { x.vpn!.sites[sites.key!].publicKey = v.trim(); })} />
      <Text label="Their address and port" wide mono value={hotel.endpoint ?? ""} placeholder="vpn.example.com:51821" hint="Leave empty when the other side connects to this hotel." onChange={(v) => update((x) => { const s = x.vpn!.sites[sites.key!]; if (v.trim()) s.endpoint = v.trim().toLowerCase(); else delete s.endpoint; })} />
      <List label="Their networks" wide mono value={hotel.networks} placeholder="172.20.0.0/16" onChange={(v) => update((x) => { x.vpn!.sites[sites.key!].networks = v; })} />
      <Access nets={nets} value={hotel.access} onChange={(v) => update((x) => { x.vpn!.sites[sites.key!].access = v; })} />
    </Editor>}
    {adding && <AddPerson vpn={vpn} nets={nets} onClose={() => setAdding(false)} />}
  </>;
}

function AddPerson({ vpn, nets, onClose }: { vpn: VpnPlan; nets: Net[]; onClose: () => void }) {
  const { plan, update } = useGateway();
  const { token } = useCmsAuth();
  const fixed = lines(plan!).find((p) => p.staticWan?.address)?.staticWan?.address.split("/")[0] ?? "";
  const [name, setName] = useState(""), [host, setHost] = useState(fixed), [access, setAccess] = useState<string[]>([]), [error, setError] = useState(""), [busy, setBusy] = useState(false), [profile, setProfile] = useState("");
  // The private half is made on the gateway, shown here once and never saved.
  const make = async () => {
    setBusy(true); setError("");
    try {
      if (!SUBNET.test(vpn.subnet)) throw Error("Set the VPN addresses first.");
      const keys = await api<Keys>(token!, GATEWAY + "/vpn-key", { method: "POST", body: {} });
      const next = structuredClone(plan!);
      next.vpn!.staff.push({ name: name.trim(), publicKey: keys.publicKey, address: freeVpnAddress(vpn), access });
      update((x) => { x.vpn!.staff = next.vpn!.staff; });
      setProfile(portableProfile(next, next.vpn!.staff.length - 1, keys, host.trim().toLowerCase()));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const save = () => {
    const url = URL.createObjectURL(new Blob([profile], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url; a.download = "hotel-vpn-" + name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-") + ".conf"; a.click();
    URL.revokeObjectURL(url);
  };
  const finish = () => { if (confirm("Has the profile been saved? It can’t be shown again.")) onClose(); };
  if (profile) return <Drawer title={"Profile for " + name.trim()} onClose={finish}>
    <p>Open the WireGuard app on their phone and scan this, or save the file for a computer.</p>
    <div className="cx-qr"><QRCodeSVG value={profile} size={232} marginSize={2} title="VPN profile" /></div>
    <p className="notice">Anyone with this profile can connect as {name.trim()}. It is shown once and isn’t saved here.</p>
    <p className="cx-hint">It starts working after you review and apply the change below.</p>
    <div className="cx-actions"><button type="button" className="btn" onClick={save}><Download size={15} /> Save file</button><span className="cx-grow" /><button type="button" className="btn btn-primary" onClick={finish}>Done</button></div>
  </Drawer>;
  return <Drawer title="Add person" onClose={onClose}>
    <form onSubmit={(e) => { e.preventDefault(); void make(); }}>
      <div className="form-grid">
        <Text label="Name and device" wide value={name} placeholder="Night manager laptop" onChange={setName} />
        <Text label="This hotel’s public address or name" wide mono value={host} placeholder="vpn.hotel.example" hint={"What the internet provider gave this hotel. If a router sits in front, forward UDP " + vpn.port + " to this gateway (" + address(vpn.subnet, 1) + " is only used inside the VPN)."} onChange={setHost} />
        <Access nets={nets} value={access} onChange={setAccess} />
      </div>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <div className="cx-actions"><span className="cx-grow" /><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || !name.trim() || !host.trim() || !access.length}>{busy ? "Making the key…" : "Create profile"}</button></div>
    </form>
  </Drawer>;
}
