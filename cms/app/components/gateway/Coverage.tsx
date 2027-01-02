"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Plus, Ruler, Wifi, WifiOff } from "lucide-react";
import { useAct } from "../../hooks/useAct";
import { usePicture } from "../../hooks/usePicture";
import { ASSUMED, BARRIERS, clashes, LEVELS, levelOf, MOST_SUGGESTED, strongest, suggest, WALLS, type Band, type Barrier, type Placed } from "../../lib/coverage";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import Said from "../Said";
import { prepareImage } from "../wifi/prepareImage";
import type { Air } from "./WifiAir";
import { Num, Panel, Pick, Text } from "./kit";
import css from "./coverage.module.css";

/** Mirrors `shown()` in backend/src/floor-plans.ts. Places are a share of the drawing's width and height. */
type Spot = { x: number; y: number };
type Floor = { id: string; name: string; metres: number | null; walls: keyof typeof WALLS; points: ({ id: string } & Spot)[]; barriers: Barrier[]; below: string | null; anchor: (Spot & { tall: number }) | null; at: string };
const BANDS: Band[] = ["2.4", "5", "6"], PAINT = { good: [24, 66, 168, 120], fair: [66, 122, 226, 84], weak: [132, 172, 242, 66] } as const, STEP = 5;
/** Access points that aren't bought yet are saved beside the real ones, which have the controller's IDs. */
const MOST_WALLS = 300, PLAN = "plan:", planned = (id: string) => id.startsWith(PLAN);
const within = (v: number) => Math.min(1, Math.max(0, v)), ordered = (a: Floor, b: Floor) => a.name.localeCompare(b.name, undefined, { numeric: true });

/** The end of a wall drawn from `a` towards `b`. Nearly level or upright becomes exactly that. */
const straight = (a: Spot, b: Spot, tall: number): Spot => { const across = Math.abs(b.x - a.x), down = Math.abs(b.y - a.y) * tall; return { x: across < down / 10 ? a.x : b.x, y: down < across / 10 ? a.y : b.y }; };
/** Colours the drawing by how strong the Wi-Fi should be. Lines instead of a colour where it isn't. */
function paint(canvas: HTMLCanvasElement, points: Placed[], band: Band, loss: number, metres: number, tall: number, walls: Barrier[]) {
  const w = canvas.width = 900, h = canvas.height = Math.max(1, Math.round(w * tall)), g = canvas.getContext("2d")!, img = g.createImageData(w, h);
  for (let cy = 0; cy < h; cy += STEP) for (let cx = 0; cx < w; cx += STEP) {
    const level = levelOf(strongest(points, band, loss, (cx + STEP / 2) / w * metres, (cy + STEP / 2) / w * metres, walls)?.dbm ?? null).id;
    for (let y = cy; y < Math.min(h, cy + STEP); y++) for (let x = cx; x < Math.min(w, cx + STEP); x++) {
      const c = level !== "none" ? PAINT[level] : (x + y) % 14 < 2 ? [179, 38, 30, 150] : null;
      if (c) img.data.set(c, (y * w + x) * 4);
    }
  }
  g.putImageData(img, 0, 0);
}

function AddFloor({ onClose, onAdded }: { onClose: () => void; onAdded: (f: Floor) => void }) {
  const { act, busy, said } = useAct(), [name, setName] = useState(""), [file, setFile] = useState<File>(), [wrong, setWrong] = useState("");
  const add = async () => {
    setWrong("");
    try {
      const { mime, dataBase64 } = await prepareImage(file!, "logo", 2400), made = await act<Floor>("POST", "/api/floor-plans", { name, mime, dataBase64 });
      if (made) onAdded(made);
    } catch (e) { setWrong((e as Error).message); }
  };
  return <Drawer title="Add a floor" onClose={onClose}><Said said={said} />{wrong && <p className="notice notice-error" role="alert">{wrong}</p>}
    <form className="form-grid" onSubmit={(e) => { e.preventDefault(); void add(); }}>
      <Text label="Name" value={name} onChange={setName} placeholder="Level 1" required wide />
      <label className="field span-2"><span>Drawing</span><input className="input" type="file" accept="image/png,image/jpeg,image/webp" required onChange={(e) => setFile(e.target.files?.[0])} />
        <small className="cx-hint">A fire escape plan or the builder’s drawing works well. Save a PDF as a picture first. It stays on this server, and only staff see it.</small></label>
      <div className="cx-actions span-2"><button className="btn btn-primary" disabled={busy || !name.trim() || !file}>Add floor</button></div>
    </form></Drawer>;
}

/** Network → Wi-Fi coverage. */
export default function Coverage() {
  const { act, busy, version, said, clear } = useAct(), air = usePoll<Air>("/api/dm/air", 30_000), saved = usePoll<Floor[]>("/api/floor-plans?n=" + version, 60_000);
  const [open, setOpen] = useState(""), [draft, setDraft] = useState<Floor | null>(null), [adding, setAdding] = useState(false), [wanted, setBand] = useState<Band>("5");
  const [placing, place] = useState(""), [line, setLine] = useState<Spot[] | null>(null), [aim, setAim] = useState<"scale" | "area" | "wall" | "anchor">("scale"), [kind, setKind] = useState<Barrier["kind"]>("concrete"), [lit, light] = useState(-1), [told, tell] = useState(""), [length, setLength] = useState<number>(), [picked, pick] = useState(""), [here, setHere] = useState<Spot | null>(null), [tall, setTall] = useState(0);
  const map = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), dragged = useRef(false);
  const floors = useMemo(() => [...(saved ?? [])].sort(ordered), [saved]), floor = draft ?? floors.find((f) => f.id === open) ?? floors[0] ?? null;
  const picture = usePicture(floor && `/api/floor-plans/${floor.id}/picture`), known = useMemo(() => new Map((air?.points ?? []).map((p) => [p.id, p])), [air]);
  const bands = BANDS.filter((b) => floor?.points.some((s) => planned(s.id)) || air?.points.some((p) => p.radios.some((r) => r.band === b && r.channel !== null))), band = bands.includes(wanted) ? wanted : bands[0] ?? "5";
  const loss = WALLS[floor?.walls ?? "light"].loss, metres = floor?.metres ?? null;
  const sending = useMemo<Placed[]>(() => !floor || !metres || !tall ? [] : floor.points.flatMap((s) => {
    if (planned(s.id)) return [{ id: s.id, name: "Planned " + s.id.slice(PLAN.length), x: s.x * metres, y: s.y * tall * metres, power: null, covers: [] }];
    const p = known.get(s.id), r = p?.online !== false ? p?.radios.find((x) => x.band === band && x.channel !== null) : undefined;
    return p && r ? [{ id: p.id, name: p.name, x: s.x * metres, y: s.y * tall * metres, power: r.power, covers: r.covers }] : [];
  }), [floor, metres, tall, known, band]);
  const sent = useMemo(() => {
    // The floors right above and below, laid on this one by the spot they share.
    const near = !floor?.anchor || !metres ? [] : floors.filter((f) => f.id !== floor.id && (f.id === floor.below || f.below === floor.id) && f.anchor && f.metres).flatMap((f) => f.points.flatMap((s): Placed[] => {
      const p = known.get(s.id), r = p?.online !== false ? p?.radios.find((x) => x.band === band && x.channel !== null) : undefined;
      if (!planned(s.id) && !r) return [];
      const x = floor.anchor!.x * metres + (s.x - f.anchor!.x) * f.metres!, y = floor.anchor!.y * floor.anchor!.tall * metres + (s.y - f.anchor!.y) * f.anchor!.tall * f.metres!;
      return [{ id: f.id + s.id, name: `${p?.name ?? "Planned " + s.id.slice(PLAN.length)} on ${f.name}`, x, y, power: r?.power ?? null, covers: r?.covers ?? [], other: true }];
    }));
    return [...sending, ...near];
  }, [sending, floor, floors, metres, known, band]);
  const walls = useMemo<Barrier[]>(() => !floor || !metres || !tall ? [] : floor.barriers.map((b) => ({ kind: b.kind, x1: b.x1 * metres, x2: b.x2 * metres, y1: b.y1 * tall * metres, y2: b.y2 * tall * metres })), [floor, metres, tall]);
  const shared = useMemo(() => clashes(sent, band, loss, walls), [sent, band, loss, walls]), ready = !!metres && !!tall && !!picture && (!!air?.controller || sent.length > 0);
  useEffect(() => { if (ready) paint(canvas.current!, sent, band, loss, metres!, tall, walls); }, [ready, sent, band, loss, metres, tall, walls]);

  const rest = () => { place(""); setLine(null); setLength(undefined); pick(""); setHere(null); tell(""); light(-1); };
  const change = (patch: Partial<Floor>) => { clear(); setDraft({ ...floor!, ...patch }); };
  const leave = () => !draft || confirm("Leave this floor without saving your changes?");
  const go = (id: string) => { if (id !== floor?.id && leave()) { setDraft(null); rest(); setTall(0); clear(); setOpen(id); } };
  const put = (id: string, s: Spot) => { const spot = { id, x: within(s.x), y: within(s.y) }, { points } = floor!; change({ points: points.some((p) => p.id === id) ? points.map((p) => (p.id === id ? spot : p)) : [...points, spot] }); };
  const drop = (id: string) => { change({ points: floor!.points.filter((p) => p.id !== id) }); pick(""); };
  const spotOf = (e: { clientX: number; clientY: number }): Spot => { const b = map.current!.getBoundingClientRect(); return { x: within((e.clientX - b.left) / b.width), y: within((e.clientY - b.top) / b.height) }; };
  const nextPlan = (points: Floor["points"]) => 1 + Math.max(0, ...points.filter((p) => planned(p.id)).map((p) => Number(p.id.slice(PLAN.length)) || 0));
  /** Fills the area between two corners with planned access points, where the Wi-Fi isn't good enough yet. */
  const fill = (a: Spot, b: Spot) => {
    const across = metres!, down = tall * across, { points } = floor!, first = nextPlan(points);
    const spots = suggest({ x: Math.min(a.x, b.x) * across, y: Math.min(a.y, b.y) * down, w: Math.abs(a.x - b.x) * across, h: Math.abs(a.y - b.y) * down }, sent, band, loss, walls);
    rest();
    if (!spots) return tell(`That area needs more than ${MOST_SUGGESTED} access points. Check the scale, or choose a smaller area.`);
    if (!spots.length) return tell("This area is already good for calls.");
    change({ points: [...points, ...spots.map((s, i) => ({ id: PLAN + (first + i), x: within(s.x / across), y: within(s.y / down) }))] });
    tell(`${spots.length} planned for ${band} GHz. Drag them to where a cable and a ceiling allow it, then save.`);
  };
  const touch = (e: React.MouseEvent) => {
    const s = spotOf(e);
    if (line && aim === "anchor") { change({ anchor: { ...s, tall } }); return setLine(null); }
    if (line && aim === "wall") {
      if (!line.length) return setLine([s]);
      const [a] = line, b = straight(a, s, tall);
      if (Math.hypot(b.x - a.x, (b.y - a.y) * tall) < 0.005 || floor!.barriers.length >= MOST_WALLS) return;
      change({ barriers: [...floor!.barriers, { x1: a.x, y1: a.y, x2: b.x, y2: b.y, kind }] });
      return setLine([b]); // The next wall goes on from here.
    }
    if (line && aim === "area") return line.length ? fill(line[0], s) : setLine([s]);
    if (line) return setLine(line.length === 1 ? [line[0], s] : [s]);
    if (placing) { put(placing, s); pick(placing); return place(""); }
    setHere(s);
  };
  const save = async () => { const { name, metres, walls, points, barriers, below, anchor, at } = floor!; if (await act("PUT", "/api/floor-plans/" + floor!.id, { name, metres, walls, points, barriers, below, anchor, at }, "Saved.")) { setOpen(floor!.id); setDraft(null); rest(); } };
  const remove = async () => { if (confirm(`Delete ${floor!.name} and its drawing? This can’t be undone.`) && await act("DELETE", "/api/floor-plans/" + floor!.id)) { setDraft(null); rest(); setOpen(""); } };

  const form = adding && <AddFloor onClose={() => setAdding(false)} onAdded={(f) => { setAdding(false); setDraft(null); rest(); setTall(0); setOpen(f.id); void act("GET", "/api/floor-plans"); }} />;
  if (!saved || air === undefined) return <Panel title="Wi-Fi coverage"><div className="empty">{saved === null ? <p role="alert">The floors can’t be read just now.</p> : "Loading…"}</div></Panel>;
  if (!floor) return <><Panel title="Add the first floor"><div className="empty"><p>Put your access points on a drawing of each floor, or plan the ones you still need. This page then shows where the Wi-Fi should be strong, where it should be missing, and which access points get in each other’s way.</p>
    <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>Add a floor</button></div></Panel>{form}</>;

  const elsewhere = new Set(floors.filter((f) => f.id !== floor.id).flatMap((f) => f.points.map((p) => p.id))), loose = (air?.points ?? []).filter((p) => !elsewhere.has(p.id) && !floor.points.some((s) => s.id === p.id));
  const off = floor.points.filter((s) => known.get(s.id)?.online === false), nameOf = (id: string) => planned(id) ? "Planned " + id.slice(PLAN.length) : known.get(id)?.name ?? "Access point " + id, one = floor.points.find((s) => s.id === picked);
  const best = here && metres && tall ? strongest(sent, band, loss, here.x * metres, here.y * tall * metres, walls) : null, apart = line?.length === 2 ? Math.hypot(line[1].x - line[0].x, (line[1].y - line[0].y) * tall) : 0;
  const under = floors.some((f) => f.id === floor.below) ? floor.below! : "", stack = floors.filter((f) => f.id !== floor.id && (f.id === under || f.below === floor.id)), unmarked = [floor, ...stack].filter((f) => !f.anchor || !f.metres).map((f) => f.name);
  const plans = (f: Floor) => f.points.filter((p) => planned(p.id)).length, total = floors.reduce((n, f) => n + plans(f.id === floor.id ? floor : f), 0);
  return <>
    <Said said={said} />
    {!air ? <p className="notice notice-error" role="alert">The service that reads the Wi-Fi isn’t answering, so coverage can’t be shown.</p>
      : !air.controller ? <p className="notice">Connect the hotel’s Wi-Fi controller under <Link href="/network/wifi">Wi-Fi radio</Link> first. Its access points then appear here. You can already plan new ones.</p>
      : air.controller.problem && <p className="notice notice-error" role="alert">{air.controller.problem} What you see may be out of date.</p>}
    <div className={css.bar}>
      <div className={css.floors} role="group" aria-label="Floor">{floors.map((f) => <button key={f.id} type="button" className="btn btn-sm" aria-pressed={f.id === floor.id} onClick={() => go(f.id)}>{f.name}</button>)}
        <button type="button" className="btn btn-sm" onClick={() => leave() && setAdding(true)}><Plus size={14} aria-hidden />Add a floor</button></div>
      {bands.length > 1 && <div className="segmented" role="group" aria-label="Band">{bands.map((b) => <button key={b} type="button" className="btn btn-sm" aria-pressed={b === band} onClick={() => setBand(b)}>{b} GHz</button>)}</div>}
    </div>
    <div className={css.page}>
      <Panel title={floor.name} note={line && aim === "anchor" ? "Click a spot you can find on every drawing, such as a corner of the lift." : line && aim === "wall" ? line.length ? "Click where this wall ends. The next one goes on from there." : "Click where a wall starts." : line && aim === "area" ? line.length ? "Now click the opposite corner." : "Click one corner of the area that needs Wi-Fi." : line ? line.length === 2 ? "Say how far apart the two marks are." : "Click one end of something you know the length of, then the other end." : placing ? `Click where ${nameOf(placing)} is.` : "Click anywhere to read the signal there. Drag an access point to move it."}
        action={draft ? <div className={css.save}><button type="button" className="btn" disabled={busy} onClick={() => { setDraft(null); rest(); }}>Undo</button><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>Save</button></div> : undefined}>
        {picture === null ? <div className="empty"><p role="alert">This drawing can’t be read just now.</p></div> : !picture ? <div className="empty">Loading the drawing…</div> : <>
          <div ref={map} className={css.map} data-aim={!!line || !!placing || undefined} onClick={touch}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={picture} alt={"Drawing of " + floor.name} draggable={false} onLoad={(e) => setTall(e.currentTarget.naturalHeight / e.currentTarget.naturalWidth)} />
            {ready && <canvas ref={canvas} aria-hidden />}
            <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden>
              {floor.barriers.map((b, i) => <line key={i} data-wall={b.kind} data-lit={i === lit || undefined} x1={b.x1} y1={b.y1} x2={b.x2} y2={b.y2} />)}
              {shared.map(({ a, b }) => <line key={a.id + b.id} x1={a.x / metres!} y1={a.y / metres! / tall} x2={b.x / metres!} y2={b.y / metres! / tall} />)}
              {line?.length === 2 && <line data-ruler x1={line[0].x} y1={line[0].y} x2={line[1].x} y2={line[1].y} />}
            </svg>
            {stack.length > 0 && floor.anchor && <i className={css.anchor} style={{ left: floor.anchor.x * 100 + "%", top: floor.anchor.y * 100 + "%" }} />}
            {metres && tall > 0 && sent.filter((p) => p.other).map((p) => <i key={p.id} className={css.other} style={{ left: p.x / metres * 100 + "%", top: p.y / metres / tall * 100 + "%" }} />)}
            {line?.map((s, i) => <i key={i} className={css.mark} style={{ left: s.x * 100 + "%", top: s.y * 100 + "%" }} />)}
            {here && !line && !placing && <i className={css.mark} style={{ left: here.x * 100 + "%", top: here.y * 100 + "%" }} />}
            {floor.points.map((s) => { const p = known.get(s.id), plan = planned(s.id), dead = !plan && p?.online !== true;
              return <button key={s.id} type="button" className={css.point} data-off={dead || undefined} data-plan={plan || undefined} aria-pressed={picked === s.id} style={{ left: s.x * 100 + "%", top: s.y * 100 + "%" }}
                aria-label={`${nameOf(s.id)}${p?.online === false ? ", not answering" : dead ? ", state unknown" : ""}. Move it with the arrow keys.`}
                onClick={(e) => { if (line || placing) return; e.stopPropagation(); if (dragged.current) { dragged.current = false; return; } pick(picked === s.id ? "" : s.id); }}
                onPointerDown={(e) => { dragged.current = false; if (!line && !placing) e.currentTarget.setPointerCapture(e.pointerId); }}
                onPointerMove={(e) => { if (!e.currentTarget.hasPointerCapture(e.pointerId) || (!dragged.current && Math.hypot(e.movementX, e.movementY) < 1)) return; dragged.current = true; put(s.id, spotOf(e)); }}
                onKeyDown={(e) => { const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[e.key]; if (d) { e.preventDefault(); put(s.id, { x: s.x + d[0] * 0.01, y: s.y + d[1] * 0.01 }); } }}>
                {dead ? <WifiOff size={15} aria-hidden /> : <Wifi size={15} aria-hidden />}<span>{nameOf(s.id).replace(/ access point$/i, "")}</span></button>; })}
          </div>
          <div className={css.foot}>
            <ul className={css.legend} aria-label="Colours">{LEVELS.map((l) => <li key={l.id}><i data-level={l.id} aria-hidden />{l.name}</li>)}{sent.some((p) => p.other) && <li><i className={css.otherKey} />Access point on the floor above or below</li>}</ul>
            <p role="status">{here && ready ? best ? <><strong>{Math.round(best.dbm)} dBm</strong> from {best.point.name}: {levelOf(best.dbm).name.toLowerCase()}.</> : "No access point here sends on this band." : ""}</p>
          </div></>}
      </Panel>
      <div className={css.side}>
        {line && aim === "area" ? <Panel title="Suggest places"><div className="cx-pad"><p>Mark only where guests and staff need Wi-Fi, not the margins of the drawing.</p><button type="button" className="btn" onClick={() => setLine(null)}>Cancel</button></div></Panel>
        : line && aim === "anchor" ? <Panel title="Mark a shared spot"><div className="cx-pad"><p>Mark the same corner on each drawing. Then the floors lie exactly on each other.</p><button type="button" className="btn" onClick={() => setLine(null)}>Cancel</button></div></Panel>
        : line && aim === "wall" ? <Panel title="Draw walls"><div className="cx-pad"><Pick label="Made of" value={kind} options={Object.entries(BARRIERS).map(([id, b]) => [id, `${b.name}, takes ${b.loss[band]} dB`])} onChange={(v) => setKind(v as Barrier["kind"])} />
          <p role="status">{floor.barriers.length >= MOST_WALLS ? `${MOST_WALLS} walls is the most.` : `${floor.barriers.length} drawn. Start with what stops Wi-Fi most: lift shafts, stairwells, kitchens and concrete walls.`}</p>
          <div className={css.plan}><button type="button" className="btn btn-sm" disabled={!line.length} onClick={() => setLine([])}>Start elsewhere</button>
            <button type="button" className="btn btn-sm" disabled={!floor.barriers.length} onClick={() => { const last = floor.barriers.at(-1)!; change({ barriers: floor.barriers.slice(0, -1) }); setLine([{ x: last.x1, y: last.y1 }]); }}>Take back the last</button>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setLine(null)}>Done</button></div></div></Panel>
        : line ? <Panel title="Measure the drawing"><div className="cx-pad"><Num label="Metres between the two marks" value={length} min={1} onChange={setLength} wide />
          <div className="cx-actions"><button type="button" className="btn" onClick={() => { setLine(null); setLength(undefined); }}>Cancel</button>
            <button type="button" className="btn btn-primary" disabled={apart < 0.01 || !length || length <= 0} onClick={() => { change({ metres: Math.round(length! / apart * 10) / 10 }); setLine(null); setLength(undefined); }}>Use this scale</button></div></div></Panel>
        : <Panel title="Drawing"><div className="cx-pad">
          {!metres && <p className="notice">Set the scale to see coverage.</p>}
          <button type="button" className="btn" disabled={!tall} onClick={() => { rest(); setAim("scale"); setLine([]); }}><Ruler size={15} aria-hidden />Measure on the drawing</button>
          <div className={css.fields}><Num label="Width of the whole drawing, in metres" value={metres ?? undefined} min={1} max={2000} onChange={(v) => change({ metres: v || null })} />
            <Pick label="Walls" value={floor.walls} options={Object.entries(WALLS).map(([id, w]) => [id, w.name])} onChange={(v) => change({ walls: v as Floor["walls"] })} />
            <Text label="Name" value={floor.name} onChange={(name) => change({ name })} /></div>
          <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void remove()}>Delete this floor</button></div></Panel>}
        {one && <Panel title={nameOf(one.id)}><div className="cx-pad"><p>{planned(one.id) ? `Not installed yet. It counts as sending at ${ASSUMED[band]} dBm, a usual setting for ${band} GHz.` : !known.has(one.id) ? "The controller doesn’t list this access point any more." : known.get(one.id)!.radios.map((r) => `${r.band} GHz on ${r.channel === null ? "an unknown channel" : "channel " + r.channel}`).join(", ") + "."}</p>
          {planned(one.id) && loose.length > 0 && <Pick label="Installed? Choose which one it is" value="" options={[["", "Not installed yet"], ...loose.map((p): [string, string] => [p.id, p.name])]} onChange={(id) => { if (id) { change({ points: floor.points.map((p) => (p.id === one.id ? { ...p, id } : p)) }); pick(id); } }} />}
          <button type="button" className="btn btn-sm" onClick={() => drop(one.id)}>Take off the drawing</button></div></Panel>}
        {!line && floors.length > 1 && <Panel title="Floors above and below"><div className="cx-pad">
          <Pick label="Floor right under this one" value={under} none="None, or not drawn" options={floors.filter((f) => f.id !== floor.id && f.below !== floor.id).map((f) => [f.id, f.name])} onChange={(v) => change({ below: v || null })} />
          <p>{!stack.length ? "Choose it, and this page counts the Wi-Fi that comes through the ceiling." : unmarked.length ? `Still to do on ${unmarked.join(" and ")}: set the scale and mark a spot that is the same on every drawing.` : `Counts the access points of ${stack.map((f) => f.name).join(" and ")}. The drawings must face the same way.`}</p>
          {stack.length > 0 && <button type="button" className="btn btn-sm" disabled={!tall} onClick={() => { rest(); setAim("anchor"); setLine([]); }}>{floor.anchor ? "Mark the spot again" : "Mark a shared spot"}</button>}</div></Panel>}
        {!line && <Panel title="Walls that stand out"><div className="cx-pad">
          <p>{floor.barriers.length ? "Counted on top of the kind of walls above. If you drew every wall, choose Open there, or they count twice." : metres ? "Draw a lift shaft, a stairwell or a concrete wall, and the colours show what is behind it." : "Set the scale of the drawing first."}</p>
          <button type="button" className="btn btn-sm" disabled={!metres || !tall || !picture} onClick={() => { rest(); setAim("wall"); setLine([]); }}>Draw walls</button></div>
          {floor.barriers.length > 0 && <ul className={css.walls}>{floor.barriers.map((b, i) => <li key={i} onMouseEnter={() => light(i)} onMouseLeave={() => light(-1)}><span>{BARRIERS[b.kind].name.split(",")[0]}{walls[i] && `, ${Math.hypot(walls[i].x2 - walls[i].x1, walls[i].y2 - walls[i].y1).toFixed(1)} m`}</span>
            <button type="button" className="btn btn-sm" aria-label={`Remove wall ${i + 1}, ${BARRIERS[b.kind].name}`} onFocus={() => light(i)} onBlur={() => light(-1)} onClick={() => { light(-1); change({ barriers: floor.barriers.filter((_, j) => j !== i) }); }}>Remove</button></li>)}</ul>}</Panel>}
        {!line && <Panel title="Plan new access points"><div className="cx-pad">
          {told && <p className="notice" role="status">{told}</p>}
          <p>{plans(floor) ? `${plans(floor)} planned on this floor, ${total} in the hotel.` : metres ? "See what you need before you buy. Mark an area, and this page works out how many it takes." : "Set the scale of the drawing first."}</p>
          <div className={css.plan}><button type="button" className="btn btn-sm" disabled={!metres || !tall || !picture} onClick={() => { rest(); setAim("area"); setLine([]); }}>Suggest places</button>
            <button type="button" className="btn btn-sm" disabled={!tall} aria-pressed={planned(placing)} onClick={() => { const again = planned(placing); rest(); if (!again) place(PLAN + nextPlan(floor.points)); }}>Place one</button>
            {plans(floor) > 0 && <button type="button" className="btn btn-sm" onClick={() => { rest(); change({ points: floor.points.filter((p) => !planned(p.id)) }); }}>Remove all planned</button>}</div></div></Panel>}
        {loose.length > 0 && <Panel title="Not on a drawing yet" note="Choose one, then click where it is."><ul className={css.loose}>{loose.map((p) => <li key={p.id}><button type="button" className="btn btn-sm" aria-pressed={placing === p.id} onClick={() => { const again = placing === p.id; rest(); if (!again) place(p.id); }}>{p.name}</button></li>)}</ul></Panel>}
      </div>
    </div>
    <Panel title="What to look at" note="An estimate from distance, sending power and the kind of walls. It knows only the walls you drew, and it plans for signal, not for how many guests are online at once, so walk the floor with a phone before you move or buy an access point.">
      {off.length || shared.length ? <ul className={css.list}>
        {off.map((s) => <li key={s.id}><span className="status status-offline">Act now</span>{nameOf(s.id)} doesn’t answer, so it isn’t counted in the coverage.</li>)}
        {shared.slice(0, 12).map(({ a, b, metres: m }) => <li key={a.id + b.id}><span className="status status-degraded">Improve</span><span>{a.name} and {b.name} share a {band} GHz channel about {Math.max(1, Math.round(m))} m apart, so they wait for each other. <Link href="/network/wifi">Change a channel</Link></span></li>)}
      </ul> : <div className="empty">{ready && sent.length ? "Nothing stands out on this floor." : "Set the scale and place the access points first."}</div>}
    </Panel>{form}
  </>;
}
