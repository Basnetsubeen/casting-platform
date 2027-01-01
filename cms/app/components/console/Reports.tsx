"use client";

import { revisionQuery } from "../../lib/revision";
import Link from "next/link";
import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import Drawer from "../Drawer";
import { Open, Panel, Pick, Table, Text, Tick } from "../gateway/kit";
import Said from "../Said";
import { when } from "../wifi/shared";
import { Bars } from "../charts";
import { usePoll } from "./bits";
import { clock } from "../../lib/local-time";

/** Mirrors backend/src/reports.ts. */
type Plan = { id: string; revision?: string; name: string; every: "day" | "week" | "month"; weekday: number; hour: number; sections: string[]; recipients: string[]; on: boolean; sentAt: string | null; error: string | null };
type Draft = Omit<Plan, "id" | "sentAt" | "error" | "recipients"> & { id?: string; recipients: string };
type Preview = { period: string; sections: { title: string; note?: string; rows: { label: string; value: string; before?: string; bad?: true }[]; chart?: { title: string; unit: string; bars: { label: string; value: number | null; bad?: true }[] } }[] };
const PARTS: [string, string, string][] = [["availability", "Availability", "Each service, switch and access point against its target."], ["incidents", "Incidents", "What failed, and for how long."], ["usage", "Guests and casting", "Signed-in devices, casting, TVs and channels, next to the time before."],
  ["internet", "Internet", "Data used and the last speed tests."], ["security", "Security", "The rating, and threats found and blocked."], ["events", "Meetings and events", "Each event and how many devices used its Wi-Fi."]];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"], at = (hour: number) => clock(hour * 60);
const says = (p: Pick<Plan, "every" | "weekday" | "hour">) => (p.every === "day" ? "Every day" : p.every === "week" ? "Every " + DAYS[p.weekday] : "On the 1st of each month") + " at " + at(p.hour);

/** System → Scheduled reports: who gets which report, and when. */
export default function Reports() {
  const { act, busy, version, said, clear } = useAct();
  const plans = usePoll<Plan[]>("/api/reports?v=" + version, 60_000), mail = usePoll<{ host: string; hotelName: string; from: string }>("/api/admin/alerts/email", 300_000);
  const [draft, setDraft] = useState<Draft | null>(null), [seen, setSeen] = useState<Plan | null>(null);
  if (!plans) return <section className="panel"><div className="empty" role={plans === null ? "alert" : undefined}>{plans === null ? "Reports can’t be read right now." : "Loading…"}</div></section>;
  const edit = (p?: Plan) => { clear(); setDraft(p ? { ...p, recipients: p.recipients.join("\n") } : { name: "", every: "week", weekday: 1, hour: 7, sections: PARTS.map(([id]) => id), recipients: "", on: true }); };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const { id, name, every, weekday, hour, sections, on } = draft!;
    if (await act(id ? "PUT" : "POST", "/api/reports" + (id ? "/" + id + revisionQuery(draft!) : ""), { name, every, weekday, hour, sections, on, recipients: draft!.recipients.split(/[\s,;]+/).filter(Boolean) }, on ? "Saved. The first one goes out at the next time you chose." : "Saved, and switched off.")) setDraft(null);
  };
  return <>
    {!draft && <Said said={said} />}
    {mail && !(mail.host && mail.hotelName && mail.from) && <p className="notice">Reports can’t go out yet. Set the hotel name, mail server and From address under <Link href="/system/alerts">Alert email</Link>. You can still set reports up and look at them here.</p>}
    <Panel title="Reports" note="Counts only. No guest, room or device address leaves the hotel." action={<button type="button" className="btn btn-primary btn-sm" onClick={() => edit()}>Add report</button>}>
      <Table head={["Report", "When", "To", "Last sent", ""]} empty="No reports yet. A weekly one for the hotel manager is a good first.">{plans.map((p) => <tr key={p.id} style={{ cursor: "default" }}>
        <td className="eq-text"><Open onClick={() => edit(p)}>{p.name}</Open><small className="cx-hint">{p.sections.map((s) => PARTS.find(([id]) => id === s)?.[1] ?? s).join(", ")}</small></td><td>{p.on ? says(p) : "Off"}</td><td className="eq-text">{p.recipients.join(", ")}</td>
        <td className="eq-text">{p.error && <span className="status status-offline">Problem</span>}{p.sentAt ? when(p.sentAt) : "Not yet"}{p.error && <small className="cx-hint">{p.error}</small>}</td>
        <td><div className="cx-buttons"><button type="button" className="btn btn-sm" onClick={() => setSeen(p)}>Look</button><button type="button" className="btn btn-sm" disabled={busy} onClick={() => act("POST", `/api/reports/${p.id}/send` + revisionQuery(p), {}, `Sent to ${p.recipients.join(", ")}.`)}>Send now</button></div></td></tr>)}</Table>
    </Panel>
    {seen && <Look plan={seen} onClose={() => setSeen(null)} />}
    {draft && <Drawer title={draft.id ? "Change report" : "New report"} onClose={() => setDraft(null)}><Said said={said} />
      <form onSubmit={save}><div className="form-grid">
        <Text label="Name" wide required value={draft.name} placeholder="Weekly report for the manager" onChange={(v) => setDraft({ ...draft, name: v.slice(0, 80) })} />
        <Pick label="Every" value={draft.every} options={[["day", "Day"], ["week", "Week"], ["month", "Month"]]} onChange={(v) => setDraft({ ...draft, every: v as "day" })} />
        <Pick label="At" value={String(draft.hour)} options={Array.from({ length: 24 }, (_, h) => [String(h), at(h)])} onChange={(v) => setDraft({ ...draft, hour: Number(v) })} />
        {draft.every === "week" && <Pick label="On" wide value={String(draft.weekday)} options={DAYS.map((d, i) => [String(i), d])} onChange={(v) => setDraft({ ...draft, weekday: Number(v) })} hint="It covers the seven days before." />}
        <label className="field span-2"><span>Send to</span><textarea className="input" rows={3} required value={draft.recipients} onChange={(e) => setDraft({ ...draft, recipients: e.target.value })} /><small className="cx-hint">One email address on each line, up to 20.</small></label>
        <fieldset className="cx-plain span-2"><legend className="cx-label">What it holds</legend>{PARTS.map(([id, label, hint]) => <Tick key={id} label={label} hint={hint} checked={draft.sections.includes(id)} onChange={(on) => setDraft({ ...draft, sections: on ? [...draft.sections, id] : draft.sections.filter((s) => s !== id) })} />)}</fieldset>
        <Tick label="Send it on this schedule" checked={draft.on} onChange={(on) => setDraft({ ...draft, on })} />
      </div><div className="cx-actions">{draft.id && <button type="button" className="btn btn-danger" disabled={busy} onClick={async () => { if (confirm(`Delete “${draft.name}”?`) && await act("DELETE", "/api/reports/" + draft.id + revisionQuery(draft), undefined, "Deleted.")) setDraft(null); }}>Delete</button>}<span className="cx-grow" /><button className="btn btn-primary" disabled={busy || !draft.sections.length}>Save</button></div></form></Drawer>}
  </>;
}

function Look({ plan, onClose }: { plan: Plan; onClose: () => void }) {
  const r = usePoll<Preview>(`/api/reports/${plan.id}/preview`, 600_000);
  return <Drawer title={plan.name} onClose={onClose}>{!r ? <p className="cx-hint" role={r === null ? "alert" : undefined}>{r === null ? "This report can’t be made right now." : "Making it…"}</p> : <>
    <p className="cx-hint">{r.period}. This is what the next email would say if it went out now.</p>
    {r.sections.map((s) => <section key={s.title}><h3 className="eq-h">{s.title}</h3>{s.note && <p style={{ margin: "0 0 8px" }}>{s.note}</p>}{s.rows.length > 0 && <table className="rp-table"><tbody>{s.rows.map((x, i) => <tr key={i}><th scope="row">{x.label}</th><td>{x.bad && <strong>Needs attention. </strong>}{x.value}{x.before && <small className="cx-hint">before {x.before}</small>}</td></tr>)}</tbody></table>}{s.chart && <Bars title={s.chart.title} unit={s.chart.unit} rows={s.chart.bars} />}</section>)}</>}</Drawer>;
}
