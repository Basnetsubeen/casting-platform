"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { dm, type ActionResult } from "../../hooks/useDeviceManager";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import RoomWall, { type WallState } from "../console/RoomWall";
import Drawer from "../Drawer";
import { Panel } from "../gateway/kit";

export type LiveDevice = { id: string; name: string; room: string | null; status: string; live: boolean; app: { name: string; since: number } | null; volume: { level: number; muted: boolean; fixed: boolean } | null; wifi: number | null; group: string | null; loudest: number };
export type Live = { at: number; devices: LiveDevice[] };
const SHOW = { all: "All", casting: "Casting", ready: "Ready", trouble: "Can’t be reached" } as const;
type Show = keyof typeof SHOW;

export const kindOf = (d: LiveDevice): Exclude<Show, "all"> => (d.app ? "casting" : d.live ? "ready" : "trouble");
export const wallState = (d: LiveDevice): { state: WallState; text: string } => d.app ? { state: "on", text: d.app.name } : d.live ? { state: "ok", text: "Ready" } : d.status === "offline" ? { state: "bad", text: "Offline" } : { state: "none", text: "Connecting" };
export const lasted = (from: number, now: number) => { const m = Math.max(0, Math.round((now - from) / 60_000)); return m < 1 ? "less than a minute" : m < 60 ? m + " min" : Math.floor(m / 60) + " h " + (m % 60) + " min"; };

/** Casting → Live: what every Chromecast shows right now. */
export default function LiveWall() {
  const { token, can } = useCmsAuth();
  const [turn, again] = useState(0), data = usePoll<Live>("/api/dm/casting/live?n=" + turn, 5000);
  const [show, setShow] = useState<Show>("all"), [app, setApp] = useState(""), [find, setFind] = useState(""), [open, setOpen] = useState<string | null>(null);
  if (!data) return <section className="panel"><div className="empty" role={data === null ? "alert" : undefined}>{data === null ? "The Chromecasts can’t be read right now." : "Loading…"}</div></section>;
  const all = data.devices, count = (k: Show) => (k === "all" ? all.length : all.filter((d) => kindOf(d) === k).length), one = all.find((d) => d.id === open);
  const apps = [...new Set(all.flatMap((d) => (d.app ? [d.app.name] : [])))].sort(), q = find.trim().toLowerCase();
  const shown = all.filter((d) => (show === "all" || kindOf(d) === show) && (!app || d.app?.name === app) && (!q || (d.room ?? d.name).toLowerCase().includes(q)));
  return <>
    <Panel title="Rooms now" note="Changes within a second of the TV. Only the app is known, never what a guest watches.">
      <div className="cx-tools"><div className="segmented" role="group" aria-label="Show">{(Object.keys(SHOW) as Show[]).map((k) => <button key={k} type="button" className="btn btn-sm" aria-pressed={show === k} onClick={() => { setShow(k); setApp(""); }}>{SHOW[k]} ({count(k)})</button>)}</div>
        <select className="input" style={{ width: "auto" }} aria-label="App" value={app} onChange={(e) => { setApp(e.target.value); setShow("all"); }}><option value="">Every app</option>{app && !apps.includes(app) && <option>{app}</option>}{apps.map((a) => <option key={a}>{a}</option>)}</select>
        <input className="input" type="search" aria-label="Find a room" placeholder="Find a room" value={find} onChange={(e) => setFind(e.target.value)} /></div>
      <RoomWall rooms={shown.map((d) => ({ id: d.id, room: d.room ?? d.name, ...wallState(d) }))} open={setOpen} empty={all.length ? "No room matches." : "No Chromecasts yet. Add them under Find Chromecasts."} />
    </Panel>
    {one && <One key={one.id} d={one} at={data.at} token={token!} may={can("devices.control")} onClose={() => setOpen(null)} changed={() => again((n) => n + 1)} />}
  </>;
}

function One({ d, at, token, may, onClose, changed }: { d: LiveDevice; at: number; token: string; may: boolean; onClose: () => void; changed: () => void }) {
  const [level, setLevel] = useState(d.volume?.level ?? 0), [busy, setBusy] = useState(false), [said, say] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { if (!busy) setLevel(d.volume?.level ?? 0); }, [d.volume?.level, busy]);
  const run = async (action: string, args?: Record<string, string>) => {
    setBusy(true); say(null);
    try { const r = await dm<ActionResult>(token, `/devices/${encodeURIComponent(d.id)}/actions/${action}`, { method: "POST", body: args ? { args } : {} }); say({ ok: r.ok, text: r.message }); changed(); } catch (e) { say({ ok: false, text: (e as Error).message }); }
    setBusy(false);
  };
  const set = () => { if (level !== d.volume?.level) void run("cast:set-volume", { level: String(level) }); };
  return <Drawer title={d.room ? "Room " + d.room : d.name} onClose={onClose}>
    <dl className="facts-list">
      <dt>Device</dt><dd>{d.name}</dd>
      <dt>Now</dt><dd>{d.app ? <><strong>{d.app.name}</strong>, open for {lasted(d.app.since, at)}</> : d.live ? "Nothing is cast" : "Can’t be reached"}</dd>
      {d.volume && <><dt>Volume</dt><dd>{d.volume.fixed ? "Set on the TV itself" : d.volume.muted ? "Muted" : d.volume.level + "%"}</dd></>}
      <dt>Rules</dt><dd>{d.group ?? "Every room"}{d.loudest < 100 && `, at most ${d.loudest}% volume now`}</dd>
      {d.wifi !== null && <><dt>Wi-Fi</dt><dd>{d.wifi} dBm{d.wifi < -75 && ", too weak for steady video"}</dd></>}
    </dl>
    {may && d.live && d.volume && !d.volume.fixed && <label className="field"><span>Volume</span><span className="wall-volume"><input type="range" min={0} max={100} step={5} value={level} disabled={busy} onChange={(e) => setLevel(Number(e.target.value))} onPointerUp={set} onKeyUp={set} /><b className="cx-num">{level}%</b></span></label>}
    {may && d.live && <div className="cx-buttons" style={{ marginTop: 14 }}>
      {d.app && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => run("cast:stop-casting")}>Stop casting</button>}
      {d.volume && !d.volume.fixed && <button type="button" className="btn" disabled={busy} onClick={() => run(d.volume!.muted ? "cast:unmute" : "cast:mute")}>{d.volume.muted ? "Unmute" : "Mute"}</button>}</div>}
    {said && <p className={"notice" + (said.ok ? "" : " notice-error")} role="status" style={{ marginTop: 16 }}>{said.text}</p>}
    <div className="cx-buttons" style={{ marginTop: 20 }}><Link className="btn btn-sm" href={"/casting/chromecasts?device=" + encodeURIComponent(d.id)}>Device details</Link>{d.room && <Link className="btn btn-sm" href={"/casting/troubleshoot?room=" + encodeURIComponent(d.room)}>Troubleshoot this room</Link>}</div>
  </Drawer>;
}
