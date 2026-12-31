"use client";

import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import { short, type Item, type Port } from "../../lib/equipment";
import { revisionQuery } from "../../lib/revision";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import Said from "../Said";
import { Open, Panel, Pick, Table, Text, Tick } from "./kit";

/** Mirrors GET /api/ops/socket-hours in backend/src/socket-hours.ts. */
type Hours = { name: string; on: boolean; equipment: string; sockets: string[]; days: number[]; from: number; to: number };
type Data = { list: Hours[]; sockets: { equipment: string; name: string; off: boolean; why?: string }[]; problem: string | null; revision: string };
const DAYS: [number, string][] = [[1, "Monday"], [2, "Tuesday"], [3, "Wednesday"], [4, "Thursday"], [5, "Friday"], [6, "Saturday"], [0, "Sunday"]];
const clock = (m: number) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0"), minute = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const daysOf = (d: number[]) => (d.length === 7 ? "Every day" : d.length === 5 && !d.includes(0) && !d.includes(6) ? "Monday to Friday" : DAYS.filter(([n]) => d.includes(n)).map(([, s]) => s.slice(0, 3)).join(", "));

/** Sockets in meeting rooms, offices and at desks that are off when nobody should use them. */
export default function SocketHours({ items }: { items: Item[] }) {
  const { can } = useCmsAuth(), { act, busy, version, said, clear } = useAct(), data = usePoll<Data>(can("network.manage") ? "/api/ops/socket-hours?v=" + version : null, 30_000);
  const [draft, setDraft] = useState<{ at: number; revision: string; h: Hours } | null>(null);
  const switches = items.filter((i) => i.kind === "switch" && i.version === "3"), named = (id: string) => items.find((i) => i.id === id)?.name ?? "A switch that was removed";
  if (!data || (!data.list.length && !items.some((i) => i.kind === "switch"))) return null;
  const save = async (list: Hours[], done: string) => { if (await act("PUT", "/api/ops/socket-hours" + revisionQuery(draft!), { list }, done)) setDraft(null); };
  const edit = (at: number, h: Hours) => { clear(); setDraft({ at, revision: data.revision, h }); };
  const state = (h: Hours) => {
    const mine = data.sockets.filter((s) => s.equipment === h.equipment && h.sockets.includes(s.name)), odd = mine.filter((s) => s.why), out = mine.filter((s) => s.off).length;
    return <>{!h.on ? <span className="muted">Not used</span> : <span className={"status " + (odd.some((s) => !s.off) ? "status-degraded" : out ? "" : "status-online")}>{!mine.length ? "On" : out === mine.length ? "Off now" : out ? `${out} of ${mine.length} off` : "Still on"}</span>}
      {odd.slice(0, 3).map((s) => <small key={s.name} className="cx-hint">{short(s.name)}: {s.why}</small>)}{odd.length > 3 && <small className="cx-hint">And {odd.length - 3} more.</small>}</>;
  };
  return <Panel id="hours" title="Sockets with a timetable" note="Off at the times you choose, such as meeting rooms at night. Access points, TVs and sockets that lead to other equipment always stay on."
    action={<button type="button" className="btn btn-sm" disabled={!switches.length || data.list.length >= 30} onClick={() => edit(data.list.length, { name: "", on: true, equipment: switches[0].id, sockets: [], days: [1, 2, 3, 4, 5], from: 22 * 60, to: 6 * 60 })}>Add timetable</button>}>
    {!draft && <Said said={said} />}{data.problem && <p className="notice notice-error" role="alert">{data.problem} Sockets come on again by themselves after 15 minutes without an order.</p>}
    <Table head={["Timetable", "Sockets", "Off", "Now"]} empty={switches.length ? "No timetables. Every socket is always on." : "This needs a switch that is read with SNMP version 3."}>{data.list.map((h, i) => <tr key={i} onClick={() => edit(i, h)}>
      <td><Open onClick={() => edit(i, h)}>{h.name}</Open></td><td className="eq-text">{named(h.equipment)}<small className="cx-hint">{h.sockets.map(short).join(", ")}</small></td>
      <td>{clock(h.from)} to {clock(h.to)}<small className="cx-hint">{daysOf(h.days)}</small></td><td className="eq-text">{state(h)}</td></tr>)}</Table>
    {draft && <Form key={draft.at} start={draft.h} switches={switches} name={named} busy={busy} said={<Said said={said} />} onClose={() => setDraft(null)} onSave={(h) => save(draft.at < data.list.length ? data.list.map((x, i) => (i === draft.at ? h : x)) : [...data.list, h], "Saved.")}
      onRemove={draft.at < data.list.length ? () => save(data.list.filter((_, i) => i !== draft.at), "Removed. Its sockets are on again.") : undefined} />}
  </Panel>;
}

function Form({ start, switches, name, busy, said, onClose, onSave, onRemove }: { start: Hours; switches: Item[]; name: (id: string) => string; busy: boolean; said: React.ReactNode; onClose: () => void; onSave: (h: Hours) => void; onRemove?: () => void }) {
  const [h, set] = useState(start), put = (more: Partial<Hours>) => set({ ...h, ...more }), d = usePoll<{ list: Port[] }>("/api/dm/equipment/" + encodeURIComponent(h.equipment), 60_000);
  const flip = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]), order = d?.list.map((p) => p.name) ?? [];
  /** In the order they have on the switch. */
  const pickOf = (name: string) => flip(h.sockets, name).sort((a, b) => order.indexOf(a) - order.indexOf(b)), gone = d ? h.sockets.filter((s) => !d.list.some((p) => p.name === s)) : [];
  const time = (label: string, k: "from" | "to") => <label className="field"><span>{label}</span><input className="input" type="time" required value={clock(h[k])} onChange={(e) => e.target.value && put({ [k]: minute(e.target.value) })} /></label>;
  return <Drawer title={start.name || "New timetable"} onClose={onClose}>{said}<form onSubmit={(e) => { e.preventDefault(); onSave(h); }}><div className="form-grid">
    <Text label="Name" wide required value={h.name} placeholder="Meeting rooms at night" onChange={(v) => put({ name: v.slice(0, 80) })} />
    <Pick label="Switch" wide value={h.equipment} options={[...switches, ...(switches.some((s) => s.id === h.equipment) ? [] : [{ id: h.equipment, name: name(h.equipment) }])].map((s) => [s.id, s.name])} onChange={(equipment) => put({ equipment, sockets: [] })} />
    <fieldset className="cx-plain span-2"><legend className="cx-label">Sockets{h.sockets.length > 0 && `, ${h.sockets.length} chosen`}</legend>
      {!d ? <p className="cx-hint" role={d === null ? "alert" : undefined}>{d === null ? "The sockets can’t be read right now." : "Loading…"}</p> : !d.list.length ? <p className="cx-hint">This switch doesn’t answer, so its sockets can’t be listed.</p> :
        <div className="eq-face">{d.list.map((p) => <button key={p.index} type="button" aria-pressed={h.sockets.includes(p.name)} disabled={!!p.neighbour && !h.sockets.includes(p.name)} data-state={p.up ? "up" : p.enabled ? "empty" : "off"} title={p.neighbour ? "Leads to " + p.neighbour : p.label || p.name}
          aria-label={`${p.name}${p.label ? ", " + p.label : ""}, ${p.neighbour ? "leads to " + p.neighbour : p.up ? "in use" : p.enabled ? "empty" : "switched off"}`} onClick={() => put({ sockets: pickOf(p.name) })}>{short(p.name)}</button>)}</div>}
      {gone.length > 0 && <p className="cx-hint">Not on the switch any more: {gone.join(", ")}. <button type="button" className="btn btn-sm" onClick={() => put({ sockets: h.sockets.filter((s) => !gone.includes(s)) })}>Leave them out</button></p>}</fieldset>
    {time("Off from", "from")}{time("On again at", "to")}
    <fieldset className="cx-plain span-2"><legend className="cx-label">On these days</legend><p className="cx-hint">A night counts as the day it starts on.</p><div className="cx-days">{DAYS.map(([n, label]) => <Tick key={n} label={label} checked={h.days.includes(n)} onChange={() => put({ days: flip(h.days, n) })} />)}</div></fieldset>
    <Tick label="Use this timetable" checked={h.on} onChange={(on) => put({ on })} hint="Without it, the sockets come on again at once." />
  </div><p className="cx-hint">Leave out sockets that must always work, such as the spare device, the headend, cameras and door locks. Times are in the hotel’s time zone. The switch’s SNMP user needs write access to ifAdminStatus. Most switches stop giving power to a socket that is off, but not all.</p>
    <div className="cx-actions">{onRemove && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => confirm(`Delete “${start.name}”? Its sockets come on again.`) && onRemove()}>Delete</button>}<span className="cx-grow" />
      <button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || !h.sockets.length || !h.days.length}>Save</button></div></form></Drawer>;
}
