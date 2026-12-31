"use client";

import { Cable, Globe2, Network, Unplug } from "lucide-react";
import { useFocusBar } from "../console/FocusBar";
import Link from "next/link";
import { Fragment, useState } from "react";
import { api } from "../../lib/api";
import { addUsb, assign, address, freePorts, gatewayOf, isSocket, joinedTo, lentTo, lineNow, lines, networksOf, portNumber, removeUsb, setLine, ROLES, SUBNET, usedBy, USB_PORT, type Port, type Role, type State, type Tag } from "../../lib/gateway";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { GATEWAY, useGateway, useLive } from "./GatewayProvider";
import { Editor, List, Num, Open, Panel, Pick, Table, Text, Tick, useEditing, useOpened, WithPlan } from "./kit";

const where = (p: Port, given: State["given"]) => p.subnet ? gatewayOf({ subnet: p.subnet, settings: p }) + "/" + p.subnet.split("/")[1]
  : p.role === "WAN" ? lineNow(p, given).text : (p.role === "MGMT" ? "10.254.254.1/24" : p.role === "PAIR" ? "Encrypted link" : p.tags ? p.tags.length + (p.tags.length === 1 ? " VLAN" : " VLANs") : "—");
export const portName = (p: Port, whole?: Port) => whole ? "With port " + portNumber(whole.portId) : p.name || (p.role === "SPARE" ? "Port " + portNumber(p.portId) : ROLES[p.role]);
function link(live: State["ports"][number] | undefined, simulation: boolean): [string, string] {
  if (simulation) return ["", "Simulated"];
  if (!live?.present) return ["status-offline", live?.portId === USB_PORT ? "Nothing connected" : "Not detected"];
  return live.state === "up" ? ["status-online", "Up"] : ["", "No link"];
}

const JOINED = { working: ["status-online", "Working"], waiting: ["", "Ready as a spare"], "not-joined": ["status-degraded", "Not joined by the switch"], "no-link": ["status-offline", "No link"] } as const;

/** Management → Interfaces and IPs: what every port is for, on one screen. */
export default function Interfaces() {
  return <WithPlan>{() => <Ports />}</WithPlan>;
}
function Ports() {
  const { plan, state, update, locked } = useGateway();
  const { current, stale } = useLive();
  const edit = useEditing<string>();
  useOpened(edit.open);
  const live = (id: string) => (current ?? state!).ports.find((v) => v.portId === id);
  const p = plan!.ports.find((v) => v.portId === edit.key);
  const set = (change: (v: Port) => void) => update((d) => change(d.ports.find((v) => v.portId === edit.key)!));
  const named = (v: Port) => { const n = lentTo(plan!, v.portId); return n ? n.name : portName(v, joinedTo(plan!, v.portId)); };
  /** What the link itself says about one of its ports. */
  const part = (id: string) => (current ?? state!).joined?.flatMap((l) => l.ports ?? []).find((v) => v.portId === id)?.state;
  // The staff, property system and management ports exist once, so choosing one on another port moves it.
  const usb = p?.portId === USB_PORT;
  const role = (r: Role) => { update((d) => assign(d, d.ports.find((v) => v.portId === edit.key)!, r)); };
  const purpose = (v: Port) => joinedTo(plan!, v.portId) ? "Joined port" : ROLES[v.role];
  const missing = (v: Port) => !state!.simulation && (v.role !== "SPARE" || joinedTo(plan!, v.portId)) && link(live(v.portId), false)[0] !== "status-online";
  const { bar, visible } = useFocusBar("ports", plan!.ports.filter(isSocket), "Port, VLAN, address or MAC", v =>
    [v.portId, named(v), purpose(v), v.subnet, where(v, (current ?? state!).given), live(v.portId)?.mac, v.tags?.map(t => t.id).join(" ")].join(" "), [
      ["WAN", Globe2, v => v.role === "WAN"],
      ["VLAN trunks", Network, v => v.role === "VLAN_TRUNK"],
      ["Link missing", Unplug, v => !!missing(v), "risk"],
      ["Unused", Cable, v => v.role === "SPARE" && !joinedTo(plan!, v.portId), "quiet"],
    ]);
  return <>
    {stale && <p role="status" className="notice notice-error">Port readings are out of date. Link states and speeds below are from the last report.</p>}
    {bar}
    {live(USB_PORT)?.present && !plan!.ports.some((v) => v.portId === USB_PORT) && <div className="notice" role="status">A phone or modem is connected over USB. It stays closed until you use it.{" "}
      <button type="button" className="btn btn-sm" disabled={locked} onClick={() => edit.add(addUsb, USB_PORT)}>Use as backup internet</button></div>}
    {!!visible.length && <section className="panel cx-face" aria-label="Front panel">
      {visible.map(({ row: v }) => { const [tone, text] = link(live(v.portId), state!.simulation); return <button data-missing={!!missing(v)} key={v.portId} type="button" onClick={() => edit.open(v.portId)} aria-label={`${v.portId === USB_PORT ? "" : "Port "}${portNumber(v.portId)}, ${named(v)}, ${text}`}>
        <small>{portNumber(v.portId)}</small>
        <svg viewBox="0 0 88 44" width="64" aria-hidden><path fill="#0b1622" stroke="#7496a9" strokeWidth="2" d={v.portId === USB_PORT ? "M20 11h48v20H20Zm6 10h36" : "M10 5h68v27H60v7H28v-7H10Z"} />
          {v.portId !== USB_PORT && Array.from({ length: 8 }, (_, n) => <path key={n} stroke="#d5ae66" strokeWidth="3" d={"M" + (23 + n * 6) + " 7v10"} />)}
          <circle cx={v.portId === USB_PORT ? 78 : 17} cy="26" r="3" fill={tone === "status-online" ? "#4bd4a6" : "#8f9aaa"} /></svg>
        <strong>{named(v)}</strong><small className="wf-speed">{part(v.portId) ? JOINED[part(v.portId)!][1] : text}{!state!.simulation && live(v.portId)?.speed ? " · " + live(v.portId)?.speed + " Mbps" : ""}</small></button>; })}
    </section>}
    <Panel title="Ports" note="Link reflects the cable and switch. Check Line use and speed for upstream health.">
      <Table head={["Port", "Name", "Used for", "Address", "Link", "Speed", "MAC address"]} empty={plan!.ports.length ? "No ports match." : "No ports are mapped on this server."}>
        {visible.map(({ row: v }) => { const l = live(v.portId), [tone, text] = link(l, state!.simulation); return <Fragment key={v.portId}><tr onClick={() => edit.open(v.portId)}>
          <td><Open onClick={() => edit.open(v.portId)}>{portNumber(v.portId)}</Open></td><td>{named(v)}</td><td>{joinedTo(plan!, v.portId) ? "Joined port" : lentTo(plan!, v.portId) ? "Bridged to port " + portNumber(lentTo(plan!, v.portId)!.portId) : ROLES[v.role] + (v.bond ? ", joined link" : "")}</td><td className="mono">{where(v, (current ?? state!).given)}</td>
          <td><span className={"status " + (part(v.portId) ? JOINED[part(v.portId)!][0] : tone)}>{part(v.portId) ? JOINED[part(v.portId)!][1] : text}</span></td><td>{l?.speed ? l.speed + " Mbps" : "—"}</td><td className="mono">{l?.mac || "—"}</td></tr>
          {networksOf(plan!).filter((n) => n.portId === v.portId && n.vlan !== undefined).map((n) => <tr key={n.id} style={{ cursor: "default" }}><td className="muted">VLAN {n.vlan}</td><td><Link href={"/network/networks?open=" + n.id}>{n.name}</Link></td>
            <td>{ROLES[n.role]}{!!(n.settings as Tag).ports?.length && ", bridged with port " + (n.settings as Tag).ports!.map(portNumber).join(", ")}</td><td className="mono">{SUBNET.test(n.subnet) ? gatewayOf(n) + "/" + n.subnet.split("/")[1] : "—"}</td><td>{n.settings.off ? "Switched off" : ""}</td><td /><td /></tr>)}</Fragment>; })}
      </Table>
    </Panel>
    {p && lentTo(plan!, p.portId) ? <Editor title={"Port " + portNumber(p.portId)} edit={edit}><p className="span-2">This port is one more socket of <Link href={"/network/networks?open=" + lentTo(plan!, p.portId)!.id}>{lentTo(plan!, p.portId)!.name}</Link>. Take it off that network to use it for something else.</p></Editor> : p && <Editor title={usb ? "Backup over USB" : "Port " + portNumber(p.portId)} edit={edit} {...(usb && { onRemove: () => update(removeUsb), blocked: usedBy(plan!, USB_PORT) })}>
      {usb ? <p className="cx-hint span-2">For an Android phone with USB tethering on, or a USB modem that works as a network adapter. iPhones can’t be used. While it waits it uses about 100 MB of mobile data a month for its checks.</p> : <Pick label="Used for" wide value={p.role} options={Object.entries(ROLES)} onChange={(v) => {
        const users = usedBy(plan!, p.portId).concat((p.tags ?? []).flatMap((t) => usedBy(plan!, "vlan" + t.id)));
        if (!["CORPORATE", "PMS", "MGMT", "PAIR"].includes(v) && users.length && !confirm("These use this port and need changing afterwards: " + users.join(", ") + ". Continue?")) return;
        role(v as Role);
      }} hint={{ MGMT: "For a laptop at the device. It opens http://10.254.254.1 and this console, and nothing else.", PAIR: "One cable straight to a second device that takes over when this one stops. Pair the two under Spare device.", PMS: "A private link to the property system. Set its address under Property system.", SPARE: joinedTo(plan!, p.portId) ? "It works as one link with port " + portNumber(joinedTo(plan!, p.portId)!.portId) + ". Choosing another job takes it out of that link." : "Nothing connects through this port.", VLAN_TRUNK: "Carries several networks to a switch, each on its own VLAN." }[p.role as string]} />}
      {p.role !== "SPARE" && <Text label="Name" wide value={p.name ?? ""} placeholder={ROLES[p.role]} onChange={(v) => set((x) => { if (v) x.name = v; else delete x.name; })} />}
      {p.role === "WAN" && <Wan p={p} set={set} many={lines(plan!).length > 1} problem={state!.config.ports.some((v) => v.portId === p.portId && v.role === "WAN") ? lineNow(p, (current ?? state!).given).problem : undefined} />}
      {p.subnet !== undefined && <>
        <Text label="Network" wide mono value={p.subnet} placeholder="10.10.50.0/24" onChange={(v) => set((x) => { x.subnet = v; })} hint={/\/\d+$/.test(p.subnet) ? <>This device answers on {gatewayOf({ subnet: p.subnet, settings: p })}.</> : undefined} />
        <p className="cx-hint span-2">The gateway address, internet access, DHCP and sign-in are under <Link href={"/network/networks?open=" + p.portId}>Networks and VLANs</Link>.</p>
      </>}
      {p.role === "VLAN_TRUNK" && <Join p={p} free={freePorts(plan!)} set={set} />}
      {p.tags && <div className="span-2" style={{ lineHeight: 1.7 }}><strong>Networks on this port</strong><ul className="cx-plainlist">{networksOf(plan!).filter((n) => n.portId === p.portId).map((n) => <li key={n.id}>VLAN {n.vlan}, {n.name}, <span className="mono">{n.subnet}</span></li>)}</ul>
        <Link href="/network/networks">Edit networks and VLANs</Link></div>}
    </Editor>}
    {locked && <p className="cx-hint">Editing is paused while a change waits to be kept.</p>}
  </>;
}

/** Several cables to one switch, so a pulled cable or a failed socket doesn't take every network down. */
function Join({ p, free, set }: { p: Port; free: Port[]; set: (change: (v: Port) => void) => void }) {
  const ids = [...(p.bond?.with ?? []), ...free.map((v) => v.portId)].sort();
  return <>
    <div className="span-2"><strong>Join with other ports</strong><p className="cx-hint">{ids.length ? "Several cables to the same switch work as one link. If one fails, the others carry on." : "Every other port is in use. Set one to Unused to join it."}</p></div>
    {ids.map((id) => <Tick key={id} label={"Port " + portNumber(id)} checked={!!p.bond?.with.includes(id)} onChange={(on) => set((x) => {
      const others = (x.bond?.with ?? []).filter((v) => v !== id).concat(on ? id : []).sort();
      if (others.length) x.bond = { mode: "LACP", ...x.bond, with: others }; else delete x.bond;
    })} />)}
    {p.bond && <Pick label="How they work together" wide value={p.bond.mode} options={[["LACP", "All at once (LACP)"], ["BACKUP", "One at a time, the rest are spares"]]} onChange={(v) => set((x) => { x.bond!.mode = v as "LACP"; })}
      hint={p.bond.mode === "LACP" ? "Set up the same ports as one LACP group on the switch first. One device still gets at most the speed of one cable." : "Works with any switch. Nothing to set up on its side."} />}
  </>;
}

function Wan({ p, set, many, problem }: { p: Port; set: (change: (v: Port) => void) => void; many: boolean; problem?: string }) {
  return <>
    {problem && <p className="notice notice-error span-2" role="status">{problem}</p>}
    {many && <div className="notice span-2">
      <strong>{p.uplink?.tier === 1 ? "Primary link" : p.uplink?.tier === 2 ? "Secondary link" : p.uplink?.tier === 3 ? "Third link" : "Reserve link"}</strong>
      <p>Each provider can use DHCP, PPPoE or a fixed address. Equal priorities share traffic by weight. Higher numbers take over if earlier links fail.</p>
    </div>}
    {p.portId !== USB_PORT && <Pick label="Address" wide value={p.staticWan ? "static" : p.pppoe ? "pppoe" : "dhcp"} options={[["dhcp", "Automatic from the provider (DHCP)"], ["pppoe", "Username and password (PPPoE)"], ["static", "Fixed address"]]}
      hint={p.staticWan || p.pppoe ? undefined : many ? "Works with a cable modem or a 4G or 5G router, so either can be a backup." : undefined}
      onChange={(v) => set((x) => setLine(x, v as "dhcp"))} />}
    {p.pppoe && <>
      <Text label="Username" mono value={p.pppoe.user} placeholder="hotel@provider.example" onChange={(v) => set((x) => { x.pppoe!.user = v.trim(); })} />
      <Password key={p.portId} saved={!!p.pppoe.key} onKey={(key) => set((x) => { x.pppoe!.key = key; })} />
      <Text label="Provider’s VLAN" mono value={p.pppoe.vlan ? String(p.pppoe.vlan) : ""} placeholder="None" hint="Only if the provider gave you a number." onChange={(v) => set((x) => { if (Number(v)) x.pppoe!.vlan = Number(v); else delete x.pppoe!.vlan; })} />
      <Text label="Service name" value={p.pppoe.service ?? ""} placeholder="None" hint="Rarely needed." onChange={(v) => set((x) => { if (v) x.pppoe!.service = v; else delete x.pppoe!.service; })} />
      <List label="DNS servers" wide mono value={p.pppoe.dns} placeholder="9.9.9.9, 149.112.112.112" onChange={(v) => set((x) => { x.pppoe!.dns = v; })} />
    </>}
    {p.staticWan && <>
      <Text label="Address and prefix" mono value={p.staticWan.address} placeholder="192.0.2.10/29" onChange={(v) => set((x) => { x.staticWan!.address = v.trim(); })} />
      <Text label="Provider’s router" mono value={p.staticWan.gateway} placeholder="192.0.2.9" onChange={(v) => set((x) => { x.staticWan!.gateway = v.trim(); })} />
      <List label="DNS servers" wide mono value={p.staticWan.dns} placeholder="9.9.9.9, 149.112.112.112" onChange={(v) => set((x) => { x.staticWan!.dns = v; })} />
    </>}
    {p.uplink && <LineHealth p={p} set={set} />}
  </>;
}
/** Goes straight to the gateway. The plan only holds its number, so it never shows up in a review or the history. */
function Password({ saved, onKey }: { saved: boolean; onKey: (key: string) => void }) {
  const { token } = useCmsAuth();
  const [typed, setTyped] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setError("");
    try { onKey((await api<{ key: string }>(token!, GATEWAY + "/line-key", { method: "POST", body: { secret: typed } })).key); setTyped(""); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <div className="field"><label htmlFor="line-password">Password</label>
    <div className="cx-buttons"><input id="line-password" className="input mono" type="password" autoComplete="new-password" placeholder={saved ? "Saved" : ""} value={typed} onChange={(e) => setTyped(e.target.value)} />
      <button type="button" className="btn btn-sm" disabled={busy || !typed} onClick={() => void save()}>{saved ? "Replace" : "Save"}</button></div>
    {error && <p className="notice notice-error" role="alert">{error}</p>}</div>;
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
    <Tick label="Stop using it when the delay jumps about" checked={u.maxJitter !== undefined} hint="Calls and video meetings suffer first." onChange={(on) => set((x) => { if (on) x.uplink!.maxJitter = 30; else delete x.uplink!.maxJitter; })} />
    {u.maxJitter !== undefined && <Num label="Jitter over (ms)" value={u.maxJitter} min={5} max={500} onChange={(v) => set((x) => { x.uplink!.maxJitter = v; })} />}
    <Tick label="Stop using it when it loses data" checked={u.maxLoss !== undefined} hint="Measured over half a minute. The line returns at half the limit. If every line is over its limit, the hotel stays online on them." onChange={(on) => set((x) => { if (on) x.uplink!.maxLoss = 5; else delete x.uplink!.maxLoss; })} />
    {u.maxLoss !== undefined && <Num label="Loss over (%)" value={u.maxLoss} min={1} max={50} onChange={(v) => set((x) => { x.uplink!.maxLoss = v; })} />}
  </>;
}
