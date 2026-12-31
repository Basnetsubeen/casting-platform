"use client";

import { Minus, Plus, RotateCcw, RotateCw, Undo2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Tower } from "./city";
import type { Jack, Lamp } from "./device";
import type { Stop, Tone } from "./flow";
import type { Room } from "./hotel";
import s from "./scene.module.css";

type Scene = { turn: (by: number) => void; zoom: (by: number) => void; home: () => void; end: () => void };
type Tip = { id: string; x: number; y: number } | null;
const KEY = "cms.3d";

/** Whether to show the picture, and the button that switches. The choice is kept in this browser. `lost` is for when 3D can't run here: the button goes away and the page keeps its plain version. */
export function useSolid(style = "btn btn-sm view-3d"): { solid: boolean; lost: () => void; button: ReactNode } {
  const [on, set] = useState<boolean | null>(null), [broken, breaks] = useState(false), solid = on === true && !broken;
  useEffect(() => { try { set(localStorage.getItem(KEY) !== "off"); } catch { set(true); } }, []);
  const turn = () => { set(!solid); try { localStorage.setItem(KEY, solid ? "off" : "on"); } catch { /* the choice lasts until the page closes */ } };
  return { solid, lost: () => breaks(true), button: on !== null && !broken && <button type="button" className={style} aria-pressed={solid} onClick={turn}>3D view</button> };
}

/** The frame around a scene. `make` runs once for each `shape`. When 3D can't run here, `lost` is called and the page shows its plain version. */
function Frame<T extends Scene>({ shape, make, ready, label, tip, lost }: { shape: string; make: (host: HTMLElement, over: Over, still: boolean) => Promise<T>; ready: (scene: T | null) => void; label: string; tip: (id: string) => ReactNode; lost: () => void }) {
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

type Over = (id: string | null, at: { x: number; y: number }) => void;
type Listed = { id: string; label: string };
/** A scene that follows its readings. `show` runs when the scene is ready, and again when `look` changes. */
function Live<T extends Scene & { point?: (id: string | null) => void }>({ shape, look, make, show, label, tip, lost, list, open }: { shape: string; look: string; make: (host: HTMLElement, over: Over, still: boolean) => Promise<T>; show: (scene: T) => void; label: string; tip: (id: string) => ReactNode; lost: () => void; /** Everything that can be opened, for a keyboard or a screen reader. */ list?: Listed[]; open?: (id: string) => void }) {
  const scene = useRef<T | null>(null), [n, count] = useState(0);
  useEffect(() => { if (scene.current) show(scene.current); }, [look, n]); // eslint-disable-line react-hooks/exhaustive-deps
  return <><Frame<T> shape={shape} make={make} label={label} tip={tip} lost={lost} ready={(v) => { scene.current = v; if (v) count((x) => x + 1); }} />
    {list && <div role="group" aria-label="In the picture">{list.map((i) => <button key={i.id} type="button" className={s.unseen} onFocus={() => scene.current?.point?.(i.id)} onBlur={() => scene.current?.point?.(null)} onClick={() => open!(i.id)}>{i.label}</button>)}</div>}</>;
}
/** Always the newest callback, for a scene that outlives many renders. */
function useLatest<T extends unknown[]>(call: (...a: T) => void) { const at = useRef(call); at.current = call; return useRef((...a: T) => at.current(...a)).current; }

/** The hotel in 3D. The hour sets the sky, so a time chosen on the day chart shows the light of that moment. */
export function Hotel3d({ floors, rooms, hour, open, lost }: { floors: { rooms: string[] }[]; rooms: Room[]; hour: number; open: (room: string) => void; lost: () => void }) {
  // Ten-minute steps: drawing a sky takes a moment.
  const go = useLatest(open), step = Math.round(hour * 6) / 6, sky = useRef(0), lit = rooms.filter((r) => r.state === "cast").length, wrong = rooms.filter((r) => r.state === "bad" || r.state === "warn").length;
  return <Live shape={floors.map((f) => f.rooms.join("|")).join("/")} look={step + rooms.map((r) => r.room + r.state + (r.dim ? 1 : 0)).join()} lost={lost} open={open}
    make={async (host, over, still) => { sky.current = NaN; return (await import("./hotel")).hotelScene(host, floors, { over, open: go }, still); }}
    show={(v) => { if (sky.current !== step) { sky.current = step; v.hour(step); } v.rooms(rooms); }}
    label={`The hotel with ${rooms.length} rooms: ${lit ? lit + " bright, " : ""}${wrong} with a problem.`} tip={(id) => <><b>{/^\d/.test(id) && "Room "}{id}</b><span>{rooms.find((x) => x.room === id)?.text ?? "Not checked"}</span></>}
    list={rooms.filter((r) => !r.dim).map((r) => ({ id: r.room, label: `Room ${r.room}, ${r.text}` }))} />;
}

const WORD = { ok: "Working", attention: "Needs attention", lost: "No link", off: "Empty" } as const;
/** The device in 3D, with what its ports report. */
export function Device3d({ jacks, lamp, chosen, pick, lost }: { jacks: Jack[]; lamp: Lamp; chosen: string | null; pick: (id: string) => void; lost: () => void }) {
  const go = useLatest(pick);
  return <Live make={async (host, over, still) => (await import("./device")).deviceScene(host, jacks, { over, pick: go }, still)} shape={jacks.map((j) => j.id + j.name).join()} look={JSON.stringify([jacks, lamp, chosen])} lost={lost} show={(v) => v.update(jacks, lamp, chosen)}
    label={`The device with ${jacks.length} ports. The buttons below have the same details.`} tip={(id) => { const j = jacks.find((x) => x.id === id); return j && <><b>{j.usb ? "USB" : "Port " + id.replace("port", "")}, {j.name}</b><span>{WORD[j.state]}</span><span>{j.mbpsIn == null ? "Traffic not measured" : `${j.mbpsIn} Mbps in, ${j.mbpsOut ?? 0} out`}</span></>; }} />;
}

const TONE = { ok: "Working", warn: "Needs attention", bad: "Problem", none: "Not known" } as const;
/** From the page's status classes to a tone. */
export const toneOf = (cls: string): Tone => (/online/.test(cls) ? "ok" : /degraded/.test(cls) ? "warn" : /offline/.test(cls) ? "bad" : "none");
/** What comes in, the device, and what goes out. */
export function Flow3d({ stops, centre, open, lost }: { stops: Stop[]; centre: string; open: (id: string) => void; lost: () => void }) {
  const go = useLatest(open), says = (x: Stop) => [x.tone && TONE[x.tone], x.note, x.stopped ? `${x.stopped} blocked` : ""].filter(Boolean);
  return <div className={s.wide}><Live make={async (host, over, still) => (await import("./flow")).flowScene(host, stops, centre, { over, open: go }, still)} shape={centre + stops.map((x) => x.side + x.id).join()} look={JSON.stringify(stops)} lost={lost} open={open} show={(v) => v.update(stops)}
    label={`${stops.filter((x) => x.side === "in").length} on the way in and ${stops.filter((x) => x.side === "out").length} on the way out.`} tip={(id) => { const x = stops.find((v) => v.id === id); return x && <><b>{x.name}</b>{says(x).map((t) => <span key={t}>{t}</span>)}</>; }}
    list={stops.map((x) => ({ id: x.id, label: [x.name, ...says(x)].join(", ") }))} /></div>;
}

/** Every hotel as a tower, in a block for each region. */
export function City3d({ regions, towers, open, lost }: { regions: { name: string; hotels: string[] }[]; towers: Tower[]; open: (id: string) => void; lost: () => void }) {
  const go = useLatest(open), now = new Date(), step = Math.round(now.getHours() * 6 + now.getMinutes() / 10) / 6, sky = useRef(0);
  return <Live shape={JSON.stringify(regions)} look={step + JSON.stringify(towers)} lost={lost} open={open}
    make={async (host, over, still) => { sky.current = NaN; return (await import("./city")).cityScene(host, regions, { over, open: go }, still); }}
    show={(v) => { if (sky.current !== step) { sky.current = step; v.hour(step); } v.update(towers); }}
    label={`${towers.length} hotels in ${regions.length} regions.`} tip={(id) => { const t = towers.find((x) => x.id === id); return t && <><b>{t.name}</b><span>{t.score === null ? "Health not known" : "Health " + t.score}</span><span>{t.text}</span></>; }}
    list={towers.filter((t) => !t.dim).map((t) => ({ id: t.id, label: `${t.name}: ${t.text}` }))} />;
}
