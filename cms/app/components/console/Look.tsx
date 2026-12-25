"use client";

import { Boxes, Globe, Router, Tv, Wifi } from "lucide-react";
import Link from "next/link";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { dm, timeAgo, useDevices, type Device } from "../../hooks/useDeviceManager";
import { api } from "../../lib/api";
import { describeChange } from "../../lib/audit";
import type { HotelEvent } from "../../lib/events";
import { LEVEL, SURE, type Cause, type Hop, type Step } from "../../lib/live";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { StatusLabel } from "../DevicesWorkspace";
import Drawer from "../Drawer";
import { Mark, useLive, useLook } from "./Live";
import { Events } from "./Timeline";

const HOP = { internet: Globe, gateway: Router, equipment: Boxes, ap: Wifi, device: Tv };
const what = (d: Device) => (d.platform === "chromecast" ? "Chromecast" : "TV");
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** Every hop from the internet to one device, and which of them doesn't work. */
function Path({ id, tick }: { id: string; tick: number }) {
  const { token } = useCmsAuth(), [hops, setHops] = useState<Hop[] | null>();
  useEffect(() => { let live = true; if (token) api<Hop[]>(token, "/api/ops/investigate/path?device=" + encodeURIComponent(id)).then((h) => { if (live) setHops(h); }, () => { if (live) setHops(null); }); return () => { live = false; }; }, [id, token, tick]);
  if (!hops) return <p className="cx-hint">{hops === null ? "The path to this device can’t be read right now." : "Reading the path…"}</p>;
  return <ol className="lk-path" aria-label="Path from the internet">{hops.map((h, i) => { const Shape = HOP[h.kind]; return <li key={i} data-state={h.state}>
    <span className="lk-hop"><Shape size={17} aria-hidden /></span><span className="lk-name"><strong>{h.kind === "equipment" && h.id ? <Link href={"/network/equipment?id=" + encodeURIComponent(h.id)}>{h.name}</Link> : h.name}</strong><small>{h.note || { ok: "Answers", warn: "Has a fault", bad: "No answer", none: "Not known" }[h.state]}</small></span><Mark state={h.state} /></li>; })}</ol>;
}

/** Runs one step and says, device by device, what it changed. */
function Act({ step, done }: { step: Step & { do: NonNullable<Step["do"]> }; done: () => void }) {
  const { token, can } = useCmsAuth(), [state, setState] = useState<"idle" | "sure" | "busy">("idle"), [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const restart = step.do.act === "restart", n = step.do.ids.length;
  if (!can("devices.control")) return null;
  const run = async () => {
    setState("busy"); setSaid(null);
    try {
      const { results } = await dm<{ results: { ok: boolean; message: string }[] }>(token!, "/devices/bulk", { method: "POST", body: { ids: step.do.ids, action: restart ? "reboot" : "refresh" } });
      const good = results.filter((r) => (restart ? r.ok : r.ok && r.message === "online")).length;
      setSaid({ ok: good === n, text: restart ? (good === n ? `Restarting ${n === 1 ? "it" : "all " + n}. Check again in two minutes.` : `${good} of ${n} accepted the restart. ${results.find((r) => !r.ok)?.message ?? ""}`) : good === n ? (n === 1 ? "It works again." : `All ${n} work again.`) : good ? `${good} of ${n} work again.` : n === 1 ? "Still the same." : `Still the same for all ${n}.` });
    } catch (e) { setSaid({ ok: false, text: (e as Error).message }); }
    setState("idle"); done();
  };
  return <div className="lk-act">
    {state === "sure" ? <><button type="button" className="btn btn-sm btn-primary" onClick={() => void run()}>Restart {n === 1 ? "it" : n} now</button><button type="button" className="btn btn-sm" onClick={() => setState("idle")}>Cancel</button></>
      : <button type="button" className="btn btn-sm" disabled={state === "busy"} onClick={() => (restart ? setState("sure") : void run())}>{state === "busy" ? (restart ? "Restarting…" : "Checking…") : restart ? `Restart ${n === 1 ? "" : n}` : "Check again"}</button>}
    {said && <span role="status" className={said.ok ? "lk-good" : "lk-still"}>{said.text}</span>}</div>;
}
const actable = (s: Step): s is Step & { do: NonNullable<Step["do"]> } => !!s.do;

function CauseView({ cause, show, done }: { cause: Cause; show: (room: string) => void; done: () => void }) {
  const [word, state] = LEVEL[cause.level];
  return <>
    <p className="lk-top"><Mark state={state} /> <strong>{word}</strong><span>{SURE[cause.sure]} cause</span>{cause.since && <span>Since {clock(cause.since)}, {timeAgo(new Date(cause.since).toISOString())}</span>}</p>
    <section><h3>What to do</h3><ol className="lk-steps">{cause.steps.map((s) => <li key={s.text}><span>{s.text}</span>{s.href && <Link className="btn btn-sm" href={s.href}>Open</Link>}{actable(s) && <Act step={s} done={done} />}</li>)}</ol></section>
    <section><h3>Why we think so</h3><ul className="lk-why">{cause.why.map((w) => <li key={w}>{w}</li>)}</ul></section>
    {!!cause.not.length && <section><h3>Ruled out</h3><ul className="lk-not">{cause.not.map((w) => <li key={w}>{w}</li>)}</ul></section>}
    {!!cause.changes.length && <section><h3>Changed just before</h3><ul className="lk-why">{cause.changes.map((c) => { const [method, ...route] = c.what.split(" "); return <li key={c.id}>{clock(c.at)} {c.by ? c.by + ": " : ""}{describeChange(method, route.join(" "), c.target ?? null) ?? "Changed a setting"}</li>; })}</ul></section>}
    {!!cause.rooms.length && <section><h3>{cause.rooms.length === 1 ? "Room" : cause.rooms.length + " rooms"}</h3><div className="lk-rooms">{cause.rooms.map((r) => <button key={r} type="button" onClick={() => show(r)}>{r}</button>)}</div></section>}
  </>;
}

function Things({ devices, room, causes, show, done, tick }: { devices: Device[]; room: string | null; causes: Cause[]; show: (cause: string) => void; done: () => void; tick: number }) {
  const { token, can } = useCmsAuth(), [log, setLog] = useState<HotelEvent[] | null>(), bad = devices.find((d) => d.platform === "chromecast" && d.state.status !== "online") ?? devices.find((d) => d.platform === "chromecast") ?? devices[0];
  const [pick, setPick] = useState<string | null>(null), path = devices.find((d) => d.id === pick) ?? bad, ids = devices.map((d) => d.id).join();
  useEffect(() => {
    if (!token || !can("system.view")) return;
    let live = true; const to = Date.now(), own = new Set(ids.split(","));
    api<{ events: HotelEvent[] }>(token, `/api/ops/timeline?from=${to - 86_400_000}&to=${to}`).then((r) => { if (live) setLog(r.events.filter((e) => (room && e.room === room) || (e.device?.id && own.has(e.device.id))).slice(0, 12)); }, () => { if (live) setLog(null); });
    return () => { live = false; };
  }, [token, can, ids, room, tick]);
  return <>
    {causes.map((c) => <button key={c.id} type="button" className="lk-cause" onClick={() => show(c.id)}><Mark state={LEVEL[c.level][1]} /><span><strong>{c.title}</strong><small>{c.why[0]}</small></span></button>)}
    <section><div className="cx-subhead"><h3>Path to {devices.length > 1 ? "the " + what(path) : "this device"}</h3>{devices.length > 1 && <div className="segmented" role="group" aria-label="Device">{devices.map((d) => <button key={d.id} type="button" className="btn btn-sm" aria-pressed={d.id === path.id} onClick={() => setPick(d.id)}>{what(d)}</button>)}</div>}</div><Path id={path.id} tick={tick} /></section>
    {devices.map((d) => <section key={d.id} className="lk-device"><div className="cx-subhead"><h3>{d.name}</h3><StatusLabel status={d.state.status} /></div>
      <dl>{d.state.nowPlaying && <><dt>Playing</dt><dd>{d.state.nowPlaying.title}</dd></>}
        <dt>Model</dt><dd>{[d.brand, d.model].filter(Boolean).join(" ")}{d.firmware ? ", " + d.firmware : ""}</dd><dt>Address</dt><dd>{d.ip}</dd>
        {d.state.wifiSignal != null && <><dt>Wi-Fi</dt><dd>{d.state.wifiSignal} dBm{d.state.wifiSignal < -75 ? ", too weak for steady video" : ""}</dd></>}
        <dt>Last answer</dt><dd>{d.state.lastSeen ? timeAgo(d.state.lastSeen) : "Never"}</dd></dl>
      {d.state.checks.filter((c) => c.ok === false).map((c, i) => <p key={c.id + i} className="lk-fail"><Mark state="bad" /> <span><strong>{c.label}</strong> {c.detail.replace(/\.$/, "")}.{c.hint ? " " + c.hint : ""}</span></p>)}
      <div className="cx-buttons"><Act step={{ text: "", do: { act: "check", ids: [d.id] } }} done={done} />{d.platform === "chromecast" && d.state.status !== "offline" && <Act step={{ text: "", do: { act: "restart", ids: [d.id] } }} done={done} />}<Link className="btn btn-sm" href={"/rooms/devices?device=" + encodeURIComponent(d.id)}>All controls</Link></div></section>)}
    {can("system.view") && <section><h3>Last 24 hours</h3>{log?.length ? <Events events={log} /> : <p className="cx-hint">{log === null ? "The history can’t be read right now." : log ? "Nothing happened here." : "Loading…"}</p>}</section>}
  </>;
}

/** What one room, device or cause looks like, over any page. */
export default function LookPanel() {
  const { token, can } = useCmsAuth(), [look, setLook] = useLook(), { found, refresh } = useLive(), [tick, setTick] = useState(0);
  const thing = !!look && look.kind !== "cause", { devices, loaded, error, reload: again } = useDevices(thing && can("devices.view") ? token : null, 10_000);
  const own = useMemo(() => devices.filter((d) => (look?.kind === "room" ? d.roomNumber === look.id : d.id === look?.id)).sort((a, b) => Number(b.platform === "chromecast") - Number(a.platform === "chromecast")), [devices, look?.kind, look?.id]);
  const cause = look?.kind === "cause" ? found?.cases.find((c) => c.id === look.id) : undefined, came = useRef<HTMLElement | null>(null), open = !!look;
  // Opening moves the keyboard into the panel, and closing gives it back.
  useEffect(() => { if (open) { came.current = document.activeElement as HTMLElement; document.querySelector<HTMLElement>(".lk .icon-btn")?.focus(); return () => came.current?.focus?.(); } }, [open]);
  if (!look) return null;
  const done = () => { refresh(); void again(); setTick((n) => n + 1); }, close = () => setLook(null);
  const title = look.kind === "cause" ? cause?.title ?? "Solved" : look.kind === "room" ? "Room " + look.id : own[0]?.name ?? "Device";
  return <div className="lk"><Drawer title={title} onClose={close}>
    {look.kind === "cause" ? cause ? <CauseView cause={cause} show={(id) => setLook({ kind: "room", id })} done={done} /> : <p>{found === undefined ? "Loading…" : found ? "This is no longer a problem. Everything it explained works again, or has another cause now." : "The hotel’s readings can’t be read right now."}</p>
      : !can("devices.view") ? <p>Your role can’t see devices.</p> : error ? <p className="notice notice-error" role="alert">{error}</p> : !loaded ? <p>Loading…</p> : !own.length ? <p>No TV or Chromecast is set up here.</p>
      : <Fragment key={look.id}><Things devices={own} room={look.kind === "room" ? look.id : null} causes={(found?.cases ?? []).filter((c) => c.devices.some((x) => own.some((d) => d.id === x.id)))} show={(id) => setLook({ kind: "cause", id })} done={done} tick={tick} /></Fragment>}
  </Drawer></div>;
}
