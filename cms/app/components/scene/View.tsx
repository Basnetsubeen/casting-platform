"use client";

import { Minus, Plus, RotateCcw, RotateCw, Undo2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Jack, Lamp } from "./device";
import type { Room } from "./hotel";
import s from "./scene.module.css";

type Scene = { turn: (by: number) => void; zoom: (by: number) => void; home: () => void; end: () => void };
type Tip = { id: string; x: number; y: number } | null;
const KEY = "cms.3d";

/** Whether this person wants the 3D views. Kept in this browser. Null until the page knows. */
export function use3d(): [boolean | null, (on: boolean) => void] {
  const [on, set] = useState<boolean | null>(null);
  useEffect(() => { try { set(localStorage.getItem(KEY) !== "off"); } catch { set(true); } }, []);
  return [on, (v) => { set(v); try { localStorage.setItem(KEY, v ? "on" : "off"); } catch { /* the choice lasts until the page closes */ } }];
}

/** The frame around a scene. `make` runs once for each `shape`. When 3D can't run here, `lost` is called and the page shows its plain version. */
function Frame<T extends Scene>({ shape, make, ready, label, tip, lost }: { shape: string; make: (host: HTMLElement, over: (id: string | null, at: { x: number; y: number }) => void, still: boolean) => Promise<T>; ready: (scene: T | null) => void; label: string; tip: (id: string) => ReactNode; lost: () => void }) {
  const host = useRef<HTMLDivElement>(null), scene = useRef<T | null>(null), [over, setOver] = useState<Tip>(null), [loading, setLoading] = useState(true), use = useRef({ make, ready, lost });
  use.current = { make, ready, lost };
  useEffect(() => {
    let gone = false; setLoading(true); setOver(null);
    void use.current.make(host.current!, (id, at) => setOver(id ? { id, ...at } : null), matchMedia("(prefers-reduced-motion: reduce)").matches).then((v) => {
      if (gone) return v.end(); scene.current = v; setLoading(false); use.current.ready(v);
      host.current!.querySelector("canvas")!.addEventListener("webglcontextlost", () => { if (!gone) use.current.lost(); });
    }, () => { if (!gone) use.current.lost(); });
    return () => { gone = true; use.current.ready(null); scene.current?.end(); scene.current = null; };
  }, [shape]);
  const button = (name: string, icon: ReactNode, act: (v: T) => void) => <button type="button" aria-label={name} title={name} onClick={() => scene.current && act(scene.current)}>{icon}</button>;
  return <div className={s.frame}>
    <div ref={host} className={s.host} role="img" aria-label={label} />
    {loading && <span className={s.loading} role="status">Loading the 3D view…</span>}
    {over && <div className={s.tip} style={{ left: over.x, top: over.y }} data-left={over.x > (host.current?.clientWidth ?? 0) - 190 || undefined} aria-hidden>{tip(over.id)}</div>}
    <div className={s.tools} role="group" aria-label="3D view">
      {button("Turn left", <RotateCw size={16} aria-hidden />, (v) => v.turn(-0.35))}{button("Turn right", <RotateCcw size={16} aria-hidden />, (v) => v.turn(0.35))}
      {button("Closer", <Plus size={16} aria-hidden />, (v) => v.zoom(0.78))}{button("Further away", <Minus size={16} aria-hidden />, (v) => v.zoom(1.28))}{button("Back to the start", <Undo2 size={16} aria-hidden />, (v) => v.home())}</div>
  </div>;
}

/** The hotel in 3D. The hour sets the sky, so a time chosen on the day chart shows the light of that moment. */
export function Hotel3d({ floors, rooms, hour, open, lost }: { floors: { rooms: string[] }[]; rooms: Room[]; hour: number; open: (room: string) => void; lost: () => void }) {
  type S = Awaited<ReturnType<typeof make>>; const scene = useRef<S | null>(null), go = useRef(open), [n, count] = useState(0); go.current = open;
  const make = async (host: HTMLElement, over: (id: string | null, at: { x: number; y: number }) => void, still: boolean) => (await import("./hotel")).hotelScene(host, floors, { over, open: (r) => go.current(r) }, still);
  // Ten-minute steps: drawing a sky takes a moment.
  const step = Math.round(hour * 6) / 6, look = rooms.map((r) => r.room + r.state + (r.dim ? 1 : 0)).join();
  useEffect(() => { scene.current?.hour(step); }, [step, n]);
  useEffect(() => { scene.current?.rooms(rooms); }, [look, n]); // eslint-disable-line react-hooks/exhaustive-deps
  const lit = rooms.filter((r) => r.state === "cast").length, wrong = rooms.filter((r) => r.state === "bad" || r.state === "warn").length;
  return <><Frame<S> shape={floors.map((f) => f.rooms.join("|")).join("/")} make={make} ready={(v) => { scene.current = v; if (v) count((x) => x + 1); }} lost={lost}
    label={`The hotel with ${rooms.length} rooms: ${lit} casting, ${wrong} with a problem.`} tip={(id) => { const r = rooms.find((x) => x.room === id); return <><b>Room {id}</b><span>{r?.text ?? "Not checked"}</span></>; }} />
    <div role="group" aria-label="Rooms">{rooms.filter((r) => !r.dim).map((r) => <button key={r.room} type="button" className={s.unseen} onFocus={() => scene.current?.point(r.room)} onBlur={() => scene.current?.point(null)} onClick={() => open(r.room)}>Room {r.room}, {r.text}</button>)}</div></>;
}

const WORD = { ok: "Working", attention: "Needs attention", lost: "No link", off: "Empty" } as const;
/** The device in 3D, with what its ports report. */
export function Device3d({ jacks, lamp, chosen, pick, lost }: { jacks: Jack[]; lamp: Lamp; chosen: string | null; pick: (id: string) => void; lost: () => void }) {
  type S = Awaited<ReturnType<typeof make>>; const scene = useRef<S | null>(null), go = useRef(pick), [n, count] = useState(0); go.current = pick;
  const make = async (host: HTMLElement, over: (id: string | null, at: { x: number; y: number }) => void, still: boolean) => (await import("./device")).deviceScene(host, jacks, { over, pick: (id) => go.current(id) }, still);
  const look = JSON.stringify([jacks, lamp, chosen]);
  useEffect(() => { scene.current?.update(jacks, lamp, chosen); }, [look, n]); // eslint-disable-line react-hooks/exhaustive-deps
  return <Frame<S> shape={jacks.map((j) => j.id + j.name).join()} make={make} ready={(v) => { scene.current = v; if (v) count((x) => x + 1); }} lost={lost}
    label={`The device with ${jacks.length} ports. The buttons below have the same details.`} tip={(id) => { const j = jacks.find((x) => x.id === id); return j && <><b>{j.usb ? "USB" : "Port " + id.replace("port", "")}, {j.name}</b><span>{WORD[j.state]}</span><span>{j.mbpsIn == null ? "Traffic not measured" : `${j.mbpsIn} Mbps in, ${j.mbpsOut ?? 0} out`}</span></>; }} />;
}
