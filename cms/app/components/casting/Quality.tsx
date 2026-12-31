"use client";

import RoomWall from "../console/RoomWall";
import { toneOf } from "../scene/View";
import { clock } from "../../lib/local-time";
import { compareDrops } from "../../lib/media-review";
import { TrendingUp, ArrowUpRight } from "lucide-react";
import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import { grade, REASON, worstFirst, type CastTest, type RoomQuality } from "../../lib/cast-quality";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { Open, Panel, Pick, Table, Tick } from "../gateway/kit";
import Said from "../Said";

type Plan = {
  holds?: {id:string;reason:string}[] | null;
  incidents?: {step:string;hint:string;rooms:{room:string;id:string}[]}[] | null;
  on: boolean; proactive?: boolean; warnings?: {id:string;room:string;reason:string}[] | null; from: number; to: number; every: 1 | 7 | 30; held: boolean; waiting: number | null };
const SHOW = [["all", "All"], ["Poor", "Poor"], ["Fair", "Fair"], ["Good", "Good"], ["Not known yet", "Not known"]] as const;
const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const hours = (h: number) => (h < 0.1 ? "None" : h.toLocaleString(undefined, { maximumFractionDigits: h < 10 ? 1 : 0 }) + " h");

type Receipt = { room:string; label:string; requested:number; confirmed:number | null; seen:number | null; overdue:boolean };

function ResetReceipts() {
  const data = usePoll<{at:number; screens:Receipt[]}>("/api/ops/tv-resets", 15_000);
  const [query, search] = useState("");
  const [onlyPending, filter] = useState(true);
  const [limit, show] = useState(10);
  if (!data) return data === null ? <p role="status" className="notice">TV checkout confirmations unavailable.</p> : null;
  const pending = data.screens.filter(t => !t.confirmed);
  const overdue = pending.filter(t => t.overdue).length;
  const rows = (onlyPending ? pending : data.screens).filter(t => t.room.toLowerCase().includes(query.toLowerCase().trim()));
  return <Panel title="TV checkout confirmations" note="Latest reset per enrolled screen. The app confirms when it clears guest content. Check native streaming accounts separately.">
    <div className="cx-tools">
      <strong className={overdue ? "status status-offline" : ""}>{overdue} overdue</strong>
      <span>{pending.length - overdue} waiting · {data.screens.length - pending.length} confirmed in 24 h</span>
      <input className="input" aria-label="Find room by number" placeholder="Room number" value={query}
        onChange={e => { search(e.target.value); show(10); }} />
      <button className="btn btn-sm" type="button" onClick={() => { filter(!onlyPending); show(10); }}>
        {onlyPending ? "Include confirmed" : "Pending only"}
      </button>
    </div>
    <Table head={["Room", "Screen", "Requested", "Last contact", "App reset"]} empty={query ? "No matching screens" : onlyPending ? "No pending confirmations" : "No recent resets"}>
      {rows.slice(0, limit).map((t,i) => <tr key={i}>
        <td>{t.room}</td><td>{t.label}</td><td>{when(t.requested)}</td><td>{t.seen ? when(t.seen) : "Unknown"}</td>
        <td>{t.confirmed ? <span className="status status-online">Confirmed {when(t.confirmed)}</span>
          : t.overdue ? <><span className="status status-offline">Check TV before arrival</span>
            <div>{!t.seen || t.seen < t.requested ? "Check power and network" : "Verify the TV app version and welcome screen"}</div></>
          : "Waiting for TV"}</td>
      </tr>)}
    </Table>
    {rows.length > limit && <button type="button" className="btn btn-sm" onClick={() => show(limit + 20)}>Show more</button>}
  </Panel>;
}

/** Casting, Quality: how well casting works in each room, why, and a real test. */
const onWall = (d: RoomQuality) => { const [cls, text] = grade(d.score); return { id: d.id, room: d.room ?? d.name, state: toneOf(cls), text: d.score === null ? text : `${text}, ${d.score} of 100` }; };

export default function Quality() {
  const { can } = useCmsAuth(), { act, busy, version, said } = useAct();
  const data = usePoll<{ at: number; devices: RoomQuality[] }>("/api/dm/casting/quality?v=" + version, 15_000), plan = usePoll<Plan>("/api/ops/cast-tests?v=" + version, 30_000);
  const [show, setShow] = useState<string>("all"), [open, setOpen] = useState<string | null>(null), [draft, setDraft] = useState<Plan | null>(null), [testing, setTesting] = useState("");
  const all = [...(data?.devices ?? [])].sort(worstFirst), shown = all.filter((d) => show === "all" || grade(d.score)[1] === show), one = all.find((d) => d.id === open);
  const trends = all.flatMap(device => {
    const trend = compareDrops(device.days);
    return trend ? [{device, ...trend}] : [];
  }).sort((a,b) => b.change - a.change);
  const rising = trends.filter(t => t.rising);
  const [includeStable, include] = useState(false);
  const [limit, more] = useState(10);
  const display = includeStable ? trends : rising;
  const hold = !plan?.holds ? "Waiting for current room and receiver status." : plan.holds.find(h=>h.id===one?.id)?.reason;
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
    <details className="op-review">
      <summary><TrendingUp size={19} aria-hidden /> Casting drop trends
        <span>{!data ? "Awaiting data" : !trends.length ? "Building baseline" : rising.length + " rising · " + trends.length + " compared"}</span>
      </summary>
      <p>Compare the last six complete hotel days with the six before. Each period needs three hours across at least two days. {all.length - trends.length} receivers need more history.</p>
      <p>Flag at least three drops when the hourly rate doubles and increases by at least 0.25. Check Wi-Fi and receiver tests before taking action.</p>
      {!!trends.length && <button className="btn btn-sm" type="button" aria-pressed={includeStable} onClick={() => { include(!includeStable); more(10); }}>{includeStable ? "Rising rates only" : "Compare all receivers"}</button>}
      {display.slice(0,limit).map(({ device, recent, previous, rising }) =>
        <div className="op-review-row" key={device.id}>
          <strong>{device.room ? "Room " + device.room : device.name}</strong>
          <span>{previous.rate.toFixed(2)} → {recent.rate.toFixed(2)} drops/h · {recent.cuts} in {hours(recent.hours)}</span>
          {rising && <span className="status status-degraded">Rising</span>}
          <button className="btn btn-sm" type="button" onClick={() => setOpen(device.id)}>Inspect receiver <ArrowUpRight size={15} aria-hidden /></button>
        </div>)}
      {display.length > limit && <button className="btn btn-sm" type="button" onClick={() => more(limit + 20)}>Show more</button>}
    </details>
    <Panel title="Shared casting failures" note="Three or more rooms with the same failed test stage in the last 30 minutes. A match pauses further automatic restarts for that stage.">
      <div className="cx-pad">
      {!plan?.incidents ? <p role="status">Waiting for current diagnostics.</p> :
        !plan.incidents.length ? <span>No matching pattern in the latest tests. Untested rooms have no evidence.</span> :
        plan.incidents.map(i=><div key={i.step} className="notice">
          <strong>{i.rooms.length} rooms · {i.step}</strong> {i.hint}
          <div className="cx-buttons">{i.rooms.map(r=><button type="button" key={r.id} className="btn btn-sm" onClick={()=>{setShow("all");setOpen(r.id)}}>Room {r.room}</button>)}</div>
        </div>)}
      </div>
    </Panel>
    <ResetReceipts />
    {plan?.warnings === null && <p role="status" className="notice">Receiver diagnostics unavailable. Check the device manager.</p>}
    {!!plan?.warnings?.length && <Panel title="Check before arrival" note="Empty rooms with recent drops or a slow, stalled receiver. Open a room to inspect the readings.">
      <div className="cx-pad">{plan.warnings.map(w => <button type="button" key={w.id} className="btn btn-sm" onClick={() => { setShow("all"); setOpen(w.id); }}>Room {w.room} · {w.reason}</button>)}</div>
    </Panel>}
    <Panel title="Rooms, worst first" note="Out of 100, from drops while guests cast, reply times and Wi-Fi over seven days, and the last test. A TV that is switched off never lowers it.">
      <div className="cx-tools"><div className="segmented" role="group" aria-label="Show">{SHOW.map(([k, label]) => <button key={k} type="button" className="btn btn-sm" aria-pressed={show === k} onClick={() => setShow(k)}>{label} {k === "all" ? all.length : all.filter((d) => grade(d.score)[1] === k).length}</button>)}</div></div>
      {!!all.length && <RoomWall names={{ ok: "Works well", warn: "Needs a look", bad: "Works badly", none: "Not known" }} empty="" plain={null} open={setOpen} all={all.map(onWall)} rooms={shown.map(onWall)} />}
      <Table head={["Room", "Quality", "Why", "Cast this week", "Wi-Fi", "Last test"]} empty={data === undefined ? "Loading…" : data === null ? "The Chromecasts can’t be read right now." : all.length ? "No room matches." : "No Chromecasts yet."}>
        {shown.map((d) => { const [cls, text] = grade(d.score); return <tr key={d.id} onClick={() => setOpen(d.id)}>
          <td><Open onClick={() => setOpen(d.id)}>{d.room ?? d.name}</Open></td><td><span className={"status " + cls}>{text}{d.score !== null && `, ${d.score}`}</span></td>
          <td>{d.checkoutPending && <div className="status status-degraded">{d.checkoutOverdue ? "Check receiver before arrival" : "Checkout stop pending"}</div>}{d.reasons.length ? d.reasons.map((r) => REASON[r][0]).join(". ") : d.checkoutPending ? null : d.score === null ? "It has not been on since readings began" : "Nothing found"}</td>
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
      {can("devices.control") && <div className="cx-actions"><span className="cx-hint">{hold || (one.casting || one.checkoutPending ? "Wait for playback or cleanup to finish." : "Takes about 15 seconds. The TV may switch on.")}</span><span className="cx-grow" /><button className="btn btn-primary" disabled={busy || !!hold || one.checkoutPending || one.casting || !one.live} onClick={() => void test(one)}>{testing === one.id ? "Testing…" : "Test casting now"}</button></div>}
    </Drawer>}
  </>;
}
