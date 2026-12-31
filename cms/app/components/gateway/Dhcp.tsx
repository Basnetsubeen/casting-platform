"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { api } from "../../lib/api";
import { address, DHCP_OPTIONS, gatewayOf, guestPool, isSocket, networksOf, placeOf, readReserved, reserve, settingsOf, SUBNET, type Net, type Pool } from "../../lib/gateway";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import type { Area } from "../wifi/shared";
import { madeUp } from "./Connected";
import { useGateway } from "./GatewayProvider";
import { Editor, hours, LeasePick, List, Open, Panel, Pick, Table, Text, Tick, useEditing, useOpened, WithPlan } from "./kit";
import NetworkForm, { hands, setDhcp } from "./NetworkForm";
import { newNetwork, roomFor } from "./Networks";

type Lease = { network: string; address: string; mac: string; ends: number };
type Answer = { running: string[]; leases: Lease[] };
type Named = { mac: string; name: string };
type Row = { net: Net; address: string; mac: string; ends: number | null; name: string; fixed: boolean; seen: boolean };
const PAGE = 100;
const left = (ends: number) => { const m = Math.round((ends - Date.now()) / 60_000); return m <= 0 ? "Ending" : m < 60 ? m + " min" : m < 2880 ? Math.round(m / 60) + " h" : Math.round(m / 1440) + " days"; };
const number = (ip: string) => ip.split(".").reduce((n, v) => n * 256 + Number(v), 0);
const ends = (n: Net): [number, number] => n.settings.pool ? [number(n.settings.pool.start), number(n.settings.pool.end)] : SUBNET.test(n.subnet) ? [number(address(n.subnet, 10)), number(address(n.subnet, -6))] : [0, -1];

export default function Dhcp() {
  return <WithPlan>{() => <Scopes />}</WithPlan>;
}
function Scopes() {
  const { plan, state, update, locked } = useGateway(), { token } = useCmsAuth(), d = plan!;
  const [turn, again] = useState(0), q = "?n=" + turn, on = networksOf(state!.config).filter((v) => hands(v) && !v.settings.off).map((v) => v.id).join();
  const answer = usePoll<Answer>("/api/network/gateway/leases" + q + "&for=" + on, 15_000), heard = usePoll<{ neighbours: { address: string; mac: string; port: string; active: boolean }[] }>("/api/network/gateway/tables", 15_000);
  const known = usePoll<Named[]>("/api/network/known-devices" + q, 60_000), allowed = usePoll<Named[]>("/api/wifi/allowed-devices" + q, 60_000), managed = usePoll<{ mac?: string; name: string }[]>("/api/dm/devices", 60_000), areas = usePoll<Area[]>("/api/wifi/areas?" + turn);
  const edit = useEditing<string>(), made = useEditing<string>();
  const [adding, setAdding] = useState(false), [find, setFind] = useState(""), [only, setOnly] = useState(""), [shown, more] = useState(PAGE), [picked, pick] = useState<Row | null>(null), [name, setName] = useState(""), [note, say] = useState<{ text: string; bad?: boolean }>(), [busy, setBusy] = useState(false);
  useOpened(edit.open);
  const nets = networksOf(d).filter((n) => n.role !== "PMS" && isSocket(n)), without = nets.filter((n) => !hands(n));
  const n = nets.find((v) => v.id === edit.key), pool = n?.settings.pool;
  const set = (change: (p: Pool) => void) => update((d) => change(settingsOf(d, edit.key!)!.pool!));
  const fixed = nets.filter(v => !v.settings.relay).flatMap((v) => (v.settings.pool?.reserved ?? []).map((r) => ({ ...r, net: v })));
  const drop = <T,>(list: T[], i: number) => { list.splice(i, 1); return list.length ? list : undefined; };
  const by = (list: { mac?: string; name: string }[] | null | undefined) => new Map((list ?? []).flatMap((v) => (v.mac ? [[v.mac.toLowerCase(), v.name] as const] : [])));
  const names = [new Map(fixed.map((r) => [r.mac, r.name])), by(managed), by(known), by(allowed)], called = (mac: string) => names.map((m) => m.get(mac)).find(Boolean) ?? "";
  const kept = (mac: string, id: string) => fixed.some((r) => r.mac === mac && r.net.id === id);
  // A device the gateway has heard from in a range counts too: the list of one server starts empty after a restart.
  const rows: Row[] = nets.flatMap((v) => {
    const [from, to] = ends(v), mine = (heard?.neighbours ?? []).filter((h) => h.port === v.id), given = (answer?.leases ?? []).filter((l) => l.network === v.id);
    return [...given.map((l) => ({ net: v, address: l.address, mac: l.mac, ends: l.ends, name: called(l.mac), fixed: kept(l.mac, v.id), seen: mine.some((h) => h.address === l.address && h.active) })),
      ...(hands(v) ? mine.filter((h) => !given.some((l) => l.address === h.address) && ((number(h.address) >= from && number(h.address) <= to) || kept(h.mac.toLowerCase(), v.id)))
        .map((h) => ({ net: v, address: h.address, mac: h.mac.toLowerCase(), ends: null, name: called(h.mac.toLowerCase()), fixed: kept(h.mac.toLowerCase(), v.id), seen: h.active })) : [])];
  });
  const needle = find.trim().toLowerCase(), list = rows.filter((r) => (!only || r.net.id === only) && (!needle || [r.name, r.address, r.mac, r.net.name].some((v) => v.toLowerCase().includes(needle))));
  const applied = (v: Net) => networksOf(state!.config).some((o) => o.id === v.id && hands(o) && !o.settings.off);
  const status = (v: Net) => v.settings.relay ? <span className="muted">Relayed</span> : !hands(v) ? <span className="muted">Off</span> : v.settings.off ? <span className="status status-offline">Network is off</span> : !applied(v) ? <span className="muted">After you apply</span> : state!.simulation ? <span className="status">Simulated</span>
    : answer === undefined ? <span className="muted">Checking…</span> : answer === null ? <span className="muted">Not known</span> : answer.running.includes(v.id) ? <span className="status status-online">Running</span> : <span className="status status-offline">Not answering</span>;
  const run = async (work: () => Promise<unknown>, done: string) => { setBusy(true); say(undefined); try { await work(); say({ text: done }); pick(null); } catch (e) { say({ text: (e as Error).message, bad: true }); } again((v) => v + 1); setBusy(false); };
  const open = (r: Row) => { pick(r); setName(r.name); say(undefined); };
  const make = () => { setAdding(false); made.add((x) => { newNetwork(x, "LAN"); }, newNetwork(structuredClone(d), "LAN")); };
  return <>
    <Panel title="DHCP servers" note="One for each network that gives devices their address."
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked} onClick={() => setAdding(true)}><Plus size={15} /> Add DHCP</button>}>
      <Table head={["Network", "Status", "Range", "In use", "Lease time", "Gateway and DNS", "Options", "Reserved", "Who may connect"]} empty="Add a network first.">
        {nets.map((v) => { const p = v.settings.pool, on = hands(v), [from, to] = ends(v), size = to - from + 1, used = rows.filter((r) => r.net.id === v.id && number(r.address) >= from && number(r.address) <= to).length, tight = on && used / size > 0.9; return <tr key={v.id} onClick={() => edit.open(v.id)}>
          <td><Open onClick={() => edit.open(v.id)}>{v.name}</Open><small className="cx-hint" style={{ display: "block" }}>{placeOf(v)}</small></td><td>{status(v)}</td>
          <td className="mono">{v.settings.relay ? "Relay to " + v.settings.relay.join(", ") : !on ? "—" : <>{p?.start ?? address(v.subnet, 10)}<small style={{ display: "block" }}>to {p?.end ?? address(v.subnet, -6)}</small></>}</td>
          <td className="cx-num" onClick={(e) => e.stopPropagation()}>{on ? <button type="button" className="cx-open" onClick={() => { setOnly(v.id); document.getElementById("given")?.scrollIntoView({ block: "start" }); }}><span className={tight ? "status status-degraded" : undefined}>{used.toLocaleString()} of {size.toLocaleString()}</span></button> : "—"}</td>
          <td>{on ? hours(p?.lease ?? 14400) : "—"}</td><td className="mono">{on ? <>{gatewayOf(v)}{p?.dns && <small className="cx-hint" style={{ display: "block" }}>DNS {p.dns.join(", ")}</small>}</> : "—"}</td>
          <td>{v.settings.relay ? "—" : p?.options?.length ?? 0}</td><td>{v.settings.relay ? "—" : p?.reserved?.length ?? 0}</td><td>{v.settings.known ? "Known devices only" : "Any device"}</td></tr>; })}
      </Table>
    </Panel>
    {note && !picked && <p className={"notice" + (note.bad ? " notice-error" : " notice-ok")} role={note.bad ? "alert" : "status"}>{note.text}</p>}
    <Panel id="given" title="Addresses in use" note="Who has an address now, and for how long.">
      <div className="cx-tools"><input className="input" type="search" aria-label="Find a device" placeholder="Name, IP or MAC address" value={find} onChange={(e) => { setFind(e.target.value); more(PAGE); }} />
        <Pick label="Network" value={only} none="All networks" options={nets.filter(hands).map((v) => [v.id, v.name])} onChange={(v) => { setOnly(v); more(PAGE); }} /></div>
      <Table head={["Address", "Device", "MAC address", "Network", "Time left", "State"]} empty={answer === null && heard === null ? "The gateway can’t say who has an address right now." : rows.length ? "No device matches." : "Nobody has an address yet."}>
        {list.slice(0, shown).map((r) => <tr key={r.net.id + r.address + r.mac} onClick={() => open(r)}><td className="mono"><Open onClick={() => open(r)}>{r.address}</Open></td><td>{r.name || <span className="muted">Not named</span>}</td><td className="mono">{r.mac}</td><td>{r.net.name}</td>
          <td>{r.fixed ? "Always" : r.ends ? left(r.ends) : <span className="muted">—</span>}</td><td><span className={"status " + (r.seen ? "status-online" : "")}>{r.seen ? "Active" : "Quiet"}</span></td></tr>)}
      </Table>
      {list.length > shown && <div className="cx-tools"><span className="cx-hint">{shown} of {list.length.toLocaleString()}</span><span className="cx-grow" /><button type="button" className="btn btn-sm" onClick={() => more(shown + PAGE)}>Show more</button></div>}
    </Panel>
    <Panel title="Reserved addresses" note="Devices that always get the same address, such as printers, phones and controllers.">
      <Table head={["Name", "Address", "MAC address", "Network"]} empty="None yet. Choose a device above, or open a network to add one.">
        {fixed.map((r) => <tr key={r.net.id + r.mac + r.address} onClick={() => edit.open(r.net.id)}><td><Open onClick={() => edit.open(r.net.id)}>{r.name || "New device"}</Open></td><td className="mono">{r.address}</td><td className="mono">{r.mac}</td><td>{r.net.name}</td></tr>)}
      </Table>
    </Panel>
    {made.key && <NetworkForm edit={made} fresh areas={areas} onSaved={() => again((v) => v + 1)} />}
    {adding && <Drawer title="Add DHCP" onClose={() => setAdding(false)}>
      <p>{without.length ? "Choose the network that needs addresses." : "Every network already gives out addresses. Add a network to start another."}</p>
      <div className="cx-choices">{without.map((v) => <button key={v.id} type="button" className="cx-choice" onClick={() => { setAdding(false); edit.add((x) => setDhcp(x, v.id, true), v.id); }}><strong>{v.name}</strong><span className="mono">{v.subnet}</span></button>)}
        <button type="button" className="cx-choice" disabled={!roomFor(d)} onClick={make}><strong>A new network</strong><span>{roomFor(d) ? "With its own interface, gateway and DHCP." : "Every port is in use."}</span></button></div>
    </Drawer>}
    {picked && <Drawer title={picked.name || picked.address} onClose={() => pick(null)}>
      <dl className="facts" style={{ marginBottom: 20 }}>{[["Network", picked.net.name], ["IP address", picked.address], ["MAC address", picked.mac], ["Keeps its address", picked.fixed ? "Always" : picked.ends ? "For " + left(picked.ends) + ", then it asks again" : "Not known"]].map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {note && <p className={"notice" + (note.bad ? " notice-error" : " notice-ok")} role="alert">{note.text}</p>}
      <Text label="Name" value={name} placeholder="Front desk printer" onChange={setName} hint={madeUp(picked.mac) ? "This device made up its address, as phones do. It may come back with another one, and then this no longer fits." : undefined} />
      <div className="cx-actions" style={{ flexWrap: "wrap" }}>
        <button type="button" className="btn" disabled={busy || !name.trim()} onClick={() => void run(() => api(token!, "/api/network/known-devices", { method: "POST", body: { devices: [{ mac: picked.mac, name: name.trim() }] } }), "Saved as " + name.trim() + ".")}>Save name</button>
        {picked.net.role === "HOTSPOT" && !by(allowed).has(picked.mac) && <button type="button" className="btn" disabled={busy || !name.trim()} onClick={() => void run(() => api(token!, "/api/wifi/allowed-devices", { method: "POST", body: { name: name.trim(), kind: "OTHER", mac: picked.mac, downKbps: 10_000, upKbps: 10_000 } }), name.trim() + " no longer has to sign in. It gets 10 Mbps; change that under Allowed devices.")}>Let in without sign-in</button>}
        {!picked.fixed && <button type="button" className="btn btn-primary" disabled={locked || !name.trim()} onClick={() => { update((x) => reserve(x, picked.net.id, { name: name.trim(), mac: picked.mac, address: picked.address })); pick(null); say({ text: `${name.trim()} always gets ${picked.address} once you apply.` }); }}>Always give this address</button>}
      </div>
      {!name.trim() && <p className="cx-hint">Give it a name first, so the next person knows what it is.</p>}
      {picked.net.role !== "HOTSPOT" && !picked.fixed && <p className="cx-hint">A reserved address also puts it on the list of known devices for {picked.net.name}.</p>}
    </Drawer>}
    {n && <Editor title={"DHCP on " + n.name} edit={edit}>
      {n.role === "HOTSPOT" && <>
        <Pick label="Address assignment" value={n.settings.relay ? "relay" : n.settings.dhcp === false ? "off" : "local"}
          options={[["local","Local DHCP server"],["relay","DHCP relay"],["off","Off"]]}
          onChange={mode=>update(d=>{const s=settingsOf(d,n.id)!;
            if (mode==="local") delete s.dhcp; else s.dhcp=false;
            if (mode==="relay") s.relay=[""]; else delete s.relay;
          })}/>
        {n.settings.relay && <>
          <Text label="Staff DHCP server" mono value={n.settings.relay[0]} onChange={ip=>update(d=>{settingsOf(d,n.id)!.relay![0]=ip.trim();})}/>
          <Text label="Second server (optional)" mono value={n.settings.relay[1]??""} onChange={ip=>update(d=>{const s=settingsOf(d,n.id)!; s.relay=[s.relay![0], ...(ip.trim()?[ip.trim()]:[])];})}/>
          <p className="cx-hint span-2">Use fixed addresses on the staff subnet. Both servers receive requests. Configure the guest scope, gateway, DNS, portal and renewal handling upstream. Local reservations and lease monitoring are unavailable on this network.</p>
        </>}
      </>}
      {n.role !== "HOTSPOT" && <Tick label="Give devices an address" checked={hands(n)} onChange={(on) => update((d) => setDhcp(d, n.id, on))} hint={hands(n) ? undefined : "Devices need another DHCP server or a fixed address."} />}
      {n.role === "HOTSPOT" && hands(n) && <Tick label="Choose the range, lease time and options" checked={!!pool} hint={pool ? undefined : "Now guests get addresses from the whole network, for 4 hours."}
        onChange={(on) => { if (!on && (pool?.options || pool?.reserved) && !confirm("This also removes its options and reserved addresses.")) return; update((d) => { const s = settingsOf(d, n.id)!; if (on) s.pool = guestPool(s.subnet!); else delete s.pool; }); }} />}
      {n.role !== "HOTSPOT" && <Tick label="Only known devices may connect" checked={!!n.settings.known} onChange={(on) => update((d) => { const s = settingsOf(d, n.id)!; if (on) s.known = true; else delete s.known; })} hint="Known devices are the ones with a reserved address below. Any other gets no address, and reaches nothing past this network." />}
      {pool && hands(n) && <>
        <Text label="First address" mono value={pool.start} onChange={(v) => set((p) => { p.start = v.trim(); })} />
        <Text label="Last address" mono value={pool.end} onChange={(v) => set((p) => { p.end = v.trim(); })} />
        <LeasePick value={pool.lease} onChange={(v) => set((p) => { p.lease = v; })} />
        <Text label="Domain" value={pool.domain ?? ""} placeholder="hotel.example" onChange={(v) => set((p) => { if (v) p.domain = v.trim().toLowerCase(); else delete p.domain; })} />
        {n.role !== "HOTSPOT" && <List label="Name servers" wide mono value={pool.dns} placeholder="The internet line’s own" onChange={(v) => set((p) => { if (v.length) p.dns = v; else delete p.dns; })} />}
        <div className="span-2 cx-sub"><div className="cx-subhead"><strong>Options</strong><button type="button" className="btn btn-sm" onClick={() => set((p) => { const code = Object.keys(DHCP_OPTIONS).map(Number).find((c) => !p.options?.some((o) => o.code === c)); if (code) (p.options ??= []).push({ code, value: "" }); })}><Plus size={14} /> Add option</button></div>
          {!pool.options?.length && <p className="cx-hint">For phones, access points and set-top boxes that need to find their controller.</p>}
          {pool.options?.map((o, i) => <div className="cx-row" key={i}>
            <Pick label="Option" value={String(o.code)} options={Object.entries(DHCP_OPTIONS).map(([c, [name]]) => [c, name])} onChange={(v) => set((p) => { p.options![i].code = Number(v); })} />
            <Text label="Value" mono value={o.value} placeholder={DHCP_OPTIONS[o.code]?.[1]} onChange={(v) => set((p) => { p.options![i].value = v.trim(); })} />
            <button type="button" className="icon-btn" aria-label={"Remove option " + o.code} onClick={() => set((p) => { const left = drop(p.options!, i); if (!left) delete p.options; })}><Trash2 size={16} /></button></div>)}
        </div>
        <div className="span-2 cx-sub"><div className="cx-subhead"><strong>Reserved addresses</strong><button type="button" className="btn btn-sm" onClick={() => set((p) => { (p.reserved ??= []).push({ name: "", mac: "", address: "" }); })}><Plus size={14} /> Reserve</button></div>
          {pool.reserved?.map((r, i) => <div className="cx-row" key={i}>
            <Text label="Name" value={r.name} placeholder="Front desk printer" onChange={(v) => set((p) => { p.reserved![i].name = v; })} />
            <Text label="MAC address" mono value={r.mac} placeholder="00:11:22:33:44:55" onChange={(v) => set((p) => { p.reserved![i].mac = v.trim().toLowerCase().replace(/-/g, ":"); })} />
            <Text label="Address" mono value={r.address} placeholder={SUBNET.test(n.subnet) ? pool.start : ""} onChange={(v) => set((p) => { p.reserved![i].address = v.trim(); })} />
            <button type="button" className="icon-btn" aria-label={"Remove " + (r.name || "reserved address")} onClick={() => set((p) => { const left = drop(p.reserved!, i); if (!left) delete p.reserved; })}><Trash2 size={16} /></button></div>)}
          <Import free={256 - (pool.reserved?.length ?? 0)} onAdd={(list) => set((p) => { p.reserved = [...(p.reserved ?? []).filter((r) => !list.some((v) => v.mac === r.mac)), ...list]; })} />
        </div>
      </>}
    </Editor>}
  </>;
}

/** Many reserved addresses at once, pasted from a spreadsheet or another gateway's export. */
function Import({ free, onAdd }: { free: number; onAdd: (list: ReturnType<typeof readReserved>["list"]) => void }) {
  const [text, setText] = useState(""), [note, setNote] = useState(""), { list, bad } = readReserved(text);
  return <details><summary className="cx-hint">Import a list</summary>
    <label className="field"><span>One device on each line: name, MAC address, address</span><textarea className="input mono" rows={5} value={text} onChange={(e) => { setText(e.target.value); setNote(""); }} placeholder="Front desk printer, 00:11:22:33:44:55, 10.10.40.20" /></label>
    {!!bad.length && <p role="alert" className="cx-hint">Can’t read {bad.length === 1 ? "this line" : "these lines"}: {bad.slice(0, 3).join(" | ")}</p>}
    {list.length > free && <p role="alert" className="cx-hint">A network can have 256 reserved addresses. {free} are free here.</p>}
    <button type="button" className="btn btn-sm" disabled={!list.length || !!bad.length || list.length > free} onClick={() => { onAdd(list); setNote(list.length + " added. Apply the change to use them."); setText(""); }}>Add {list.length || ""} reserved</button>
    {note && <span role="status" className="cx-hint"> {note}</span>}</details>;
}
