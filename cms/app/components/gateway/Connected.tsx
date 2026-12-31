"use client";

import Link from "next/link";
import { useState } from "react";
import { api } from "../../lib/api";
import { nameOf, networksOf } from "../../lib/gateway";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { mbps } from "../wifi/shared";
import { plugged, usePlugged } from "./Equipment";
import { useGateway } from "./GatewayProvider";
import { Open, Panel, Pick, Table, Text, WithPlan } from "./kit";

type Heard = { neighbours: { address: string; mac: string; port: string; active: boolean }[] };
type Managed = { name: string; kind: string; brand: string; model?: string; mac?: string; ip: string; roomNumber?: string };
type Session = { mac: string; room: string | null; label: string; now: { downKbps: number; upKbps: number } | null };
type Security = { status: { isolated: { mac: string; until: number | null }[] } };
type Traffic = { seconds: number; devices: { ip: string; down: number; up: number }[] };
type Sort = "unknown" | "hotel" | "guest";
type Row = { key: string; mac: string; address: string; net: string; active: boolean; sort: Sort; name: string; about: string; rate: { down: number; up: number } | null; until: boolean; named: boolean };
const KINDS: Record<string, string> = { tv: "TV", "cast-dongle": "Chromecast", stb: "TV box" };
const FILTER: Record<"all" | Sort, string> = { all: "All", unknown: "Not recognised", hotel: "Hotel devices", guest: "Guest devices" };
const PAGE = 100;
/** Phones and laptops make up an address like this for privacy, and change it. */
export const madeUp = (mac: string) => (parseInt(mac.slice(0, 2), 16) & 2) === 2;

/** Network → Connected devices. */
export default function Connected() {
  return <WithPlan>{() => <Devices />}</WithPlan>;
}
function Devices() {
  const { token } = useCmsAuth(), { plan } = useGateway(), d = plan!;
  const [turn, again] = useState(0), q = "?n=" + turn;
  const heard = usePoll<Heard>("/api/network/gateway/tables" + q, 15_000), managed = usePoll<Managed[]>("/api/dm/devices", 60_000), sessions = usePoll<Session[]>("/api/wifi/sessions?active=1", 15_000);
  const allowed = usePoll<{ mac: string; name: string }[]>("/api/wifi/allowed-devices", 60_000), known = usePoll<{ mac: string; name: string }[]>("/api/network/known-devices" + q, 60_000);
  const security = usePoll<Security>("/api/security" + q, 30_000), traffic = usePoll<Traffic>("/api/security/traffic", 30_000);
  const [find, setFind] = useState(""), [net, setNet] = useState(() => (typeof location === "undefined" ? "" : new URLSearchParams(location.search).get("net") ?? "")), [sort, setSort] = useState<"all" | Sort>("all"), [shown, more] = useState(PAGE), [picked, pick] = useState<string[]>([]);
  const [editing, edit] = useState<Row | null>(null), [name, setName] = useState(""), [busy, setBusy] = useState(false), [note, say] = useState<{ text: string; bad?: boolean }>();
  const socket = usePlugged(editing?.mac);
  if (!heard) return <Panel title="Devices"><div className="empty">{heard === null ? <p role="alert">The gateway can’t say what is connected right now.</p> : "Loading…"}</div></Panel>;

  const by = <T extends { mac?: string }>(list: T[] | null | undefined) => new Map((list ?? []).flatMap((v) => (v.mac ? [[v.mac.toLowerCase(), v] as const] : [])));
  const dm = by(managed), online = by(sessions), free = by(allowed), names = by(known), held = by(security?.status.isolated), use = new Map((traffic?.seconds ? traffic.devices : []).map((v) => [v.ip, v]));
  const nets = networksOf(d), guest = new Set(nets.filter((n) => n.role === "HOTSPOT").map((n) => n.id));
  const rows = heard.neighbours.filter((n) => nets.some((v) => v.id === n.port)).map((n): Row => {
    const mac = n.mac.toLowerCase(), m = dm.get(mac), s = online.get(mac), f = free.get(mac), k = names.get(mac), u = use.get(n.address), onGuest = guest.has(n.port);
    const who: Pick<Row, "sort" | "name" | "about"> = m ? { sort: "hotel", name: m.name, about: [KINDS[m.kind] ?? "Device", m.roomNumber && "room " + m.roomNumber].filter(Boolean).join(", ") } : k ? { sort: "hotel", name: k.name, about: "Named by staff" }
      : f ? { sort: "hotel", name: f.name, about: "Allowed without sign-in" } : onGuest ? { sort: "guest", name: s?.label || "Guest device", about: s ? (s.room ? "Signed in, room " + s.room : "Signed in") : sessions === null ? "Sign-in not known" : "Not signed in" }
      : { sort: "unknown", name: "Not recognised", about: madeUp(mac) ? "Hides its real address, like a phone" : "Nobody has named it" };
    return { key: mac + n.address + n.port, mac, address: n.address, net: n.port, active: n.active, ...who, rate: s?.now ? { down: s.now.downKbps, up: s.now.upKbps } : u ? { down: u.down * 1000, up: u.up * 1000 } : null, until: held.has(mac), named: !!k };
  });
  const order = { unknown: 0, hotel: 1, guest: 2 }, needle = find.trim().toLowerCase();
  const near = rows.filter((r) => (!net || r.net === net) && (!needle || [r.name, r.about, r.address, r.mac, nameOf(d, r.net)].some((v) => v.toLowerCase().includes(needle))));
  const list = near.filter((r) => sort === "all" || r.sort === sort).sort((a, b) => order[a.sort] - order[b.sort] || a.name.localeCompare(b.name, undefined, { numeric: true }) || a.address.localeCompare(b.address, undefined, { numeric: true }));
  const chosen = list.filter((r) => picked.includes(r.key)), missing = [managed === null && "TVs and Chromecasts", sessions === null && "guest sign-ins", allowed === null && "allowed devices", known === null && "names from staff"].filter(Boolean);
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true); say(undefined);
    try { await work(); say({ text: done }); pick([]); edit(null); } catch (e) { say({ text: (e as Error).message, bad: true }); }
    again((n) => n + 1); setBusy(false);
  };
  const post = (path: string, body: object) => api(token!, path, { method: "POST", body });
  const isolate = (which: Row[]) => confirm(`Cut ${which.length === 1 ? which[0].address : which.length + " devices"} off until someone lets ${which.length === 1 ? "it" : "them"} back in? ${which.length === 1 ? "It loses" : "They lose"} the internet and every hotel network.`)
    && void run(async () => { for (const r of which) await post("/api/security/isolate", { mac: r.mac, ip: r.address, minutes: null }); }, which.length === 1 ? "Cut off." : `${which.length} devices cut off.`);
  const open = (r: Row) => { edit(r); setName(r.named ? r.name : ""); say(undefined); };
  const recognised = chosen.filter((r) => r.sort === "unknown");
  return <>
    {missing.length > 0 && <p className="notice notice-error" role="alert">Couldn’t read {missing.join(" or ")}, so some devices may look unrecognised.</p>}
    {note && !editing && <p className={"notice" + (note.bad ? " notice-error" : " notice-ok")} role={note.bad ? "alert" : "status"}>{note.text}</p>}
    <section className="panel">
      <div className="cx-tools"><input className="input" type="search" aria-label="Find a device" placeholder="Name, room, IP or MAC address" value={find} onChange={(e) => { setFind(e.target.value); more(PAGE); }} />
        <Pick label="Network" value={net} none="All networks" options={nets.map((n) => [n.id, n.name] as [string, string])} onChange={(v) => { setNet(v); more(PAGE); }} /></div>
      <div className="cx-tools" role="group" aria-label="Kind">{(Object.keys(FILTER) as ("all" | Sort)[]).map((k) => <button key={k} type="button" className="btn btn-sm" aria-pressed={sort === k} onClick={() => { setSort(k); more(PAGE); }}>{FILTER[k]} {(k === "all" ? near.length : near.filter((r) => r.sort === k).length).toLocaleString()}</button>)}</div>
      {chosen.length > 0 && <div className="cx-tools" role="region" aria-label="Chosen devices"><strong>{chosen.length} chosen</strong>
        <button type="button" className="btn btn-sm" disabled={busy || !recognised.length} onClick={() => void run(() => post("/api/network/known-devices", { devices: recognised.map((r) => ({ mac: r.mac, name: "Hotel device " + r.mac.slice(-5) })) }), `${recognised.length} marked as hotel devices. Open one to give it a better name.`)}>Mark as hotel devices</button>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => isolate(chosen)}>Cut off for 1 hour</button><button type="button" className="btn btn-sm" onClick={() => pick([])}>Clear</button></div>}
      <Table head={["", "Device", "Network", "Address", "Using now", "State"]} empty={rows.length ? "No device matches." : "Nothing is connected."}>{list.slice(0, shown).map((r) => <tr key={r.key} onClick={() => open(r)}>
        <td onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`Choose ${r.name}, ${r.address}`} checked={picked.includes(r.key)} onChange={(e) => pick(e.target.checked ? [...picked, r.key] : picked.filter((k) => k !== r.key))} /></td>
        <td><Open onClick={() => open(r)}>{r.name}</Open><small className="cx-hint" style={{ display: "block" }}>{r.about}</small></td><td>{nameOf(d, r.net)}</td><td className="mono">{r.address}<small className="cx-hint" style={{ display: "block" }}>{r.mac}</small></td>
        <td className="cx-num">{r.rate ? <>{mbps(r.rate.down)}<small className="cx-hint" style={{ display: "block" }}>{mbps(r.rate.up)} up</small></> : "—"}</td>
        <td><span className={"status " + (r.until ? "status-offline" : r.sort === "unknown" ? "status-degraded" : r.active ? "status-online" : "")}>{r.until ? "Cut off" : r.active ? "Active" : "Seen earlier"}</span></td></tr>)}</Table>
      {list.length > shown && <div className="cx-tools"><span className="cx-hint">{shown} of {list.length.toLocaleString()}</span><span className="cx-grow" /><button type="button" className="btn btn-sm" onClick={() => more(shown + PAGE)}>Show more</button></div>}
    </section>
    {editing && <Drawer title={editing.name} onClose={() => edit(null)}>
      <dl className="facts">{[["Network", nameOf(d, editing.net)], ["IP address", editing.address], ["MAC address", editing.mac], ["About", editing.about], ...(socket ? [["Plugged into", plugged(socket)]] : [])].map(([k, v]) => <div key={k} style={{ display: "contents" }}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {note && <p className={"notice" + (note.bad ? " notice-error" : " notice-ok")} role="alert">{note.text}</p>}
      {(editing.sort === "unknown" || editing.named) && <form onSubmit={(e) => { e.preventDefault(); void run(() => post("/api/network/known-devices", { devices: [{ mac: editing.mac, name }] }), `Saved as ${name.trim()}.`); }}>
        <Text label="Name" value={name} onChange={setName} required placeholder="Bar till" hint={madeUp(editing.mac) ? "This device made up its address, so the name may stop matching when it changes." : "Name it if it belongs to the hotel. It then stops showing as not recognised."} />
        <div className="cx-actions">{editing.named && <button type="button" className="btn" disabled={busy} onClick={() => void run(() => post("/api/network/known-devices/forget", { macs: [editing.mac] }), "Name removed.")}>Remove name</button>}<span className="cx-grow" /><button className="btn btn-primary" disabled={busy}>Save name</button></div></form>}
      {editing.sort === "guest" && <p className="cx-hint">Speed, data and blocks for one guest device are under <Link href="/gateway/devices">Online now</Link>.</p>}
      <div className="cx-actions">{editing.until ? <button type="button" className="btn" disabled={busy} onClick={() => void run(() => api(token!, "/api/security/isolate/" + encodeURIComponent(editing.mac), { method: "DELETE" }), "Connected again.")}>Connect it again</button>
        : <button type="button" className="btn btn-danger" disabled={busy} onClick={() => isolate([editing])}>Cut off for 1 hour</button>}</div>
    </Drawer>}
  </>;
}
