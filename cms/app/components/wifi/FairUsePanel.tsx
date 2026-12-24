"use client";

import { Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { Open, Panel, Table, Tick } from "../gateway/kit";
import LimitDrawer from "./LimitDrawer";
import SaveDrawer from "./SaveDrawer";
import { bytes, mbps, when, type BusyWindow, type DeviceRule, type Plan } from "./shared";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"], WEEK = [1, 2, 3, 4, 5, 6, 0];
const daysText = (d: number[]) => (d.length === 7 ? "Every day" : WEEK.filter((n) => d.includes(n)).map((n) => DAYS[n].slice(0, 3)).join(", "));
const ruleText = (r: DeviceRule) => r.blocked ? "Blocked" : r.unlimited ? "No limits" : [r.downKbps && mbps(r.downKbps) + " down", r.upKbps && mbps(r.upKbps) + " up", r.dataMb && bytes(r.dataMb * 1e6)].filter(Boolean).join(", ") || "Name only";

/** Guest gateway → Limits: busy hours for everyone, and what single devices may do. */
export default function FairUsePanel() {
  const { token, can } = useCmsAuth();
  const [busy, setBusy] = useState<BusyWindow[] | null>(null), [rules, setRules] = useState<DeviceRule[] | null>(null), [plans, setPlans] = useState<Plan[]>([]), [error, setError] = useState("");
  const [open, setOpen] = useState<{ i: number; w: BusyWindow } | null>(null), [device, setDevice] = useState<DeviceRule | null>(null);
  const it = can("network.manage");
  const load = useCallback(async () => {
    if (!token) return;
    try {
      const [fair, list, all] = await Promise.all([api<{ busy: BusyWindow[] }>(token, "/api/wifi/fair-use"), api<DeviceRule[]>(token, "/api/wifi/device-rules"), api<Plan[]>(token, "/api/wifi/plans")]);
      setBusy(fair.busy); setRules(list); setPlans(all); setError("");
    } catch (e) { setError((e as Error).message); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);
  const save = async (next: BusyWindow[]) => { await api(token!, "/api/wifi/fair-use", { method: "PUT", body: { busy: next } }); await load(); };
  const set = (patch: Partial<BusyWindow>) => setOpen((o) => o && { ...o, w: { ...o.w, ...patch } });
  const flip = <T,>(list: T[], v: T, on: boolean) => (on ? [...list, v] : list.filter((x) => x !== v));
  return <>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    <Panel title="Busy hours" note="Slow plans down when everyone is online, so one room can’t take the whole line."
      action={it && <button type="button" className="btn btn-primary btn-sm" onClick={() => setOpen({ i: busy?.length ?? 0, w: { days: [...WEEK], from: "19:00", to: "23:00", percent: 60, planIds: [] } })} disabled={!busy || busy.length >= 10}><Plus size={15} /> Add busy hours</button>}>
      <Table head={["When", "Days", "Plans", "Speed"]} empty={busy ? "None. Every plan runs at full speed all day." : "Loading…"}>
        {(busy ?? []).map((w, i) => <tr key={i} onClick={() => it && setOpen({ i, w })} style={it ? undefined : { cursor: "default" }}>
          <td>{it ? <Open onClick={() => setOpen({ i, w })}>{w.from} to {w.to}</Open> : `${w.from} to ${w.to}`}</td><td>{daysText(w.days)}</td><td style={{ whiteSpace: "normal" }}>{w.planIds.length ? w.planIds.map((id) => plans.find((p) => p.id === id)?.name ?? "A deleted plan").join(", ") : "Every plan"}</td><td>{w.percent}% of the plan</td></tr>)}
      </Table>
    </Panel>
    <Panel title="Single devices" note="Add one from Online now. Devices that lose their limits go back to their plan.">
      <Table head={["Device", "Limits", "Until", "Set by"]} empty={rules ? "No device has its own limits." : "Loading…"}>
        {(rules ?? []).map((r) => <tr key={r.mac} onClick={() => setDevice(r)}><td><Open onClick={() => setDevice(r)}>{r.label || r.mac}</Open>{r.label && <small className="cx-hint mono">{r.mac}</small>}</td>
          <td><span className={r.blocked ? "status status-offline" : undefined}>{ruleText(r)}</span></td><td>{r.until ? when(r.until) : "Removed by hand"}</td><td>{r.updatedBy}</td></tr>)}
      </Table>
    </Panel>
    {device && <LimitDrawer macs={[device.mac]} name={device.label || device.mac} rule={device} onClose={() => setDevice(null)} onSaved={load} />}
    {open && <SaveDrawer title={busy?.[open.i] ? "Busy hours" : "Add busy hours"} onClose={() => setOpen(null)} save={() => save([...busy!.slice(0, open.i), open.w, ...busy!.slice(open.i + 1)])}
      remove={busy?.[open.i] ? { ask: "Remove these busy hours?", run: () => save(busy!.filter((_, i) => i !== open.i)) } : undefined}>
      <div className="form-grid">
        <label className="field"><span>From</span><input className="input" type="time" required value={open.w.from} onChange={(e) => set({ from: e.target.value })} /></label>
        <label className="field"><span>To</span><input className="input" type="time" required value={open.w.to} onChange={(e) => set({ to: e.target.value })} />{open.w.to < open.w.from && <small className="cx-hint">Ends the next day.</small>}</label>
        <label className="field span-2"><span>Share of the plan’s speed (%)</span><input className="input" type="number" required min={5} max={95} value={open.w.percent} onChange={(e) => set({ percent: Number(e.target.value) })} />
          <small className="cx-hint">A 20 Mbps plan would run at {mbps(200 * open.w.percent)}.</small></label>
        <fieldset className="cx-plain span-2"><legend className="cx-label">Days</legend>{WEEK.map((n) => <Tick key={n} label={DAYS[n]} checked={open.w.days.includes(n)} onChange={(on) => set({ days: flip(open.w.days, n, on) })} />)}</fieldset>
        <fieldset className="cx-plain span-2"><legend className="cx-label">Only these plans</legend><small className="cx-hint">Choose none for every plan.</small>{plans.map((p) => <Tick key={p.id} label={p.name} checked={open.w.planIds.includes(p.id)} onChange={(on) => set({ planIds: flip(open.w.planIds, p.id, on) })} />)}</fieldset>
      </div>
    </SaveDrawer>}
  </>;
}
