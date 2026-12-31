"use client";

import Link from "next/link";
import { localDateTime as when } from "../../lib/local-time";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Cable, Cloud, Download, Network, RadioTower, Router, Server, Wifi } from "lucide-react";
import { networkReport } from "../../lib/network-report";
import { api } from "../../lib/api";
import { KIND, knots, pieces, routeTo, short, span, tree, worked, type Days, type Item, type Kind, type Node, type Paths, type Port, type View, type Where } from "../../lib/equipment";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { Net3d, useSolid } from "../scene/View";
import { tally } from "../../lib/report";
import { Ranked, Spark } from "../charts";
import Report, { Chart } from "../Report";
import { Tile, usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { mbps } from "../wifi/shared";
import SocketHours from "./SocketHours";
import { Num, Open, Panel, Pick, Table, Text, Tick } from "./kit";

const icons = { switch: Network, ap: Wifi, controller: RadioTower, router: Router, gateway: Server, isp: Cloud, other: Cable };
function AssetIcon({kind}:{kind:string | null}) {
  const Icon = icons[kind as Kind] ?? Cable;
  return <Icon aria-hidden size={19} style={{verticalAlign:"middle", marginRight:8,color:"var(--accent, #167572)"}}/>;
}
function inventory(items: Item[], links: View["links"]) {
  const byId = new Map(items.map(i=>[i.id,i.name]));
  networkReport("network-as-built",[
    ["Name","Type","Asset tag","Address","Location","Model","Serial","Software","State","Last seen UTC","Cabling","Notes","Document"],
    ...items.map(i=>[i.name,KIND[i.kind],i.asBuilt?.tag,i.address,i.place || i.system?.location,i.system?.model,i.system?.serial,
      i.system?.software,i.status,i.lastSeen ? new Date(i.lastSeen).toISOString() : "",
      links.filter(l=>l.from===i.id).map(l=>l.port+" → "+(l.to && byId.get(l.to) || l.name)).join(" | "),
      i.asBuilt?.notes,i.asBuilt?.document])
  ]);
}

type Detail = Item & { list: Port[] };
const STATUS = { online: ["Working", "status-online"], offline: ["Not answering", "status-offline"], unknown: ["Not read yet", ""] } as const;
const share = (n: number | null) => (n === null ? "No checks yet" : n + "%");
const speed = (p: Port) => (!p.up ? "—" : p.mbps >= 1000 ? p.mbps / 1000 + " Gbps" : p.mbps ? p.mbps + " Mbps" : "Up");
const kbit = (v: number | null) => (v === null ? "—" : mbps(v * 1000));

/** Network → Switches and access points. Reads them over SNMP. It can change a socket's power, link and networks, each where staff allowed that. */
export default function Equipment() {
  const { token } = useCmsAuth(), [turn, again] = useState(0), q = "?n=" + turn;
  const view = usePoll<View>("/api/dm/equipment" + q, 30_000), days = usePoll<Days>("/api/dm/equipment/days?days=30&n=" + turn, 300_000), paths = usePoll<Paths>(view?.items.length ? "/api/ops/path-care" : null, 60_000);
  const [open, setOpen] = useState<string | null>(null), [form, setForm] = useState<Item | "new" | null>(null), [busy, setBusy] = useState(""), [note, say] = useState<{ text: string; bad?: boolean }>();
  useEffect(() => { setOpen(new URLSearchParams(window.location.search).get("id")); }, []);
  const [filter,filterBy] = useState(""), [search,searchFor] = useState("");
  const close = useCallback(() => setOpen(null), []), done = useCallback(() => setForm(null), []);
  if (!view) return <Panel title="Switches and access points"><div className="empty">{view === null ? <p role="alert">The service that reads switches isn’t answering. Update this server, or look at it under System, Services.</p> : "Loading…"}</div></Panel>;
  const { items, suggested } = view, off = items.filter((i) => i.status === "offline"), unread = items.filter((i) => i.status === "unknown"), faults = items.flatMap((i) => i.issues.map((f) => ({ ...f, item: i })));
  const attention = [...off.map((item) => ({ id: "off", level: "critical" as const, text: `Stopped answering ${when(item.since)}. Check its power and the cable to it.`, item })), ...faults.sort((a, b) => Number(b.level === "critical") - Number(a.level === "critical")), ...unread.filter((i) => i.problem).map((item) => ({ id: "unread", level: "warning" as const, text: item.problem!, item }))];
  const accept = async (address: string) => {
    setBusy(address); say(undefined);
    try { const i = await api<Item>(token!, "/api/dm/equipment/found", { method: "POST", body: { address } }); say(i.status === "online" ? { text: `${i.name} added and working.` } : { text: `${i.name} added, but it can’t be read yet. ${i.problem ?? ""}`, bad: true }); }
    catch (e) { say({ text: (e as Error).message, bad: true }); }
    again((n) => n + 1); setBusy("");
  };
  const query = search.trim().toLowerCase();
  const matches = items.filter(i=>(!filter || i.kind===filter) && (!query ||
    [i.name,i.address,i.place,i.system?.model,i.system?.serial,i.asBuilt?.tag,i.asBuilt?.notes].some(v=>v?.toLowerCase().includes(query))));
  const chosen = items.find((i) => i.id === open);
  return <>
    {note && <p className={"notice" + (note.bad ? " notice-error" : " notice-ok")} role={note.bad ? "alert" : "status"}>{note.text}</p>}
    {items.length > 0 && <div className="kpis">
      <Tile label="Working" value={items.filter((i) => i.status === "online").length} of={items.length} note={unread.length ? `${unread.length} not read yet` : "Read every minute"} href="#list" tone={off.length ? "bad" : undefined} />
      <Tile label="Not answering" value={off.length} note={off.length ? off.map((i) => i.name).slice(0, 2).join(", ") : "None"} href="#attention" tone={off.length ? "bad" : undefined} />
      <Tile label="Faults found" value={faults.length} note={faults.length ? "Cables, power and full sockets" : "None"} href="#attention" tone={faults.length ? "warn" : undefined} />
      <Tile label="Sockets in use" value={items.reduce((n, i) => n + (i.ports?.up ?? 0), 0)} of={items.reduce((n, i) => n + (i.ports?.total ?? 0), 0)} note="On everything that works" href="#list" />
    </div>}
    {attention.length > 0 && <Panel id="attention" title="Needs attention"><Table head={["Equipment", "What is wrong"]} empty="">{attention.map((f) => <tr key={f.item.id + f.id} onClick={() => setOpen(f.item.id)}>
      <td><Open onClick={() => setOpen(f.item.id)}>{f.item.name}</Open></td><td className="eq-text"><span className={"status " + (f.level === "critical" ? "status-offline" : "status-degraded")}>{f.level === "critical" ? "Critical" : "Warning"}</span> {f.text}</td></tr>)}</Table></Panel>}
    {suggested.length > 0 && <Panel title="Found on your network" note="Other equipment named these as neighbours. Adding one uses the same sign-in.">
      <Table head={["Name", "Address", "Plugged into", ""]} empty="">{suggested.map((s) => <tr key={s.address} style={{ cursor: "default" }}><td>{s.name}<small className="cx-hint">{KIND[s.kind]}</small></td><td className="mono">{s.address}</td><td>{s.on}, {s.port}</td>
        <td className="cx-num"><button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => void accept(s.address)}>{busy === s.address ? "Reading it…" : "Add"}</button></td></tr>)}</Table></Panel>}
    <Panel id="list" title="Network assets" action={<button type="button" className="btn btn-primary" onClick={() => setForm("new")}>Add equipment</button>}>
      <div className="cx-pad">
        <div className="cx-actions" style={{flexWrap:"wrap",justifyContent:"flex-start",gap:8}}>
          {["",...Object.keys(KIND)].map(k=><button key={k} type="button" aria-pressed={filter===k}
            className={"btn btn-sm"+(filter===k?" btn-primary":"")} onClick={()=>filterBy(k)}>
            {!!k && <AssetIcon kind={k}/>}{k?KIND[k as Kind]:"All"} · {k?items.filter(i=>i.kind===k).length:items.length}
          </button>)}
        </div>
        <div className="form-grid" style={{alignItems:"end",marginTop:12}}>
          <Text label="Find an asset" value={search} onChange={searchFor} placeholder="Name, serial, tag, location or IP" />
          <Report className="btn" title="Network equipment, as built" sub={"Prepared "+when(Date.now())} disabled={!matches.length}>{()=><>
            <div className="mr-charts">
              {([["By type",(i:Item)=>KIND[i.kind]],["By state",(i:Item)=>STATUS[i.status][0]],["By model",(i:Item)=>i.system?.model||"Not known"],["By software",(i:Item)=>i.system?.software||"Not known"],["By location",(i:Item)=>i.place||i.system?.location||"Not entered"]] as const).map(([title,of])=>
                <Chart key={title} title={title}><Ranked rows={tally(matches.map(of))} unit={["device","devices"]} empty="" /></Chart>)}
            </div>
            <Table head={["Name","Type","Address","Location","Model","Software","State"]} empty="">{matches.map(i=><tr key={i.id} style={{cursor:"default"}}>
              <td>{i.name}</td><td>{KIND[i.kind]}</td><td className="mono">{i.address}</td><td>{i.place||i.system?.location}</td><td>{i.system?.model}</td><td>{i.system?.software}</td><td>{STATUS[i.status][0]}</td></tr>)}</Table></>}</Report>
          <button className="btn" type="button" disabled={!matches.length} onClick={()=>inventory(matches,view.links)}>
            <Download aria-hidden size={17}/> Export as-built CSV ({matches.length})
          </button>
        </div>
      </div>
      <Table head={["Name", "State", "Model", "Sockets in use", "Last 30 days", "Running for"]} empty={items.length ? "No assets match these filters." : <><p>Add your main switch first. The equipment connected to it is then found for you.</p><p className="cx-hint">It needs a read-only SNMP user on the switch.</p></>}>
        {matches.map((i) => <tr key={i.id} onClick={() => setOpen(i.id)}><td><AssetIcon kind={i.kind}/><Open onClick={() => setOpen(i.id)}>{i.name}</Open><small className="cx-hint">{[KIND[i.kind], i.place].filter(Boolean).join(", ")}</small></td>
          <td><span className={"status " + (i.issues.length ? "status-degraded" : STATUS[i.status][1])}>{i.issues.length ? (i.issues.length === 1 ? "1 fault" : i.issues.length + " faults") : STATUS[i.status][0]}</span></td>
          <td>{i.system?.model || "—"}{i.system?.software && <small className="cx-hint">{i.system.software}</small>}</td><td className="cx-num">{i.ports ? `${i.ports.up} of ${i.ports.total}` : "—"}</td>
          <td><Strip days={days?.[i.id]} /></td><td className="cx-num">{i.system ? span(i.system.uptime) : "—"}</td></tr>)}</Table></Panel>
    <SocketHours items={items} />
    {items.length > 0 && <Carried data={paths} />}
    {items.length > 0 && <Wiring items={items} links={view.links} paths={paths} onOpen={setOpen} />}
    {chosen && !form && <Details key={chosen.id + turn} item={chosen} days={days?.[chosen.id]} onClose={close} onEdit={() => setForm(chosen)} onGone={(text) => { setOpen(null); say({ text }); again((n) => n + 1); }} />}
    {form && <Form item={form === "new" ? undefined : form} onClose={done} onSaved={(i) => { setForm(null); say(i.status === "online" ? { text: `${i.name} saved and working.` } : { text: `${i.name} saved, but it can’t be read yet. ${i.problem ?? ""}`, bad: true }); again((n) => n + 1); }} />}
  </>;
}

/** One bar for each of the last 30 days: full when every check was answered. */
function Strip({ days }: { days?: Days[string] }) {
  const by = new Map((days ?? []).map((d) => [d[0], d])), all = Array.from({ length: 30 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - 29 + i); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; });
  return <div className="eq-days"><span aria-hidden>{all.map((d) => { const v = by.get(d), part = v && v[1] ? v[2] / v[1] : null; return <i key={d} data-state={part === null ? "none" : part >= 0.999 ? "ok" : part >= 0.95 ? "some" : "bad"} title={d + ": " + (part === null ? "not measured" : Math.floor(part * 10_000) / 100 + "%")} />; })}</span><small>{share(worked(days))}</small></div>;
}

/** Whether each of this device's networks reaches every switch socket that should have it. */
function Carried({ data }: { data: Paths | null | undefined }) {
  const gaps = data?.networks.reduce((n, v) => n + v.missing.length, 0) ?? 0;
  if (!data) return null;
  return <Panel title={data.at === null ? "Networks across the switches" : !data.read ? "No switch says which networks it carries" : gaps ? `${gaps} ${gaps === 1 ? "socket misses" : "sockets miss"} a network` : "Every network gets through"}
    note={data.at === null ? "The first comparison runs a minute or two after a start." : "Every five minutes, this device’s networks are compared with what each switch socket carries."} action={<Link className="btn btn-sm" href="/review/automatic">Repair automatically</Link>}>
    <Table head={["Network", "VLAN", "Switches with it", "Access points with it", "Missing at"]} empty={data.at === null ? "Not compared yet." : "This device sends no network with a VLAN number to the switches."}>{data.networks.map((n) => <tr key={n.vlan} style={{ cursor: "default" }}>
      <td>{n.name}{n.guest && <small className="cx-hint">Guests</small>}</td><td className="cx-num">{n.vlan}</td><td className="cx-num">{data.read ? `${n.switches} of ${data.read}` : "—"}</td><td className="cx-num">{data.points ? `${n.points} of ${data.points}` : "—"}</td>
      <td className="eq-text">{n.missing.length ? <><span className="status status-degraded">{n.missing.some((m) => m.kind === "nowhere") ? "Every switch" : n.missing.slice(0, 3).map((m) => m.where).join(", ")}</span>{n.missing.length > 3 && ` and ${n.missing.length - 3} more`}</> : data.read ? <span className="status status-online">Nowhere</span> : "Not known"}</td></tr>)}</Table>
    {data.unread.length > 0 && <p className="cx-pad cx-hint">{data.unread.slice(0, 4).join(", ")}{data.unread.length > 4 && ` and ${data.unread.length - 4} more`} {data.unread.length === 1 ? "doesn’t" : "don’t"} say which networks {data.unread.length === 1 ? "it carries" : "they carry"}, so gaps there are not found.</p>}
  </Panel>;
}

/** Every cable the equipment reports, as a map or a list. The map follows one network, or the way to a device. */
function Wiring({ items, links, paths, onOpen }: { items: Item[]; links: View["links"]; paths: Paths | null | undefined; onOpen: (id: string) => void }) {
  const { solid, lost, button } = useSolid(), [vlan, follow] = useState(""), [at, found] = useState<string | null>(null);
  const nodes = tree(items, links), all = pieces(nodes), network = paths?.networks.find((n) => String(n.vlan) === vlan), form = JSON.stringify(all.map((p) => ({ key: p.key, parent: p.parent, kind: p.node.kind ?? "other" })));
  const shape = useMemo(() => JSON.parse(form), [form]), known = (key: string) => items.some((i) => i.id === key);
  const list = <Panel title="How it is connected" note={solid ? "Each line is a cable. Dots are measured traffic. Choose a piece to open it." : "Each line is a cable. The names are the sockets at its ends."} action={<div className="cx-buttons">
    {solid && !!paths?.networks.length && <select className="input" style={{ width: "auto" }} aria-label="Show on the map" value={network ? vlan : ""} onChange={(e) => follow(e.target.value)}><option value="">State of the equipment</option>{paths.networks.map((n) => <option key={n.vlan} value={n.vlan}>{n.name}, VLAN {n.vlan}</option>)}</select>}{button}</div>}>
    {solid ? <Net3d shape={shape} knots={knots(all, items, { ...(network && { network, unread: paths!.unread }), route: at ? routeTo(all, at) : [] })} lost={lost} open={(key) => { if (known(key)) onOpen(key); }}
      label={`${items.length} pieces of equipment and their cables. ${items.filter((i) => i.status === "offline").length} don’t answer.`} /> : <Tree nodes={nodes} onOpen={onOpen} />}</Panel>;
  const finder = <Finder onOpen={onOpen} onFound={found} map={solid} />;
  return solid ? <>{list}{finder}</> : <div className="overview-grid">{list}{finder}</div>;
}

function Tree({ nodes, onOpen }: { nodes: Node[]; onOpen: (id: string) => void }) {
  return <ul className="eq-tree">{nodes.map((n, i) => <li key={(n.id ?? n.name) + i}><div>{n.port && <small>{n.port}{n.back ? " to " + n.back : ""}</small>}<AssetIcon kind={n.kind}/>{n.id ? <Open onClick={() => onOpen(n.id!)}>{n.name}</Open> : <span>{n.name}</span>}<em>{n.id ? KIND[n.kind as Kind] : "Not added"}</em></div>{n.under.length > 0 && <Tree nodes={n.under} onOpen={onOpen} />}</li>)}</ul>;
}

/** Which socket a device is plugged into, from its hardware address. */
export function usePlugged(mac?: string) {
  const good = mac && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(mac) ? mac.toUpperCase() : null;
  const found = usePoll<Where>(good && "/api/dm/equipment/where?mac=" + good, 60_000);
  return good && found ? found[good] ?? null : found === null ? null : undefined;
}
export const plugged = (w: Where[string]) => `${w.name}, socket ${w.port}${w.label ? ` (${w.label})` : ""}${w.through ? `, through ${w.through}` : ""}`;
function Finder({ onOpen, onFound, map }: { onOpen: (id: string) => void; onFound: (id: string | null) => void; map: boolean }) {
  const [typed, setTyped] = useState(""), mac = (typed.replace(/[^0-9a-f]/gi, "").match(/.{1,2}/g) ?? []).join(":").toUpperCase(), full = mac.length === 17, found = usePlugged(full ? mac : undefined), where = found?.equipment ?? null;
  useEffect(() => onFound(where), [where, onFound]);
  return <Panel title="Find a device’s socket" note={"Type the MAC address from the device’s label or settings." + (map ? " The map lights the way to it." : "")}><div className="cx-pad"><Text label="MAC address" mono value={typed} onChange={setTyped} placeholder="AA:BB:CC:DD:EE:FF" />
    <p className="cx-hint" role="status" style={{ marginTop: 12 }}>{!full ? "Every TV, Chromecast and printer has one." : found === undefined ? "Looking…" : found === null ? "No switch has heard from that address in the last few minutes." : <Open onClick={() => onOpen(found.equipment)}>{plugged(found)}</Open>}</p></div></Panel>;
}

function Details({ item, days, onClose, onEdit, onGone }: { item: Item; days?: Days[string]; onClose: () => void; onEdit: () => void; onGone: (text: string) => void }) {
  const { token } = useCmsAuth(), [turn, again] = useState(0), at = "/api/dm/equipment/" + encodeURIComponent(item.id), d = usePoll<Detail>(at + "?n=" + turn, 30_000) ?? undefined, [picked, pick] = useState<number | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [done, setDone] = useState("");
  const run = async (work: () => Promise<unknown>) => { setBusy(true); setError(""); setDone(""); try { await work(); } catch (e) { setError((e as Error).message); } setBusy(false); };
  const now = d ?? item, s = now.system, port = d?.list.find((p) => p.index === picked);
  const restart = async () => { const r = await api<{ message: string }>(token!, at + "/restart", { method: "POST", body: { careful: false } }); setDone(r.message); };
  const facts = ([["State", STATUS[now.status][0]], ["Address", now.address], ["Place", now.place || s?.location], ["Model", s?.model || s?.description], ["Serial number", s?.serial], ["Software", s?.software], ["Running for", s && span(s.uptime)], ["Last 30 days", share(worked(days))],
    ["Power for devices", now.power.map((p) => `${p.used} of ${p.budget} W`).join(", ")], ["Read with", now.version === "3" ? "Encrypted SNMPv3" : "SNMP v2c, not encrypted"]] as [string, string | null | undefined][]).filter(([, v]) => v);
  return <Drawer title={item.name} onClose={onClose}>
    {now.problem && <p className="notice notice-error" role="alert">{now.problem}</p>}{error && <p className="notice notice-error" role="alert">{error}</p>}{done && <p className="notice notice-ok" role="status">{done}</p>}
    {now.issues.map((i) => <p key={i.id} className="notice notice-error">{i.text}</p>)}
    {now.asBuilt && <section className="cx-pad"><strong>As-built {now.asBuilt.tag}</strong>
      {now.asBuilt.notes && <p style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{now.asBuilt.notes}</p>}
      {now.asBuilt.document?.startsWith("https://") && <a className="btn btn-sm" href={now.asBuilt.document} target="_blank" rel="noopener noreferrer">Open documentation</a>}
    </section>}
    <dl className="facts">{facts.map(([k, v]) => <div key={k} style={{ display: "contents" }}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    {d && d.list.length > 0 && <><h3 className="eq-h">Sockets</h3>
      <div className="eq-face" role="group" aria-label="Sockets">{d.list.map((p) => { const bad = now.issues.some((i) => i.id.endsWith(":" + p.index) && !i.id.startsWith("power")); return <button key={p.index} type="button" aria-pressed={picked === p.index} data-state={bad ? "bad" : p.up ? "up" : p.enabled ? "empty" : "off"} aria-label={`${p.name}, ${bad ? "fault" : p.up ? speed(p) : p.enabled ? "nothing plugged in" : "switched off"}`} onClick={() => pick(picked === p.index ? null : p.index)}>{short(p.name)}</button>; })}</div>
      <ul className="eq-key"><li data-state="up">In use</li><li data-state="empty">Empty</li><li data-state="off">Switched off</li><li data-state="bad">Fault</li></ul>
      {port ? <dl className="facts">{([["Socket", port.name + (port.label ? `, ${port.label}` : "")], ["Timetable", port.resting ? "Off until its timetable switches it on" : null], ["Speed", speed(port)], ["Connected to", port.neighbour], ["Devices heard", String(port.devices)], ["Networks (VLAN)", port.networks ? port.networks.join(", ") || "None" : null], ["Into the switch", kbit(port.inMbps)], ["Out of the switch", kbit(port.outMbps)], ["Faulty packets a minute", port.errors === null ? "—" : port.errors.toLocaleString()]] as [string, string | null][]).filter(([, v]) => v).map(([k, v]) => <div key={k} style={{ display: "contents" }}><dt>{k}</dt><dd>{v}</dd></div>)}
        {port.history.length > 1 && <div style={{ display: "contents" }}><dt>Last hour</dt><dd className="eq-spark"><Spark values={port.history.map((h) => h[1] + h[2])} /></dd></div>}</dl> : <p className="cx-hint">Choose a socket to see what it carries.</p>}</>}
    <div className="cx-actions"><button type="button" className="btn btn-danger" disabled={busy} onClick={() => confirm(`Stop watching ${item.name}? Its history is deleted. The equipment itself is not changed.`) && void run(async () => { await api(token!, at, { method: "DELETE" }); onGone(item.name + " removed."); })}>Remove</button><span className="cx-grow" />
      {now.kind === "ap" && <button type="button" className="btn" disabled={busy} onClick={() => confirm(`Restart ${item.name}? Its socket loses power for 5 seconds. Guests on it are offline for a few minutes.`) && void run(restart)}>Restart</button>}
      <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => { await api(token!, at + "/check", { method: "POST" }); again((n) => n + 1); })}>{busy ? "Working…" : "Read it now"}</button><button type="button" className="btn btn-primary" onClick={onEdit}>Change</button></div>
  </Drawer>;
}

function Form({ item, onClose, onSaved }: { item?: Item; onClose: () => void; onSaved: (i: Item) => void }) {
  const { token } = useCmsAuth(), [v, set] = useState({ tag: item?.asBuilt?.tag ?? "", notes: item?.asBuilt?.notes ?? "", document: item?.asBuilt?.document ?? "", name: item?.name ?? "", kind: item?.kind ?? "switch" as Kind, place: item?.place ?? "", address: item?.address ?? "", port: item?.port ?? 161, version: item?.version ?? "3" as "2c" | "3", user: item?.user ?? "", restarts: item?.restarts ?? false, closes: item?.closes ?? false, networks: item?.networks ?? false, auth: item?.auth ?? "sha256", authKey: "", priv: item?.priv ?? "aes", privKey: "", community: "" });
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), put = (more: Partial<typeof v>) => set({ ...v, ...more }), keep = item && item.version === v.version && item.address === v.address.trim() ? "Leave empty to keep the one in use." : undefined;
  const save = async () => {
    setBusy(true); setError("");
    const { name, kind, place, address, port, version, restarts, closes, networks, user, auth, authKey, priv, privKey, community } = v;
    const body = { name, kind, place, asBuilt: { tag: v.tag, notes: v.notes, document: v.document }, address, port, version, ...(version === "3" ? { restarts: kind === "switch" && restarts, closes: kind === "switch" && closes, networks: kind === "switch" && networks, user, auth, priv, ...(authKey && { authKey }), ...(privKey && { privKey }) } : community ? { community } : {}) };
    try { onSaved(await api<Item>(token!, "/api/dm/equipment" + (item ? "/" + encodeURIComponent(item.id) : ""), { method: item ? "PATCH" : "POST", body })); } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  const secret = (label: string, key: "authKey" | "privKey" | "community", hint?: string) => <label className="field"><span>{label}</span><input className="input" type="password" autoComplete="new-password" value={v[key]} required={!keep} minLength={key === "community" ? 1 : 8} onChange={(e) => put({ [key]: e.target.value })} />{(keep ?? hint) && <small className="cx-hint">{keep ?? hint}</small>}</label>;
  return <Drawer title={item ? "Change " + item.name : "Add equipment"} onClose={onClose}><form onSubmit={(e) => { e.preventDefault(); void save(); }}>
    <div className="form-grid">
      <Text label="Name" value={v.name} onChange={(name) => put({ name })} required placeholder="Core switch" /><Pick label="Kind" value={v.kind} options={Object.entries(KIND)} onChange={(kind) => put({ kind: kind as Kind })} />
      <Text label="Place" value={v.place} onChange={(place) => put({ place })} placeholder="Floor 3 riser" /><Text label="IP address" mono value={v.address} onChange={(address) => put({ address })} required placeholder="10.10.10.2" />
      <Text label="Asset tag" value={v.tag} onChange={tag=>put({tag})} placeholder="Rack / inventory number" />
      <Text label="As-built document" value={v.document} onChange={document=>put({document})} placeholder="https://…" hint="Permanent HTTPS link without tokens or credentials." />
      <label className="span-2">Installation notes<textarea rows={3} maxLength={2000} style={{display:"block",width:"100%"}} value={v.notes} onChange={e=>put({notes:e.target.value})} placeholder="Rack, patch panel, circuit and support reference. Leave out passwords." /></label>
      <Pick label="SNMP version" value={v.version} options={[["3", "3, encrypted"], ["2c", "2c, not encrypted"]]} onChange={(version) => put({ version: version as "3" })} /><Num label="Port" value={v.port} min={1} max={65535} onChange={(port) => put({ port })} />
      {v.version === "3" ? <><Text label="User name" value={v.user} onChange={(user) => put({ user })} required wide />
        <Pick label="Sign-in type" value={v.auth} options={[["sha256", "SHA-256"], ["sha512", "SHA-512"], ["sha", "SHA-1"]]} onChange={(auth) => put({ auth })} />{secret("Sign-in password", "authKey", "At least 8 characters.")}
        <Pick label="Encryption" value={v.priv} options={[["aes", "AES-128"], ["aes256r", "AES-256 (Cisco)"], ["aes256b", "AES-256 (others)"]]} onChange={(priv) => put({ priv })} />{secret("Encryption password", "privKey", "At least 8 characters.")}</>
        : secret("Community name", "community", "Anyone on the same network can read it. Use version 3 if the equipment has it.")}
      {v.version === "3" && v.kind === "switch" && <div className="span-2"><Tick label="May restart what its sockets power" checked={v.restarts} onChange={(restarts) => put({ restarts })} hint="Switches one socket’s power off for 5 seconds, to restart an access point or Chromecast that hangs. The SNMP user needs write access to pethPsePortAdminEnable." />
        <Tick label="May switch off a socket with a stranger’s router" checked={v.closes} onChange={(closes) => put({ closes })} hint="Used when a guest’s own router hands out addresses and takes the internet away from other rooms. Never used on a socket with hotel devices behind it. The SNMP user needs write access to ifAdminStatus." />
        <Tick label="May add a missing network to a socket" checked={v.networks} onChange={(networks) => put({ networks })} hint="Used when a hotel network stops at this switch or at one access point. It only adds, and can take away only what it added. The SNMP user needs write access to dot1qVlanStaticEgressPorts." /></div>}
    </div>
    {!(v.version === "3" && v.kind === "switch" && (v.restarts || v.closes || v.networks)) && <p className="cx-hint" style={{ marginTop: 14 }}>Use a read-only account. This gateway changes no setting on the equipment.</p>}
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    <div className="cx-actions"><span className="cx-grow" /><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy}>{busy ? "Reading it…" : item ? "Save" : "Add"}</button></div>
  </form></Drawer>;
}
