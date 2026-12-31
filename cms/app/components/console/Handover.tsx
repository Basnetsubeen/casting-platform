"use client";

import { Printer } from "lucide-react";
import type { Device } from "../../hooks/useDeviceManager";
import { propertyName } from "../../lib/cms-config";
import { KIND, type View } from "../../lib/equipment";
import { kindOf, lineName, lines, nameOf, networksOf, portNumber } from "../../lib/gateway";
import { tally } from "../../lib/report";
import { Ranked } from "../charts";
import { Panel, Table } from "../gateway/kit";
import { Chart } from "../Report";
import { useGateway } from "../gateway/GatewayProvider";
import { METHODS, type Area } from "../wifi/shared";
import { date, type Asset } from "./Assets";
import { usePoll } from "./bits";

const DEVICE = { tv: "TV", "cast-dongle": "Chromecast", stb: "Set-top box" }, PMS: Record<string, string> = { manual: "None. Reception types names in.", fias: "FIAS interface", ohip: "Oracle Hospitality cloud", webhook: "Webhook" };
/** The same rows once, with how many there are. */
const count = (rows: string[][]) => [...rows.reduce((m, r) => m.set(r.join("\u0000"), (m.get(r.join("\u0000")) ?? 0) + 1), new Map<string, number>())].map(([k, n]) => [...k.split("\u0000"), String(n)]).sort((a, b) => a.join().localeCompare(b.join()));

/** System → Reports → Handover: how this hotel is built, read from the live system, to print or save as a PDF. Names no password, key or guest. */
export default function Handover() {
  const { state } = useGateway(), plan = state?.config, every = 600_000;
  const areas = usePoll<Area[]>("/api/wifi/areas", every), devices = usePoll<Device[]>("/api/dm/devices", every), equipment = usePoll<View>("/api/dm/equipment", every), assets = usePoll<Asset[]>("/api/ops/assets", every);
  const tv = usePoll<{ channels: { isActive?: boolean }[] }>("/api/admin/iptv/channels", every), pms = usePoll<{ adapter: string }>("/api/pms/config", every), rooms = usePoll<{ rooms: { roomNumber: string }[] }>("/api/ops/minibar", every);
  const backup = usePoll<{ available: boolean; lastSuccess?: string | null }>("/api/ops/backup-status", every);
  const table = (head: string[], rows: React.ReactNode[][] | null | undefined, empty: string) => <Table head={head} empty={rows === null ? "This couldn’t be read, or your role doesn’t include it." : rows ? empty : "Loading…"}>{(rows ?? []).map((r, i) => <tr key={i} style={{ cursor: "default" }}>{r.map((c, n) => <td key={n} style={{ whiteSpace: "normal" }}>{c || "—"}</td>)}</tr>)}</Table>;
  const read = <T,>(v: T | null | undefined, f: (v: T) => React.ReactNode[][]) => (v ? f(v) : (v as null | undefined));
  return <div className="mr">
    <div className="mr-tools"><p className="cx-hint">Read from this server now. It has no passwords, keys or guest names, but it does show how the network is built. Give it only to people who need it.</p>
      <button type="button" className="btn btn-primary" onClick={() => window.print()}><Printer size={16} aria-hidden /> Print or save as PDF</button></div>
    <header className="mr-head"><h2>{propertyName}: how it is built</h2><p>{new Date().toLocaleDateString(undefined, { dateStyle: "long" })}</p></header>
    <Panel title="At a glance">{table(["Part", "Now"], [
      ["Rooms", rooms ? String(rooms.rooms.length) : ""], ["TV channels", tv ? String(tv.channels.length) : ""], ["Property system", pms ? PMS[pms.adapter] ?? pms.adapter : ""],
      ["Last good backup", backup?.lastSuccess ? new Date(backup.lastSuccess).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : backup ? "None recorded" : ""]], "")}</Panel>
    {(devices?.length || equipment?.items.length || plan) && <div className="mr-day"><Panel title="In charts"><div className="cx-pad mr-charts">
      {!!devices?.length && <Chart title="TVs and Chromecasts by model"><Ranked rows={tally(devices.map((d) => [d.brand, d.model ?? DEVICE[d.kind]].join(" ")))} unit={["device", "devices"]} empty="" /></Chart>}
      {!!equipment?.items.length && <Chart title="Network equipment"><Ranked rows={tally(equipment.items.map((i) => KIND[i.kind]))} unit={["device", "devices"]} empty="" /></Chart>}
      {plan && <Chart title="Networks by use"><Ranked rows={tally(networksOf(plan).map(kindOf))} unit={["network", "networks"]} empty="No networks are set up." /></Chart>}
      {plan && <Chart title="Security policies"><Ranked rows={tally(plan.rules.map((r) => (r.off ? "Off" : r.action === "accept" ? "Allow" : "Block")))} unit={["policy", "policies"]} empty="No policies are set up." /></Chart>}</div></Panel></div>}
    <Panel title="Internet lines">{table(["Line", "Port", "Address"], plan && lines(plan).map((p) => [lineName(p), portNumber(p.portId), p.staticWan ? p.staticWan.address : p.pppoe ? "PPPoE sign-in" : "Given by the provider"]), "No internet line is set up.")}</Panel>
    <Panel title="Networks">{table(["Network", "Use", "VLAN", "Addresses", "Port", "Internet"], plan && networksOf(plan).map((n) => [n.name, kindOf(n), n.vlan ? String(n.vlan) : "None", n.subnet, portNumber(n.portId), n.internet ? "Yes" : "No"]), "No networks are set up.")}</Panel>
    <Panel title="Security policies" note="In the order they are checked.">{table(["Policy", "From", "To", "Action", "State"], plan && plan.rules.map((r, i) => [r.name || `Policy ${i + 1}`, nameOf(plan, r.from), nameOf(plan, r.to), r.action === "accept" ? "Allow" : "Block", r.off ? "Off" : "On"]), "Only the built-in policies are used.")}</Panel>
    <Panel title="Guest Wi-Fi areas">{table(["Area", "Networks", "Ways to sign in"], read(areas, (v) => v.map((a) => [a.name, a.bindings.map((b) => b.network || b.subnet).join(", "), a.methods.map((m) => METHODS[m]).join(", ")])), "No service areas are set up.")}</Panel>
    <Panel title="Switches and access points">{table(["Name", "Kind", "Address"], read(equipment, (v) => v.items.map((i) => [i.name, KIND[i.kind], i.address])), "None are read by this server.")}</Panel>
    <Panel title="TVs and Chromecasts">{table(["Kind", "Brand", "Model", "Firmware", "How many"], read(devices, (v) => count(v.map((d) => [DEVICE[d.kind], d.brand, d.model ?? "Unknown", d.firmware ?? "Unknown"]))), "None are set up.")}</Panel>
    <Panel title="Equipment and warranties">{table(["Equipment", "How many", "Where", "Supplier", "Warranty until", "Support until"], read(assets, (v) => v.map((a) => [a.name, String(a.quantity), a.place, a.supplier, date(a.warrantyUntil), date(a.supportUntil)])), "Nothing has been entered.")}</Panel>
  </div>;
}
