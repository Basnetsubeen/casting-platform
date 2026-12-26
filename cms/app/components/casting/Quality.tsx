"use client";

import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import { grade, REASON, worstFirst, type CastTest, type RoomQuality } from "../../lib/cast-quality";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { Open, Panel, Pick, Table, Tick } from "../gateway/kit";
import Said from "../Said";

type Plan = { on: boolean; proactive?: boolean; warnings?: {id:string;room:string;reason:string}[] | null; from: number; to: number; every: 1 | 7 | 30; held: boolean; waiting: number | null };
const SHOW = [["all", "All"], ["Poor", "Poor"], ["Fair", "Fair"], ["Good", "Good"], ["Not known yet", "Not known"]] as const;
const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`, mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const hours = (h: number) => (h < 0.1 ? "None" : h.toLocaleString(undefined, { maximumFractionDigits: h < 10 ? 1 : 0 }) + " h");

/** Casting, Quality: how well casting works in each room, why, and a real test. */
export default function Quality() {
  const { can } = useCmsAuth(), { act, busy, version, said } = useAct();
  const data = usePoll<{ at: number; devices: RoomQuality[] }>("/api/dm/casting/quality?v=" + version, 15_000), plan = usePoll<Plan>("/api/ops/cast-tests?v=" + version, 30_000);
  const [show, setShow] = useState<string>("all"), [open, setOpen] = useState<string | null>(null), [draft, setDraft] = useState<Plan | null>(null), [testing, setTesting] = useState("");
  const all = [...(data?.devices ?? [])].sort(worstFirst), shown = all.filter((d) => show === "all" || grade(d.score)[1] === show), one = all.find((d) => d.id === open);
  const known = all.filter((d) => d.score !== null), good = known.filter((d) => d.score! >= 85).length, week = all.reduce((n, d) => ({ h: n.h + d.hours, c: n.c + d.cuts }), { h: 0, c: 0 });
  const test = async (d: RoomQuality) => { setTesting(d.id); await act<CastTest>("POST", `/api/dm/casting/test/${encodeURIComponent(d.id)}`, {}, (r) => `${d.room ? "Room " + d.room : d.name}: ${r.message}`); setTesting(""); };
  const p = draft ?? plan, set = (v: Partial<Plan>) => setDraft({ ...p!, ...v });
  return <>
    {!one && <Said said={said} />}
    <section className="kpis" aria-label="This week">
      <div className="kpi"><div className="kpi-label">Rooms that work well</div><div className="kpi-value">{known.length ? `${good} of ${known.length}` : "Not known"}</div></div>
      <div className="kpi"><div className="kpi-label">Hours cast this week</div><div className="kpi-value">{data ? Math.round(week.h).toLocaleString() : "Not known"}</div></div>
      <div className="kpi"><div className="kpi-label">Drops while casting</div><div className="kpi-value">{data ? week.c.toLocaleString() : "Not known"}</div></div>
    </section>
    {plan?.warnings === null && <p role="status" className="notice">Receiver diagnostics unavailable. Check the device manager.</p>}
    {!!plan?.warnings?.length && <Panel title="Check before arrival" note="Empty rooms with recent drops or a slow, stalled receiver. Open a room to inspect the readings.">
      <div className="cx-pad">{plan.warnings.map(w => <button type="button" key={w.id} className="btn btn-sm" onClick={() => { setShow("all"); setOpen(w.id); }}>Room {w.room} · {w.reason}</button>)}</div>
    </Panel>}
    <Panel title="Rooms, worst first" note="Out of 100, from drops while guests cast, reply times and Wi-Fi over seven days, and the last test. A TV that is switched off never lowers it.">
      <div className="cx-tools"><div className="segmented" role="group" aria-label="Show">{SHOW.map(([k, label]) => <button key={k} type="button" className="btn btn-sm" aria-pressed={show === k} onClick={() => setShow(k)}>{label} {k === "all" ? all.length : all.filter((d) => grade(d.score)[1] === k).length}</button>)}</div></div>
      <Table head={["Room", "Quality", "Why", "Cast this week", "Wi-Fi", "Last test"]} empty={data === undefined ? "Loading…" : data === null ? "The Chromecasts can’t be read right now." : all.length ? "No room matches." : "No Chromecasts yet."}>
        {shown.map((d) => { const [cls, text] = grade(d.score); return <tr key={d.id} onClick={() => setOpen(d.id)}>
          <td><Open onClick={() => setOpen(d.id)}>{d.room ?? d.name}</Open></td><td><span className={"status " + cls}>{text}{d.score !== null && `, ${d.score}`}</span></td>
          <td>{d.checkoutPending && <div className="status status-degraded">Checkout stop pending</div>}{d.reasons.length ? d.reasons.map((r) => REASON[r][0]).join(". ") : d.checkoutPending ? null : d.score === null ? "It has not been on since readings began" : "Nothing found"}</td>
          <td>{hours(d.hours)}{d.cuts > 0 && `, ${d.cuts} ${d.cuts === 1 ? "drop" : "drops"}`}</td><td>{d.wifi === null ? "Not reported" : d.wifi + " dBm"}</td><td>{d.test ? (d.test.ok ? "Played, " : "Failed, ") + when(d.test.at) : "Never"}</td></tr>; })}
      </Table>
    </Panel>
    {p && <Panel title="Test empty rooms by themselves" note="Each test opens a player, shows a dark, silent clip for a few seconds and closes it. A room with a guest, a paired phone or anything playing is left alone. To act on failures, add an automation for “A casting test fails”.">
      <form className="cx-pad" onSubmit={(e) => { e.preventDefault(); void act("PUT", "/api/ops/cast-tests", { on: p.on, proactive: !!p.proactive, from: p.from, to: p.to, every: p.every }, "Saved.").then((ok) => ok && setDraft(null)); }}>
        <fieldset className="cx-plain" disabled={busy || !can("devices.manage")}><div className="form-grid">
          <Tick label="Test empty rooms" checked={p.on} onChange={(on) => set({ on })} hint="Casting can switch a TV on, and it may stay on. Choose hours when nobody minds." />
          {p.on && <><Tick label="Recheck at-risk rooms early" checked={!!p.proactive} onChange={proactive => set({ proactive })} hint="Within these hours, check an empty room with warning signs up to once a day, even on a weekly or monthly schedule." /><label className="field"><span>From</span><input type="time" className="input" required value={clock(p.from)} onChange={(e) => e.target.value && set({ from: mins(e.target.value) })} /></label>
            <label className="field"><span>Until</span><input type="time" className="input" required value={clock(p.to)} onChange={(e) => e.target.value && set({ to: mins(e.target.value) })} /></label>
            <Pick label="Each room" value={String(p.every)} options={[["1", "Every day"], ["7", "Every week"], ["30", "Every month"]]} onChange={(v) => set({ every: Number(v) as Plan["every"] })} /></>}</div>
          {plan?.held && <p className="notice notice-error" role="alert">Stopped for today: five rooms in a row failed the same way. That points to the internet or this server, not the Chromecasts.</p>}
          {can("devices.manage") && <div className="cx-actions"><span className="cx-hint">{plan?.on && !draft ? (plan.waiting === null ? "How many are waiting isn’t known." : `${plan.waiting} empty ${plan.waiting === 1 ? "room is" : "rooms are"} waiting for a test.`) : ""}</span><span className="cx-grow" />{draft && <button type="button" className="btn" onClick={() => setDraft(null)}>Cancel</button>}<button className="btn btn-primary" disabled={!draft}>Save</button></div>}</fieldset>
      </form></Panel>}
    {one && <Drawer title={one.room ? "Room " + one.room : one.name} onClose={() => setOpen(null)}>
      <Said said={said} />
      <p><span className={"status " + grade(one.score)[0]}>{grade(one.score)[1]}{one.score !== null && `, ${one.score} of 100`}</span></p>
      {one.reasons.map((r) => <p key={r}><strong>{REASON[r][0]}</strong><br />{REASON[r][1]}</p>)}
      <dl className="facts-list">
        <dt>Now</dt><dd>{one.casting ? "A guest is casting" : one.live ? "Ready" : "Off, or can’t be reached"}</dd>
        <dt>Cast this week</dt><dd>{hours(one.hours)}, {one.cuts || "no"} {one.cuts === 1 ? "drop" : "drops"}</dd>
        <dt>Usual reply time</dt><dd>{one.replyMs === null ? "Not known" : one.replyMs + " ms"}</dd>
        <dt>Wi-Fi, average</dt><dd>{one.wifi === null ? "Not reported" : one.wifi + " dBm"}</dd>
        <dt>Last test</dt><dd>{one.test ? `${when(one.test.at)}. ${one.test.message}` : "Never tested"}</dd>
      </dl>
      <h3>Last 14 days</h3>
      <Table head={["Day", "Cast", "Drops"]} empty="Nothing was cast.">{one.days.filter((d) => d.hours > 0 || d.cuts).reverse().map((d) => <tr key={d.day} style={{ cursor: "default" }}><td>{new Date(d.day + "T12:00").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}</td><td>{hours(d.hours)}</td><td>{d.cuts}</td></tr>)}</Table>
      {can("devices.control") && <div className="cx-actions"><span className="cx-hint">{one.casting ? "Something is being cast, so it can’t be tested now." : "Takes about 15 seconds. The TV may switch on."}</span><span className="cx-grow" /><button className="btn btn-primary" disabled={busy || one.casting || !one.live} onClick={() => void test(one)}>{testing === one.id ? "Testing…" : "Test casting now"}</button></div>}
    </Drawer>}
  </>;
}
