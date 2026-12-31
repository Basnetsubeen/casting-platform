"use client";

import { useMemo, useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { Open, Panel, Table } from "../gateway/kit";
import LimitDrawer from "./LimitDrawer";
import { bytes, mbps, toKbps, when, type SessionRow } from "./shared";

const PAGE = 100;
const used = (s: SessionRow) => s.limit?.usedBytes ?? s.bytesDown + s.bytesUp;
const nameOf = (s: SessionRow) => s.label || (s.room ? "Room " + s.room : s.mac);
const speedNow = (s: SessionRow) => (s.now ? s.now.downKbps + s.now.upKbps : -1);
const WHY = { data: "Data used up", busy: "Busy hours", line: "Internet line full" } as const;
const FILTERS = {
  all: ["Everyone", () => true],
  slowed: ["Slowed", (s) => !!s.limit?.reason],
  limited: ["Has own limits", (s) => !!s.rule],
  near: ["90% of data used", s => !!s.limit?.dataMb && used(s) >= .9 * s.limit.dataMb * 1e6],
  blind: ["No speed reading", s => !s.now],
  heavy: ["Over 1 GB", (s) => used(s) >= 1e9],
} satisfies Record<string, [string, (s: SessionRow) => boolean]>;
const SORTS = { now: ["Fastest now", (a, b) => speedNow(b) - speedNow(a)], used: ["Most data", (a, b) => used(b) - used(a)], recent: ["Newest first", (a, b) => b.startedAt.localeCompare(a.startedAt)] } satisfies Record<string, [string, (a: SessionRow, b: SessionRow) => number]>;

/** Data used against the allowance. The words say it too, so the bar is never the only sign. */
export function Meter({ row }: { row: SessionRow }) {
  const total = row.limit?.dataMb;
  if (!total) return <span className="cx-num">{bytes(used(row))}</span>;
  return <span className="cx-meter" data-full={row.limit!.reason === "data"}>
    <span className="cx-num">{bytes(used(row))} of {bytes(total * 1e6)}</span><i aria-hidden><b style={{ width: Math.min(100, (100 * used(row)) / (total * 1e6)) + "%" }} /></i></span>;
}

/** Guest gateway → Online now: every signed-in device, what it uses and what limits it. */
export default function OnlinePanel() {
  const { token } = useCmsAuth();
  const [seen, reload] = useState(0);
  const rows = usePoll<SessionRow[]>("/api/wifi/sessions?active=1" + (seen ? "&r=" + seen : ""), 5000);
  const [q, setQ] = useState(""), [filter, setFilter] = useState<keyof typeof FILTERS>("all"), [sort, setSort] = useState<keyof typeof SORTS>("now"), [page, setPage] = useState(0);
  const [picked, pick] = useState<Set<string>>(new Set()), [open, setOpen] = useState<string | null>(null), [limiting, setLimiting] = useState<string[] | null>(null), [error, setError] = useState("");
  const [area, setArea] = useState("");
  const areas = [...new Set((rows ?? []).map(s => s.area).filter((a): a is string => !!a))].sort();
  const found = useMemo(() => {
    const words = q.trim().toLowerCase();
    return (rows ?? []).filter((s) => (!area || area === s.area) && FILTERS[filter][1](s) && (!words || [s.label, s.room && "room " + s.room, s.mac, s.ip, s.code, s.planName, s.area].some((v) => v?.toLowerCase().includes(words)))).sort(SORTS[sort][1]);
  }, [rows, q, filter, sort, area]);
  const last = Math.max(0, Math.ceil(found.length / PAGE) - 1), at = Math.min(page, last), shown = found.slice(at * PAGE, (at + 1) * PAGE);
  // Someone who left can't be chosen any more.
  const chosen = (rows ?? []).filter((s) => picked.has(s.id)), total = (rows ?? []).reduce((n, s) => ({ down: n.down + (s.now?.downKbps ?? 0), up: n.up + (s.now?.upKbps ?? 0) }), { down: 0, up: 0 });
  const detail = rows?.find((s) => s.id === open);
  const toggle = (ids: string[], on: boolean) => pick((old) => { const next = new Set(old); for (const m of ids) if (on) next.add(m); else next.delete(m); return next; });
  const signOut = async (list: SessionRow[]) => {
    if (!confirm(`Sign out ${list.length === 1 ? nameOf(list[0]) : list.length + " devices"}? They go back to the sign-in page and can sign in again.`)) return;
    setError("");
    const failed = (await Promise.allSettled(list.map((s) => api(token!, `/api/wifi/sessions/${s.id}/disconnect`, { method: "POST" })))).filter((r) => r.status === "rejected").length;
    if (failed) setError(`${failed} of ${list.length} couldn’t be signed out. Try again.`);
    pick(new Set());
    setOpen(null);
    reload((n) => n + 1);
  };
  return <>
    <Panel title={rows ? `${rows.length} ${rows.length === 1 ? "device" : "devices"} online` : "Devices online"} note={rows?.some((s) => s.now) ? `Using ${mbps(total.down)} down and ${mbps(total.up)} up right now.` : "Speeds appear after a few seconds."}>
      <div className="cx-tools wf-wifi">
        <select aria-label="Wi-Fi area" className="input" value={area} onChange={e => { setArea(e.target.value); setPage(0); }}>
          <option value="">All areas</option>
          {area && !areas.includes(area) && <option>{area}</option>}
          {areas.map(a => <option key={a}>{a}</option>)}
        </select>
        <input className="input" type="search" aria-label="Find a device" placeholder="Room, name, code or address" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} />
        <div className="segmented" role="group" aria-label="Show">{(Object.keys(FILTERS) as (keyof typeof FILTERS)[]).map((k) => <button key={k} type="button" className="btn btn-sm" aria-pressed={filter === k} onClick={() => { setFilter(k); setPage(0); }}>{FILTERS[k][0]} <span className="muted">{(rows ?? []).filter(s => (!area || area === s.area) && FILTERS[k][1](s)).length}</span></button>)}</div>
        <label className="cx-sort">Sort<select className="input" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>{Object.entries(SORTS).map(([k, [name]]) => <option key={k} value={k}>{name}</option>)}</select></label>
      </div>
      {(area || q || filter !== "all") && <div className="wf-reading"><span role="status">{found.length} matching devices</span>
        <button type="button" className="btn btn-sm" onClick={() => { setFilter("all"); setArea(""); setQ(""); setPage(0); }}>Clear filters</button></div>}
      {rows === null && <p className="notice notice-error cx-pad" role="alert">The list can’t be read right now.</p>}
      {error && <p className="notice notice-error cx-pad" role="alert">{error}</p>}
      {chosen.length > 0 && <div className="cx-picked" role="status"><strong>{chosen.length} chosen</strong>
        {chosen.some(s => !shown.includes(s)) && <span>Includes devices outside this view</span>}
        <button type="button" className="btn btn-sm btn-primary" onClick={() => setLimiting(chosen.map((s) => s.mac))}>Set limits</button>
        <button type="button" className="btn btn-sm" onClick={() => void signOut(chosen)}>Sign out</button>
        <button type="button" className="btn btn-sm" onClick={() => pick(new Set())}>Clear</button></div>}
      <Table head={["Choose", "Device", "Signed in with", "Right now", "Speed limit", "Data", "Until"]} empty={rows === undefined ? "Loading…" : rows?.length ? "Nothing matches. Change the search or filter." : "No devices online."}>
        {shown.map((s) => <tr key={s.id} onClick={() => setOpen(s.id)}>
          <td onClick={(e) => e.stopPropagation()}><label className="cx-hit"><input type="checkbox" aria-label={"Choose " + nameOf(s)} checked={picked.has(s.id)} onChange={(e) => toggle([s.id], e.target.checked)} /></label></td>
          <td><Open onClick={() => setOpen(s.id)}>{nameOf(s)}</Open><small className="cx-hint mono">{nameOf(s) === s.mac ? s.ip : s.mac}</small></td>
          <td>{s.planName}<small className="cx-hint">{[s.code ? "Code " + s.code : "Accepted the terms", s.area].filter(Boolean).join(", ")}</small></td>
          <td className="cx-num">{s.now ? <>{mbps(s.now.downKbps)}<small className="cx-hint">{mbps(s.now.upKbps)} up</small></> : "—"}</td>
          <td className="cx-num">{mbps(s.limit?.downKbps ?? s.downKbps)}{s.limit?.reason ? <small className="cx-warn">{WHY[s.limit.reason]}</small> : <small className="cx-hint">{mbps(s.limit?.upKbps ?? s.upKbps)} up</small>}</td>
          <td><Meter row={s} /></td><td>{when(s.expiresAt)}</td></tr>)}
      </Table>
      {shown.length > 1 && <div className="cx-actions cx-pad"><button type="button" className="btn btn-sm" onClick={() => toggle(shown.map((s) => s.id), !shown.every((s) => picked.has(s.id)))}>{shown.every((s) => picked.has(s.id)) ? "Unchoose this page" : "Choose this page"}</button>
        <span className="cx-grow" />{last > 0 && <><span className="muted">{at * PAGE + 1} to {at * PAGE + shown.length} of {found.length}</span><button type="button" className="btn btn-sm" disabled={!at} onClick={() => setPage(at - 1)}>Previous</button><button type="button" className="btn btn-sm" disabled={at === last} onClick={() => setPage(at + 1)}>Next</button></>}</div>}
    </Panel>
    {limiting && <LimitDrawer macs={limiting} rule={limiting.length === 1 ? rows?.find((s) => s.mac === limiting[0])?.rule : null} name={limiting.length === 1 ? nameOf(rows!.find((s) => s.mac === limiting[0]) ?? ({ mac: limiting[0] } as SessionRow)) : limiting.length + " devices"} onClose={() => setLimiting(null)} onSaved={() => { pick(new Set()); reload((n) => n + 1); }} />}
    {detail && !limiting && <DeviceDrawer key={detail.id} s={detail} onClose={() => setOpen(null)} onLimit={() => setLimiting([detail.mac])} onSignOut={() => void signOut([detail])} onChanged={() => reload((n) => n + 1)} />}
  </>;
}

function DeviceDrawer({ s, onClose, onLimit, onSignOut, onChanged }: { s: SessionRow; onClose: () => void; onLimit: () => void; onSignOut: () => void; onChanged: () => void }) {
  const { token } = useCmsAuth();
  const [down, setDown] = useState(String(s.downKbps / 1000)), [up, setUp] = useState(String(s.upKbps / 1000)), [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null), [busy, setBusy] = useState(false);
  const facts: [string, React.ReactNode][] = [
    ["Room", s.room ?? "—"], ["Area", s.area ?? "—"], ["Hardware address", <span key="m" className="mono">{s.mac}</span>], ["Address", <span key="i" className="mono">{s.ip}</span>],
    ["Plan", s.planName], ["Signed in with", s.code ? "Code " + s.code : "Accepted the terms"], ["Signed in", when(s.startedAt)], ["Until", when(s.expiresAt)],
    ["Right now", s.now ? `${mbps(s.now.downKbps)} down, ${mbps(s.now.upKbps)} up` : "—"], ["Speed limit", s.limit ? `${mbps(s.limit.downKbps)} down, ${mbps(s.limit.upKbps)} up${s.limit.reason ? ` (${WHY[s.limit.reason].toLowerCase()})` : ""}` : "—"],
    [s.limit?.dataMb ? (s.dataPer === "DAY" ? "Data today" : "Data this stay") : "Data this sign-in", <Meter key="d" row={s} />],
  ];
  return <Drawer title={nameOf(s)} onClose={onClose}>
    {message && <p className={`notice ${message.ok ? "notice-ok" : "notice-error"}`} role="status">{message.text}</p>}
    <dl className="facts">{facts.map(([k, v]) => <div key={k} style={{ display: "contents" }}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    <div className="cx-actions"><button type="button" className="btn btn-primary" onClick={onLimit}>{s.rule ? "Change limits" : "Set limits or block"}</button><button type="button" className="btn btn-danger" onClick={onSignOut}>Sign out</button></div>
    <h3 className="cx-subhead" style={{ marginTop: 26 }}>Speed for this sign-in only</h3>
    <form className="form-grid" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true);
      try { await api(token!, `/api/wifi/sessions/${s.id}`, { method: "PATCH", body: { downKbps: toKbps(down), upKbps: toKbps(up) } }); setMessage({ ok: true, text: s.rule?.downKbps || s.rule?.upKbps ? "Saved. This device’s own limits still come first." : "Speed changed." }); onChanged(); }
      catch (err) { setMessage({ ok: false, text: (err as Error).message }); }
      setBusy(false);
    }}>
      <label className="field"><span>Down (Mbps)</span><input className="input" type="number" required min={0.1} step={0.1} value={down} onChange={(e) => setDown(e.target.value)} /></label>
      <label className="field"><span>Up (Mbps)</span><input className="input" type="number" required min={0.1} step={0.1} value={up} onChange={(e) => setUp(e.target.value)} /></label>
      <div className="span-2"><button className="btn" disabled={busy}>Change speed</button></div>
    </form>
  </Drawer>;
}
