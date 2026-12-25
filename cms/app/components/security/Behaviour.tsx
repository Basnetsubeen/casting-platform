"use client";

import { useState } from "react";
import { usePoll } from "../console/bits";
import { Panel, Table } from "../gateway/kit";
import { bytes } from "../../lib/gateway";
import s from "../security.module.css";
import { Frame, time, useSecurity } from "./useSecurity";

type Habit = { mac: string; ip: string; network: string; last: number; learned: number; of: number; busiest: number; services: string[]; countries: string[] };
const few = (list: string[], none: string) => (!list.length ? none : list.slice(0, 5).join(", ") + (list.length > 5 ? ` and ${list.length - 5} more` : ""));
const country = (id: string) => { try { return new Intl.DisplayNames(["en"], { type: "region" }).of(id) ?? id; } catch { return id; } };

/** Security → Device behaviour. What hotel-owned devices usually do, and what didn't fit. */
export default function Behaviour() {
  const use = useSecurity(), [version, setVersion] = useState(0), list = usePoll<Habit[]>("/api/security/habits?v=" + version, 30_000), [find, setFind] = useState("");
  return <Frame use={use}>{({ status, data, busy, now, act, call, nameOf }) => {
    if (!status.policy.habits) return <Panel title="Device behaviour"><div className="empty"><p>Learns for a week what each staff and private device usually does, then reports what doesn’t fit: a large upload, a new service or country, or a device that calls many others.</p>
      <p className="muted">Guests’ devices, TVs and phones that change their address are never included. {status.policy.traffic ? "" : "This also turns on traffic measuring."}</p>
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void now(() => ({ traffic: true, habits: true }))}>Start learning</button></div></Panel>;
    const odd = data.events.threats.filter((t) => t.category === "Unusual"), q = find.trim().toLowerCase();
    const shown = (list ?? []).filter((h) => !q || [h.ip, h.mac, nameOf(h.network), ...h.services, ...h.countries.map(country)].some((v) => v.toLowerCase().includes(q)));
    const learning = (list ?? []).filter((h) => h.learned < h.of).length;
    return <>
      <Panel title="Unusual in the last 7 days" note="Each is reported once and then counts as normal. The same events join the device’s incident.">
        <Table head={["Device", "What it did", "When"]} empty={list && learning === list.length ? "Still learning. Nothing is reported in a device’s first week." : "Nothing unusual."}>
          {odd.map((t) => <tr key={t.id} style={{ cursor: "default" }}><td>{t.device.ip}<span className={s.hint}>{nameOf(t.network)}</span></td><td style={{ whiteSpace: "normal" }}>{t.title}<span className={s.hint}>{t.severity === "Major" ? "Look at this today" : "For information"}</span></td><td>{time(t.last)}</td></tr>)}
        </Table>
      </Panel>
      <Panel title="What each device usually does" note={!list ? undefined : `${list.length - learning} known, ${learning} still learning.`}
        action={<button type="button" className="btn btn-sm" disabled={busy} onClick={() => confirm("Stop learning? What was learned is kept, but nothing is reported.") && void now(() => ({ habits: false }))}>Stop learning</button>}>
        {!!list?.length && <div className={s.filters}><label className="field"><span>Search</span><input className="input" type="search" value={find} placeholder="Address, network or service" onChange={(e) => setFind(e.target.value)} /></label></div>}
        <Table head={["Device", "Status", "Services", "Countries", "Busiest hour", ""]} empty={list === undefined ? "Loading…" : list === null ? "The security service isn’t answering." : q ? "No device matches." : "No device has used the internet yet."}>
          {shown.slice(0, 200).map((h) => <tr key={h.mac} style={{ cursor: "default" }}><td>{h.ip}<span className={s.hint}>{nameOf(h.network)}, {h.mac}</span></td>
            <td><span className={"status " + (h.learned >= h.of ? "status-online" : "")}>{h.learned >= h.of ? "Known" : "Learning"}</span>{h.learned < h.of && <span className={s.hint}>{h.learned} of {h.of} days</span>}</td>
            <td style={{ whiteSpace: "normal" }}>{few(h.services.map((v) => v.toUpperCase()), "None yet")}</td><td style={{ whiteSpace: "normal" }}>{few(h.countries.map(country), "Not known")}</td><td className="cx-num">{bytes(h.busiest)}</td>
            <td><button type="button" className="btn btn-sm" disabled={busy} aria-label={"Learn " + h.ip + " again"} onClick={() => confirm("Forget what this device usually does and learn it again? Do this after it was replaced or given another job.") && void act(() => call("/api/security/habits/" + encodeURIComponent(h.mac), "DELETE")).then(() => setVersion((v) => v + 1))}>Learn again</button></td></tr>)}
        </Table>
        {shown.length > 200 && <p className="cx-hint cx-pad">Showing the 200 most recent of {shown.length.toLocaleString()}. Search to find others.</p>}
      </Panel>
    </>;
  }}</Frame>;
}
