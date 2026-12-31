"use client";

import { localDay as stamp } from "../../lib/local-time";
import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import Drawer from "../Drawer";
import { Bars } from "../charts";
import Report from "../Report";
import { Num, Open, Panel, Pick, Table } from "../gateway/kit";
import Said from "../Said";
import { usePoll } from "./bits";

/** Mirrors GET /api/ops/availability in backend/src/availability.ts. */
type Item = { id: string; name: string; kind: "service" | "equipment"; target: number; percent: number | null; met: boolean | null; checked: number; downMinutes: number; allowedMinutes: number; days: [day: string, percent: number | null][] };
type Data = { target: number; targets: Record<string, number>; equipment: boolean; items: Item[] };
const RANGE: [string, string][] = [["1", "Today"], ["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["365", "Last year"]];
const spell = (m: number) => (m < 1 ? (m ? "Under a minute" : "None") : m < 120 ? Math.round(m) + " min" : m < 2880 ? (m / 60).toFixed(1) + " h" : (m / 1440).toFixed(1) + " days");

/** One bar for each of the last 30 days, judged against the target. */
function Strip({ item }: { item: Item }) {
  const by = new Map(item.days), all = Array.from({ length: 30 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - 29 + i); return stamp(d); });
  return <div className="eq-days"><span aria-hidden>{all.map((d) => { const v = by.get(d) ?? null; return <i key={d} data-state={v === null ? "none" : v >= item.target ? "ok" : v >= item.target - 2 ? "some" : "bad"} title={`${d}: ${v === null ? "not checked" : v + "%"}`} />; })}</span></div>;
}

/** System → Availability: how much of the time each part worked, next to what the hotel promised. */
export default function Availability() {
  const { act, busy, version, said, clear } = useAct(), { can } = useCmsAuth();
  const [days, setDays] = useState("30"), [open, setOpen] = useState<string | null>(null), [goal, setGoal] = useState<number>(0);
  const data = usePoll<Data>(`/api/ops/availability?days=${days}&v=${version}`, 60_000);
  if (!data) return <section className="panel"><div className="empty" role={data === null ? "alert" : undefined}>{data === null ? "Availability can’t be read right now." : "Loading…"}</div></section>;
  const known = data.items.filter((i) => i.percent !== null), missed = known.filter((i) => !i.met).length, item = data.items.find((i) => i.id === open), edit = can("config.manage");
  const save = async (targets: Record<string, number>, target = data.target) => { if (await act("PUT", "/api/ops/availability/targets", { target, targets }, "Saved.")) setOpen(null); };
  const start = (id: string, target: number) => { clear(); setGoal(target); setOpen(id); };
  return <>
    {!open && <Said said={said} />}
    {!data.equipment && <p className="notice notice-error" role="alert">Switches and access points can’t be read right now, so they are missing here.</p>}
    <Panel title={known.length ? (missed ? `${missed} of ${known.length} missed their target` : `All ${known.length} met their target`) : "Nothing checked in this time yet"}
      note="Slow still counts as working. Time nobody could check counts as neither, and is shown on its own."
      action={<div className="cx-buttons" style={{ alignItems: "flex-end" }}><Pick label="Time" value={days} options={RANGE} onChange={setDays} /><Report title="Availability" sub={RANGE.find(([v]) => v === days)![1]} disabled={!known.length}>{() => <>
          <div className="mr-charts">
            <Bars title="Time down, minutes" rows={[...known].sort((a, b) => b.downMinutes - a.downMinutes).slice(0, 12).map((i) => ({ label: i.name, value: i.downMinutes, bad: !i.met }))} />
            <Bars title="Days below the target" rows={known.map((i) => ({ label: i.name, value: i.days.filter(([, v]) => v !== null && v < i.target).length, bad: !i.met })).sort((a, b) => b.value - a.value).slice(0, 12)} />
          </div>
          <Table head={["Part", "Working", "Target", "Time down", "Checked", "Last 30 days"]} empty="">{data.items.map((i) => <tr key={i.id} style={{ cursor: "default" }}><td>{i.name}</td><td>{i.percent === null ? "Not checked" : `${i.percent}%${i.met ? "" : ", missed"}`}</td><td>{i.target}%</td><td>{i.percent === null ? "—" : spell(i.downMinutes)}</td><td>{i.checked}%</td><td><Strip item={i} /></td></tr>)}</Table></>}</Report>
        {edit && <button type="button" className="btn btn-sm" onClick={() => start("*", data.target)}>Usual target, {data.target}%</button>}</div>}>
      <Table head={["Part", "Working", "Target", "Time down", "Checked", "Last 30 days"]} empty="Records start with the next check.">{data.items.map((i) => { const used = i.allowedMinutes ? Math.min(100, (i.downMinutes / i.allowedMinutes) * 100) : i.downMinutes ? 100 : 0; return <tr key={i.id} onClick={edit ? () => start(i.id, i.target) : undefined} style={edit ? undefined : { cursor: "default" }}>
        <td>{edit ? <Open onClick={() => start(i.id, i.target)}>{i.name}</Open> : i.name}{i.kind === "equipment" && <small className="cx-hint">Switch or access point</small>}</td>
        <td><span className={"status " + (i.met === null ? "" : i.met ? "status-online" : "status-offline")}>{i.percent === null ? "Not checked" : `${i.percent}%${i.met ? "" : ", missed"}`}</span></td><td>{i.target}%</td>
        <td className="eq-text">{i.percent === null ? "—" : <>{spell(i.downMinutes)}<small className="cx-hint">of {spell(i.allowedMinutes).toLowerCase()} allowed</small><span className="av-used" data-over={i.met === false || undefined} aria-hidden><i style={{ width: used + "%" }} /></span></>}</td>
        <td>{i.checked || i.percent === null ? i.checked + "%" : "Under 1%"}</td><td><Strip item={i} /></td></tr>; })}</Table>
    </Panel>
    {open && <Drawer title={open === "*" ? "Usual target" : item?.name ?? "Target"} onClose={() => setOpen(null)}><Said said={said} />
      <form onSubmit={(e) => { e.preventDefault(); void (open === "*" ? save(data.targets, goal) : save({ ...data.targets, [open]: goal })); }}>
        <div className="form-grid"><Num label="Working, percent of the time" wide min={50} max={100} value={goal || undefined} onChange={setGoal} hint={goal >= 50 && goal <= 100 ? `Allows ${spell((1 - goal / 100) * 30 * 1440).toLowerCase()} down in 30 days.` : "From 50 to 100."} /></div>
        <div className="cx-actions">{open !== "*" && open in data.targets && <button type="button" className="btn" disabled={busy} onClick={() => { const { [open]: _, ...rest } = data.targets; void save(rest); }}>Use the usual target</button>}<span className="cx-grow" /><button className="btn btn-primary" disabled={busy || goal < 50 || goal > 100}>Save</button></div></form></Drawer>}
  </>;
}
