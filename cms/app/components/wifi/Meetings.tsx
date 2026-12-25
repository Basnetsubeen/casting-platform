"use client";

import { useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { useAct } from "../../hooks/useAct";
import { backendUrl } from "../../lib/cms-config";
import { board, forField, joinCode, share, weekOf, type Meeting, type Report } from "../../lib/meetings";
import type { MeetingRoom } from "../casting/MeetingRooms";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { Num, Open, Panel, Pick, Table, Text, Tick } from "../gateway/kit";
import LineChart from "../LineChart";
import Said from "../Said";
import { printPoster } from "./printCards";
import { bytes, when, type Area, type Plan } from "./shared";

type Draft = { id?: string; title: string; place: string; from: string; to: string; openMinutes: number; planId: string; areaIds: string[]; devices: number; down: string; up: string; code: string; onScreens: boolean; castRooms: string[] };
const OPENS: [string, string][] = [["0", "When it starts"], ["15", "15 minutes before"], ["30", "30 minutes before"], ["60", "1 hour before"], ["240", "4 hours before"], ["1440", "1 day before"]];
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
/** The end carries its day when that is another day. */
const until = (m: Meeting) => new Date(m.startsAt).toDateString() === new Date(m.endsAt).toDateString() ? clock(m.endsAt) : new Date(m.endsAt).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
const state = (m: Meeting, now: number) => m.closed ? "Wi-Fi closed" : Date.parse(m.endsAt) <= now ? "Ended" : Date.parse(m.startsAt) <= now ? "On now" : Date.parse(m.startsAt) - m.openMinutes * 60_000 <= now ? "Wi-Fi open" : "Planned";
const LOOK: Record<string, string> = { "On now": "status-online", "Wi-Fi open": "status-online", "Wi-Fi closed": "status-offline" };
const speed = (kbps: number) => String(kbps / 1000), kbps = (text: string) => (text ? Math.round(Number(text) * 1000) : null);

/** Guest gateway → Meetings and events: what is on, where, and the Wi-Fi each event brings. */
export default function Meetings() {
  const { act, busy, version, said, clear } = useAct();
  const [week, setWeek] = useState(() => new Date()), [draft, setDraft] = useState<Draft | null>(null), [open, setOpen] = useState<string | null>(null);
  const days = weekOf(week), now = Date.now();
  const data = usePoll<{ events: Meeting[]; lineMbps: number | null }>(`/api/meetings?from=${days[0].toISOString()}&to=${days[7].toISOString()}&v=${version}`, 20_000);
  const plans = usePoll<Plan[]>("/api/wifi/plans", 300_000), areas = usePoll<Area[]>("/api/wifi/areas", 300_000), casts = usePoll<MeetingRoom[]>("/api/meeting-rooms", 300_000);
  if (!data || !plans || !areas) { const bad = [data, plans, areas].includes(null); return <section className="panel"><div className="empty" role={bad ? "alert" : undefined}>{bad ? "Events can’t be read right now." : "Loading…"}</div></section>; }
  const { events, lineMbps } = data, usable = plans.filter((p) => p.active), rows = board(events, areas, days), planned = events.find((e) => e.id === open);
  const plan = plans.find((p) => p.id === draft?.planId), each = draft && plan ? Number(draft.down) || plan.downKbps / 1000 : 0, all = Math.round(each * (draft?.devices ?? 0)), fair = share(each, all, lineMbps);
  const move = (n: number) => setWeek(new Date(week.getFullYear(), week.getMonth(), week.getDate() + n * 7));
  const add = () => { clear(); const at = new Date(Math.max(now, +days[0])); at.setHours(at.getHours() + 1, 0, 0, 0);
    setDraft({ title: "", place: "", from: forField(at), to: forField(new Date(+at + 3 * 3_600_000)), openMinutes: 30, planId: usable[0]?.id ?? "", areaIds: [], devices: 50, down: "", up: "", code: "", onScreens: true, castRooms: [] }); };
  const edit = (m: Meeting) => { clear(); setOpen(null); setDraft({ id: m.id, title: m.title, place: m.place, from: forField(new Date(m.startsAt)), to: forField(new Date(m.endsAt)), openMinutes: m.openMinutes, planId: m.planId, areaIds: m.areaIds, devices: m.devices, down: m.downKbps ? speed(m.downKbps) : "", up: m.upKbps ? speed(m.upKbps) : "", code: "", onScreens: m.onScreens, castRooms: m.castRooms ?? [] }); };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const { id, from, to, down, up, code, ...rest } = draft!;
    const r = await act<Meeting>(id ? "PUT" : "POST", "/api/meetings" + (id ? "/" + id : ""), { ...rest, startsAt: new Date(from).toISOString(), endsAt: new Date(to).toISOString(), downKbps: kbps(down), upKbps: kbps(up), ...(!id && code.trim() && { code: code.trim() }) }, "Saved.");
    if (r) { setDraft(null); setWeek(new Date(from)); setOpen(r.id); }
  };
  const cancel = async (m: Meeting) => { if (confirm(`Cancel “${m.title}”? Its Wi-Fi stops now${m.online ? ` for ${m.online} devices` : ""}, and its report goes with it.`) && await act("DELETE", "/api/meetings/" + m.id, undefined, "Cancelled.")) setOpen(null); };
  const today = weekOf(new Date())[0].getTime() === +days[0];
  return <>
    {!draft && !planned && <Said said={said} />}
    <Panel title={days[0].toLocaleDateString([], { day: "numeric", month: "long" }) + " to " + new Date(+days[7] - 1).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" })}
      note={lineMbps ? `Your internet lines measured ${lineMbps.toLocaleString()} Mbps together at their last speed test.` : "Run a speed test under Network, Internet lines, to see whether an event fits."}
      action={<div className="cx-buttons"><button type="button" className="btn btn-sm" aria-label="The week before" onClick={() => move(-1)}>Back</button><button type="button" className="btn btn-sm" disabled={today} onClick={() => setWeek(new Date())}>This week</button><button type="button" className="btn btn-sm" aria-label="The week after" onClick={() => move(1)}>Next</button>
        <button type="button" className="btn btn-primary btn-sm" disabled={!usable.length} onClick={add}>Add event</button></div>}>
      {!usable.length && <p className="notice" style={{ margin: 16 }}>No Wi-Fi plan is on yet. Turn one on under Guest gateway, Plans.</p>}
      {rows.length > 0 && <div className="mt" role="group" aria-label="The week by place">
        <div className="mt-days"><span />{days.slice(0, 7).map((d) => <span key={+d} data-today={new Date().toDateString() === d.toDateString() || undefined}>{d.toLocaleDateString([], { weekday: "short", day: "numeric" })}</span>)}</div>
        {rows.map((r) => <div key={r.id} className="mt-row"><span>{r.name}</span><div style={{ height: r.lanes * 50 + 6 }}>
          {r.bars.map(({ meeting: m, left, width, lane }) => <button key={m.id} type="button" data-clash={!!m.clashes.length || undefined} data-past={Date.parse(m.endsAt) <= now || undefined} style={{ left: left + "%", width: width + "%", top: lane * 50 + 3 }} title={`${m.title}, ${clock(m.startsAt)} to ${until(m)}`} onClick={() => { clear(); setOpen(m.id); }}><b>{m.title}</b><small>{clock(m.startsAt)} to {until(m)}</small></button>)}
        </div></div>)}
      </div>}
      <Table head={["Event", "When", "Wi-Fi code", "Devices", "Needs", "State"]} empty="Nothing planned this week.">{events.map((m) => { const p = plans.find((x) => x.id === m.planId), get = share((m.downKbps ?? p?.downKbps ?? 0) / 1000, m.wantMbps, lineMbps); return <tr key={m.id} onClick={() => { clear(); setOpen(m.id); }}>
        <td><Open onClick={() => setOpen(m.id)}>{m.title}</Open>{m.place && <small className="cx-hint">{m.place}</small>}</td><td>{when(m.startsAt)}<small className="cx-hint">until {when(m.endsAt)}</small></td><td className="mono">{m.code ?? "Removed"}</td>
        <td>{m.online} of {m.devices}</td><td className="eq-text">Up to {m.wantMbps.toLocaleString()} Mbps{get !== null && <small className="cx-hint">Too much at once. Each device would get about {get.toFixed(1)} Mbps.</small>}</td>
        <td className="eq-text"><span className={"status " + (LOOK[state(m, now)] ?? "")}>{state(m, now)}</span>{!!m.clashes.length && <small className="cx-hint">Same place and time as {m.clashes.join(", ")}</small>}</td></tr>; })}</Table>
    </Panel>

    {planned && !draft && <Details m={planned} now={now} areas={areas} plan={plans.find((p) => p.id === planned.planId)} busy={busy} said={said} version={version} onClose={() => setOpen(null)} onEdit={() => edit(planned)} onCancel={() => cancel(planned)} />}
    {draft && <Drawer title={draft.id ? "Change event" : "New event"} onClose={() => setDraft(null)}><Said said={said} />
      <form onSubmit={save}><div className="form-grid">
        <Text label="Name" wide required value={draft.title} placeholder="Annual sales conference" onChange={(v) => setDraft({ ...draft, title: v.slice(0, 80) })} />
        <Text label="Place, as guests know it" wide value={draft.place} placeholder="Grand Ballroom, level 2" onChange={(v) => setDraft({ ...draft, place: v.slice(0, 80) })} />
        <label className="field"><span>Starts</span><input className="input" type="datetime-local" required value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} /></label>
        <label className="field"><span>Ends</span><input className="input" type="datetime-local" required min={draft.from} value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} /></label>
        <Pick label="Wi-Fi opens" value={String(draft.openMinutes)} options={OPENS} onChange={(v) => setDraft({ ...draft, openMinutes: Number(v) })} />
        <Num label="Devices" min={1} max={5000} value={draft.devices || undefined} onChange={(devices) => setDraft({ ...draft, devices })} hint="People often bring two each." />
        <Pick label="Plan" wide value={draft.planId} options={usable.map((p) => [p.id, `${p.name}, ${speed(p.downKbps)} Mbps down`])} onChange={(planId) => setDraft({ ...draft, planId })} />
        <Num label="Download for each device (Mbps)" min={0.1} value={draft.down ? Number(draft.down) : undefined} onChange={(v) => setDraft({ ...draft, down: v ? String(v) : "" })} hint={plan && `Empty follows the plan: ${speed(plan.downKbps)}.`} />
        <Num label="Upload for each device (Mbps)" min={0.1} value={draft.up ? Number(draft.up) : undefined} onChange={(v) => setDraft({ ...draft, up: v ? String(v) : "" })} hint={plan && `Empty follows the plan: ${speed(plan.upKbps)}.`} />
        {fair !== null && <p className="notice span-2" role="status" style={{ margin: 0 }}>{draft.devices} devices at {each} Mbps want {all.toLocaleString()} Mbps, and your lines measured {lineMbps!.toLocaleString()}. If all pull at once, each gets about {fair.toFixed(1)} Mbps. A lower speed here keeps it fair and leaves room for other guests.</p>}
        {!draft.id && <Text label="Wi-Fi code (optional)" wide mono value={draft.code} placeholder="SALES2027" onChange={(code) => setDraft({ ...draft, code: code.toUpperCase().slice(0, 20) })} hint="6 to 20 letters and numbers. Leave empty and one is made for you. It can’t change later." />}
        {areas.length > 0 && <fieldset className="cx-plain span-2"><legend className="cx-label">Code works in</legend>{areas.map((a) => <Tick key={a.id} label={a.name} checked={draft.areaIds.includes(a.id)} onChange={(on) => setDraft({ ...draft, areaIds: on ? [...draft.areaIds, a.id] : draft.areaIds.filter((v) => v !== a.id) })} />)}<span className="cx-hint">Choose none to let it work everywhere.</span></fieldset>}
        {!!casts?.length && <fieldset className="cx-plain span-2"><legend className="cx-label">People can cast to</legend>{casts.map((r) => <Tick key={r.id} label={r.roomNumber} checked={draft.castRooms.includes(r.id)} onChange={(on) => setDraft({ ...draft, castRooms: on ? [...draft.castRooms, r.id] : draft.castRooms.filter((id) => id !== r.id) })} />)}
          <small className="cx-hint">From ten minutes before the start until the end.</small></fieldset>}
        <Tick label="List it on lobby screens" hint="Name, place and time only. Turn it off for a private event." checked={draft.onScreens} onChange={(onScreens) => setDraft({ ...draft, onScreens })} />
      </div><div className="cx-actions"><span className="cx-grow" /><button type="button" className="btn" onClick={() => setDraft(null)}>Cancel</button><button className="btn btn-primary" disabled={busy || !draft.planId || !draft.title.trim() || !draft.devices}>Save</button></div></form></Drawer>}
  </>;
}

function Details({ m, now, areas, plan, busy, said, version, onClose, onEdit, onCancel }: { m: Meeting; now: number; areas: Area[]; plan?: Plan; busy: boolean; said: { ok: boolean; text: string } | null; version: number; onClose: () => void; onEdit: () => void; onCancel: () => void }) {
  const begun = Date.parse(m.startsAt) - m.openMinutes * 60_000 <= now, report = usePoll<Report>(begun ? `/api/meetings/${m.id}/report?v=${version}` : null, 30_000), qr = useRef<HTMLDivElement>(null), [failed, setFailed] = useState(false), [network, setNetwork] = useState<{ hotelName: string; networkName: string } | null>(null);
  const poster = async () => {
    setFailed(false);
    try {
      const info = await fetch(backendUrl + "/api/portal/config").then((r) => { if (!r.ok) throw new Error(); return r.json(); });
      setNetwork(info);
      // The picture of the code is drawn first, then copied onto the page that prints.
      requestAnimationFrame(() => printPoster({ hotel: info.hotelName, network: info.networkName, title: m.title, place: m.place, time: `${when(m.startsAt)} to ${when(m.endsAt)}`, code: m.code!, qr: info.networkName ? qr.current?.innerHTML ?? "" : "" }));
    } catch { setFailed(true); }
  };
  return <Drawer title={m.title} onClose={onClose}><Said said={said} />
    {failed && <p className="notice notice-error" role="alert">The hotel’s name and network can’t be read, so there is no poster yet. Try again.</p>}
    <dl className="facts"><dt>State</dt><dd>{state(m, now)}{!!m.clashes.length && `, at the same place and time as ${m.clashes.join(", ")}`}</dd><dt>When</dt><dd>{when(m.startsAt)} to {when(m.endsAt)}</dd>{m.place && <><dt>Place</dt><dd>{m.place}</dd></>}
      <dt>Wi-Fi code</dt><dd className="mono">{m.code ?? "Removed"}</dd><dt>Code works in</dt><dd>{m.areaIds.map((id) => areas.find((a) => a.id === id)?.name ?? "A removed area").join(", ") || "Every area"}</dd><dt>Online now</dt><dd>{m.online} of {m.devices} devices</dd>
      <dt>Each device</dt><dd>{speed(m.downKbps ?? plan?.downKbps ?? 0)} Mbps down, {speed(m.upKbps ?? plan?.upKbps ?? 0)} up</dd></dl>
    {begun && (report ? <><h3 className="eq-h">How the Wi-Fi was used</h3><dl className="facts"><dt>Devices</dt><dd>{report.devices}</dd><dt>Most at once</dt><dd>{report.peak}</dd>{!!m.castRooms?.length && <><dt>Paired to cast</dt><dd>{report.cast ?? 0}</dd></>}<dt>Data</dt><dd>{bytes(report.bytes)}</dd></dl>
      <LineChart title="Devices online" times={report.online.map((v) => v[0])} unit="" series={[{ name: "Devices online", values: report.online.map((v) => v[1]) }]} /></> : <p className="cx-hint">{report === null ? "Its use can’t be read right now." : "Reading its use…"}</p>)}
    <div ref={qr} hidden>{network?.networkName && <QRCodeSVG value={joinCode(network.networkName)} size={320} />}</div>
    <div className="cx-actions"><button type="button" className="btn btn-danger" disabled={busy} onClick={onCancel}>Cancel event</button><span className="cx-grow" />{m.code && !m.closed && <button type="button" className="btn" onClick={() => void poster()}>Print poster</button>}<button type="button" className="btn btn-primary" onClick={onEdit}>Change</button></div>
  </Drawer>;
}
