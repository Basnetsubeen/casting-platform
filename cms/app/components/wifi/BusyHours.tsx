"use client";

import { Plus } from "lucide-react";
import { useState } from "react";
import { Open, Panel, Table, Tick } from "../gateway/kit";
import SaveDrawer from "./SaveDrawer";
import { mbps, type BusyWindow, type Plan } from "./shared";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"], WEEK = [1, 2, 3, 4, 5, 6, 0];
const daysText = (d: number[]) => (d.length === 7 ? "Every day" : WEEK.filter((n) => d.includes(n)).map((n) => DAYS[n].slice(0, 3)).join(", "));
const flip = <T,>(list: T[], v: T, on: boolean) => (on ? [...list, v] : list.filter((x) => x !== v));

/** The busy hours of one hotel, or of every hotel under a part of the organisation. `above` lists the ones set higher up. */
export default function BusyHours({ list, above = [], plans, save, note }: { list: BusyWindow[] | null; above?: { from: string; w: BusyWindow }[]; plans?: Plan[]; save?: (next: BusyWindow[]) => Promise<unknown>; note: string }) {
  const [open, setOpen] = useState<{ i: number; w: BusyWindow } | null>(null);
  const set = (patch: Partial<BusyWindow>) => setOpen((o) => o && { ...o, w: { ...o.w, ...patch } });
  const scope = (w: BusyWindow) => (w.planIds.length ? w.planIds.map((id) => plans?.find((p) => p.id === id)?.name ?? "A deleted plan").join(", ") : "Every plan");
  return <Panel title="Busy hours" note={note}
    action={save && <button type="button" className="btn btn-sm" onClick={() => setOpen({ i: list?.length ?? 0, w: { days: [...WEEK], from: "19:00", to: "23:00", percent: 60, planIds: [] } })} disabled={!list || list.length >= 10}><Plus size={15} aria-hidden /> Add busy hours</button>}>
    <Table head={["When", "Days", "Plans", "Speed", "Set by"]} empty={list ? "None. Every plan runs at full speed all day." : "Loading…"}>
      {[...above.map(({ from, w }, i) => <tr key={"a" + i} style={{ cursor: "default" }}><td>{w.from} to {w.to}</td><td>{daysText(w.days)}</td><td>Every plan</td><td>{w.percent}% of the plan</td><td>{from}</td></tr>),
      ...(list ?? []).map((w, i) => <tr key={i} onClick={() => save && setOpen({ i, w })} style={save ? undefined : { cursor: "default" }}>
        <td>{save ? <Open onClick={() => setOpen({ i, w })}>{w.from} to {w.to}</Open> : `${w.from} to ${w.to}`}</td><td>{daysText(w.days)}</td><td style={{ whiteSpace: "normal" }}>{scope(w)}</td><td>{w.percent}% of the plan</td><td>Here</td></tr>)]}
    </Table>
    {open && save && <SaveDrawer title={list?.[open.i] ? "Busy hours" : "Add busy hours"} onClose={() => setOpen(null)} save={() => save([...list!.slice(0, open.i), open.w, ...list!.slice(open.i + 1)])}
      remove={list?.[open.i] ? { ask: "Remove these busy hours?", run: () => save(list!.filter((_, i) => i !== open.i)) } : undefined}>
      <div className="form-grid">
        <label className="field"><span>From</span><input className="input" type="time" required value={open.w.from} onChange={(e) => set({ from: e.target.value })} /></label>
        <label className="field"><span>To</span><input className="input" type="time" required value={open.w.to} onChange={(e) => set({ to: e.target.value })} />{open.w.to < open.w.from && <small className="cx-hint">Ends the next day.</small>}</label>
        <label className="field span-2"><span>Share of the plan’s speed (%)</span><input className="input" type="number" required min={5} max={95} value={open.w.percent} onChange={(e) => set({ percent: Number(e.target.value) })} />
          <small className="cx-hint">A 20 Mbps plan would run at {mbps(200 * open.w.percent)}.</small></label>
        <fieldset className="cx-plain span-2"><legend className="cx-label">Days</legend>{WEEK.map((n) => <Tick key={n} label={DAYS[n]} checked={open.w.days.includes(n)} onChange={(on) => set({ days: flip(open.w.days, n, on) })} />)}</fieldset>
        {plans && <fieldset className="cx-plain span-2"><legend className="cx-label">Only these plans</legend><small className="cx-hint">Choose none for every plan.</small>{plans.map((p) => <Tick key={p.id} label={p.name} checked={open.w.planIds.includes(p.id)} onChange={(on) => set({ planIds: flip(open.w.planIds, p.id, on) })} />)}</fieldset>}
      </div>
    </SaveDrawer>}
  </Panel>;
}
