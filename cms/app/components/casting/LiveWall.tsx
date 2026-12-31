"use client";

import { Hourglass, Cast, MonitorCheck, MonitorX, WifiLow, MapPinOff, RefreshCw } from "lucide-react";
import { useFocusBar } from "../console/FocusBar";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { dm, type ActionResult } from "../../hooks/useDeviceManager";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import RoomWall, { type WallState } from "../console/RoomWall";
import Drawer from "../Drawer";
import { Panel } from "../gateway/kit";

export type LiveDevice = { id: string; name: string; room: string | null; status: string; checkoutPending?: boolean; checkoutOverdue?: boolean; live: boolean; app: { name: string; since: number } | null; volume: { level: number; muted: boolean; fixed: boolean } | null; wifi: number | null; group: string | null; loudest: number };
export type Live = { at: number; devices: LiveDevice[] };
export const kindOf = (d: LiveDevice): "casting" | "ready" | "trouble" => (!d.live || d.checkoutPending || d.checkoutOverdue ? "trouble" : d.app ? "casting" : "ready");
export const wallState = (d: LiveDevice): { state: WallState; text: string } =>
  d.checkoutOverdue ? {state:"bad", text:"Cleanup overdue"} :
  d.checkoutPending ? {state:"warn", text:"Cleaning up"} :
  d.live && d.app ? { state: "on", text: d.app.name } : d.live ? { state: "ok", text: "Ready" } : d.status === "offline" ? { state: "bad", text: "Offline" } : { state: "none", text: "Connecting" };
export const WALL = { on: "Casting", ok: "Ready", warn: "Cleaning up", bad: "Offline", none: "Connecting" };
export const lasted = (from: number, now: number) => { const m = Math.max(0, Math.round((now - from) / 60_000)); return m < 1 ? "less than a minute" : m < 60 ? m + " min" : Math.floor(m / 60) + " h " + (m % 60) + " min"; };

export const onWall = (d: LiveDevice) => ({ id: d.id, room: d.room ?? d.name, detail: d.room ? d.name : undefined, ...wallState(d) });

/** Casting → Live: what every Chromecast shows right now. */
export default function LiveWall() {
  const { token, can } = useCmsAuth();
  const [turn, again] = useState(0), data = usePoll<Live>("/api/dm/casting/live?n=" + turn, 5000);
  const [open, setOpen] = useState<string | null>(useSearchParams().get("device"));
  const all = data?.devices ?? [];
  const { bar, visible } = useFocusBar("receivers", all, "Room, receiver, group or app", d =>
    [d.room, d.name, d.group, d.live && d.app?.name || ""].join(" "), [
      ["Casting", Cast, d => kindOf(d) === "casting"],
      ["Ready", MonitorCheck, d => kindOf(d) === "ready", "good"],
      ["Unreachable", MonitorX, d => !d.live, "risk"],
      ["Checkout", Hourglass, d => !!(d.checkoutPending || d.checkoutOverdue), "risk"],
      ["Weak Wi-Fi", WifiLow, d => d.live && d.wifi !== null && d.wifi < -75, "risk"],
      ["No room", MapPinOff, d => !d.room, "quiet"],
    ], ["apps", d => d.live ? d.app?.name : undefined]);
  if (!data) return <section className="panel"><div className="empty" role={data === null ? "alert" : undefined}>{data === null ? "The Chromecasts can’t be read right now." : "Loading…"}</div></section>;
  const one = all.find(d => d.id === open);
  return <>
    <Panel title="Rooms now" note="Updates every five seconds. Only the app is known, never what a guest watches."
      action={<button type="button" className="btn btn-sm" onClick={() => again(n => n + 1)}><RefreshCw size={15}/>Refresh</button>}>
      {bar}
      <div className="wf-reading"><span>Last sample {new Date(data.at).toLocaleTimeString()}</span><span>Weak signal below −75 dBm</span></div>
      <RoomWall names={WALL} all={all.map(onWall)} rooms={visible.map(({ row }) => onWall(row))} open={setOpen} empty={all.length ? "No receiver matches." : "No Chromecasts yet. Add them under Find Chromecasts."} />
    </Panel>
    {one && <One key={one.id} d={one} at={data.at} token={token!} may={can("devices.control") && !one.checkoutPending && !one.checkoutOverdue} onClose={() => setOpen(null)} changed={() => again((n) => n + 1)} />}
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
    {(d.checkoutPending || d.checkoutOverdue) && <p role="status" className="notice notice-error">
      {d.checkoutOverdue ? "Checkout cleanup is overdue. Check this receiver before releasing the room." : "Waiting for checkout cleanup. Remote controls are paused."}
    </p>}
    <dl className="facts-list">
      <dt>Device</dt><dd>{d.name}</dd>
      <dt>Now</dt><dd>{d.live && d.app ? <><strong>{d.app.name}</strong>, open for {lasted(d.app.since, at)}</> : d.live ? "Nothing is cast" : "Can’t be reached"}</dd>
      {d.live && d.volume && <><dt>Volume</dt><dd>{d.volume.fixed ? "Set on the TV itself" : d.volume.muted ? "Muted" : d.volume.level + "%"}</dd></>}
      <dt>Rules</dt><dd>{d.group ?? "Every room"}{d.loudest < 100 && `, at most ${d.loudest}% volume now`}</dd>
      {d.live && d.wifi !== null && <><dt>Wi-Fi</dt><dd>{d.wifi} dBm{d.wifi < -75 && ", too weak for steady video"}</dd></>}
    </dl>
    {may && d.live && d.volume && !d.volume.fixed && <label className="field"><span>Volume</span><span className="wall-volume"><input type="range" min={0} max={100} step={5} value={level} disabled={busy} onChange={(e) => setLevel(Number(e.target.value))} onPointerUp={set} onKeyUp={set} /><b className="cx-num">{level}%</b></span></label>}
    {may && d.live && <div className="cx-buttons" style={{ marginTop: 14 }}>
      {d.app && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => run("cast:stop-casting")}>Stop casting</button>}
      {d.volume && !d.volume.fixed && <button type="button" className="btn" disabled={busy} onClick={() => run(d.volume!.muted ? "cast:unmute" : "cast:mute")}>{d.volume.muted ? "Unmute" : "Mute"}</button>}</div>}
    {said && <p className={"notice" + (said.ok ? "" : " notice-error")} role="status" style={{ marginTop: 16 }}>{said.text}</p>}
    <div className="cx-buttons" style={{ marginTop: 20 }}><Link className="btn btn-sm" href={"/casting/chromecasts?device=" + encodeURIComponent(d.id)}>Device details</Link>{d.room && <Link className="btn btn-sm" href={"/casting/troubleshoot?room=" + encodeURIComponent(d.room)}>Troubleshoot this room</Link>}</div>
  </Drawer>;
}
