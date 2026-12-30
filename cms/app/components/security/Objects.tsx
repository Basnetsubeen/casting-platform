"use client";

import { Plus } from "lucide-react";
import { DAYS, groupText, hoursText, members, nameOf, networksOf, SERVICE_GROUPS, type Hours, type Plan, type Rule } from "../../lib/gateway";
import { usePoll } from "../console/bits";
import { useGateway } from "../gateway/GatewayProvider";
import { Editor, List, Open, Panel, Pick, Table, Text, Tick, useEditing, WithPlan } from "../gateway/kit";

export default function Objects() {
  return <WithPlan>{() => <><Zones /><Services /><Schedules /></>}</WithPlan>;
}
const users = (d: Plan, uses: (r: Rule) => boolean) => d.rules.flatMap((r, k) => (uses(r) ? ["Policy “" + (r.name || k + 1) + "”"] : []));
const Used = ({ by }: { by: string[] }) => <td style={{ whiteSpace: "normal" }}>{by.join(", ") || <span className="muted">Nothing</span>}</td>;

function Zones() {
  const { plan, update, locked } = useGateway(), edit = useEditing<number>();
  const d = plan!, zones = d.zones ?? [], i = edit.key ?? -1, z = zones[i], nets = networksOf(d);
  const guest = (id?: string) => nets.find((n) => n.id === id)?.role === "HOTSPOT";
  const by = (name: string) => users(d, (r) => r.from === "zone:" + name || r.to === "zone:" + name);
  return <>
    <Panel title="Zones" note="Several networks under one name, so one policy covers them all."
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked} onClick={() => edit.add((x) => { (x.zones ??= []).push({ name: "", networks: [] }); }, zones.length)}><Plus size={15} aria-hidden /> Add zone</button>}>
      <Table head={["Name", "Networks", "Used by"]} empty="No zones yet. Add one for your offices, or for every guest network.">
        {zones.map((v, k) => <tr key={k} onClick={() => edit.open(k)}><td><Open onClick={() => edit.open(k)}>{v.name || "New zone"}</Open></td><td style={{ whiteSpace: "normal" }}>{members(d, "zone:" + v.name).map((n) => nameOf(d, n)).join(", ") || "None"}</td><Used by={by(v.name)} /></tr>)}
      </Table>
    </Panel>
    {z && <Editor title={z.name || "New zone"} edit={edit} blocked={by(z.name)} onRemove={() => update((x) => { x.zones!.splice(i, 1); if (!x.zones!.length) delete x.zones; })}>
      <Text label="Name" wide value={z.name} placeholder="Back office" onChange={(v) => update((x) => { for (const r of x.rules) for (const k of ["from", "to"] as const) if (r[k] === "zone:" + z.name) r[k] = "zone:" + v; x.zones![i].name = v; })} />
      <fieldset className="cx-plain span-2"><legend className="cx-label">Networks</legend>
        {nets.map((n) => <Tick key={n.id} label={n.name + ", " + n.subnet} checked={z.networks.includes(n.id)} onChange={(on) => update((x) => {
          // Guest networks and hotel networks never share a zone, so choosing one kind drops the other.
          const kept = x.zones![i].networks.filter((v) => v !== n.id && guest(v) === (n.role === "HOTSPOT"));
          x.zones![i].networks = on ? [...kept, n.id] : kept;
        })} />)}
        <p className="cx-hint">Guest networks and hotel networks can’t share a zone.</p></fieldset>
    </Editor>}
  </>;
}
function Services() {
  const { plan, update, locked } = useGateway(), edit = useEditing<number>();
  const d = plan!, groups = d.services ?? [], i = edit.key ?? -1, g = groups[i];
  const by = (name: string) => users(d, (r) => r.protocol === "group" && r.service === name);
  const ports = (k: "tcp" | "udp") => (v: string[]) => update((x) => { if (v.length) x.services![i][k] = v; else delete x.services![i][k]; });
  const ready = SERVICE_GROUPS.filter((s) => !groups.some((v) => v.name === s.name));
  return <>
    <Panel title="Service groups" note="Several ports under one name. The ready-made ones can be picked in a policy, and changed here afterwards."
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked} onClick={() => edit.add((x) => { (x.services ??= []).push({ name: "" }); }, groups.length)}><Plus size={15} aria-hidden /> Add group</button>}>
      <Table head={["Name", "Services", "Used by"]} empty="No groups of your own yet.">
        {groups.map((v, k) => <tr key={k} onClick={() => edit.open(k)}><td><Open onClick={() => edit.open(k)}>{v.name || "New group"}</Open></td><td style={{ whiteSpace: "normal" }}>{groupText(v) || "None"}</td><Used by={by(v.name)} /></tr>)}
      </Table>
    </Panel>
    {g && <Editor title={g.name || "New service group"} edit={edit} blocked={by(g.name)} onRemove={() => update((x) => { x.services!.splice(i, 1); if (!x.services!.length) delete x.services; })}>
      {!g.name && !groupText(g) && !!ready.length && <Pick label="Start from" wide none="An empty group" value="" options={ready.map((s) => [s.name, s.name + ": " + groupText(s)])} onChange={(v) => update((x) => { x.services![i] = structuredClone(ready.find((s) => s.name === v)!); })} />}
      <Text label="Name" wide value={g.name} placeholder="Door locks" onChange={(v) => update((x) => { for (const r of x.rules) if (r.protocol === "group" && r.service === g.name) r.service = v; x.services![i].name = v; })} />
      <List label="TCP ports" mono value={g.tcp} placeholder="443, 8000-8010" onChange={ports("tcp")} />
      <List label="UDP ports" mono value={g.udp} placeholder="5060" onChange={ports("udp")} />
      <Tick label="Ping" checked={!!g.ping} onChange={(on) => update((x) => { if (on) x.services![i].ping = true; else delete x.services![i].ping; })} />
    </Editor>}
  </>;
}
function Schedules() {
  const { plan, update, locked } = useGateway(), edit = useEditing<number>(), clock = usePoll<{ timeZone: string }>("/api/hotel-time", 600_000);
  const d = plan!, all = d.schedules ?? [], i = edit.key ?? -1, s = all[i], zone = clock?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const by = (name: string) => users(d, (r) => r.when === name), set = (change: (v: Hours) => void) => update((x) => change(x.schedules![i]));
  return <>
    <Panel title="Hours" note="Days and times a policy counts. Outside them it does nothing, and connections it had opened are ended."
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked} onClick={() => edit.add((x) => { (x.schedules ??= []).push({ name: "", days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00", timeZone: zone }); }, all.length)}><Plus size={15} aria-hidden /> Add hours</button>}>
      <Table head={["Name", "When", "Clock", "Used by"]} empty="No hours yet. Policies always count until you add some.">
        {all.map((v, k) => <tr key={k} onClick={() => edit.open(k)}><td><Open onClick={() => edit.open(k)}>{v.name || "New hours"}</Open></td><td>{hoursText(v)}</td><td>{v.timeZone}{clock && v.timeZone !== zone && <small className="cx-hint cx-warn">The hotel’s clock is {zone}.</small>}</td><Used by={by(v.name)} /></tr>)}
      </Table>
    </Panel>
    {s && <Editor title={s.name || "New hours"} edit={edit} blocked={by(s.name)} onRemove={() => update((x) => { x.schedules!.splice(i, 1); if (!x.schedules!.length) delete x.schedules; })}>
      <Text label="Name" wide value={s.name} placeholder="Office hours" onChange={(v) => update((x) => { for (const r of x.rules) if (r.when === s.name) r.when = v; x.schedules![i].name = v; })} />
      <div className="span-2"><span className="cx-label">Days</span><div className="segmented">{[1, 2, 3, 4, 5, 6, 0].map((v) => <button key={v} type="button" className="btn btn-sm" aria-label={DAYS[v]} aria-pressed={s.days.includes(v)} onClick={() => set((x) => { x.days = x.days.includes(v) ? x.days.filter((o) => o !== v) : [...x.days, v]; })}>{DAYS[v].slice(0, 3)}</button>)}</div></div>
      {(["from", "to"] as const).map((k) => <label key={k} className="field"><span>{k === "from" ? "From" : "To"}</span><input className="input" type="time" required value={s[k]} onChange={(e) => { const v = e.target.value; if (v) set((x) => { x[k] = v; }); }} /></label>)}
      <p className="cx-hint span-2">{s.from === s.to ? "The same time twice is the whole day." : s.from > s.to ? "These hours pass midnight, and belong to the day they begin." : null} On the clock of {s.timeZone}.
        {s.timeZone !== zone && <> The hotel’s clock is {zone}. <button type="button" className="btn btn-sm" onClick={() => set((x) => { x.timeZone = zone; })}>Use the hotel’s clock</button></>}</p>
    </Editor>}
  </>;
}
