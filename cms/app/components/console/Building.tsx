"use client";

import { useState } from "react";
import { Search, Play, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import type { Found } from "../../lib/live";
import { byFloor } from "../../lib/rooms";
import { Hotel3d, use3d } from "../scene/View";
import { Mark } from "./Live";

export type Window = { room: string; state: "cast" | "ok" | "warn" | "bad" | "none"; text: string };
const SHAPE = { cast: Play, ok: null, warn: TriangleAlert, bad: X, none: null };
const KEY: [Window["state"], string][] = [["cast", "Casting"], ["ok", "Ready"], ["warn", "Fails a check"], ["bad", "No answer"], ["none", "Not checked"]];

/** The hotel as a building: a window for each room, the top floor first, and what feeds them at the bottom. */
export default function Building({ rooms, found, lit, past, at, gear, open }: { rooms: Window[]; found: Found | null | undefined; /** Only these rooms stand out. */ lit: Set<string> | null; past: string | null; /** The moment on the day chart, or null for now. */ at: number | null; /** Equipment that answered at that moment. */ gear?: Map<string, boolean | null>; open: (room: string) => void }) {
  const [expanded, expand] = useState<boolean>();
  const detailed = expanded ?? rooms.length <= 12;
  const [wants, want] = use3d(), [broken, breaks] = useState(false), solid = wants === true && !broken;
  const [query, search] = useState("");
  const [filter, choose] = useState("all");
  const shown = rooms.filter((r) => r.room.toLowerCase().includes(query.trim().toLowerCase())
    && (filter === "all" || r.state === filter || (filter === "issues" && (r.state === "warn" || r.state === "bad"))));
  const floors = byFloor(shown, (r) => r.room), order = [...floors.filter((f) => f.floor !== null).reverse(), ...floors.filter((f) => f.floor === null)];
  const storeys = (list: typeof floors) => [...list.filter((f) => f.floor !== null), ...list.filter((f) => f.floor === null)].map((f) => ({ rooms: f.rooms.map((r) => r.room) })), visible = new Set(shown.map((r) => r.room)), time = new Date(at ?? Date.now());
  return <section className="bd op-rooms" aria-label="Every room" data-detail={(detailed && !solid) || undefined} data-solid={solid || undefined} data-past={past ? "" : undefined}>
    <header><h2>{past ? "Rooms at " + past : "Room status"}</h2>
      <div className="op-filter">
        <label><Search size={15} aria-hidden /><input type="search" aria-label="Find room" placeholder="Find room" value={query} onChange={(e) => search(e.target.value)} /></label>
        <select aria-label="Room status" value={filter} onChange={(e) => choose(e.target.value)}>
          <option value="all">All rooms ({rooms.length})</option>
          <option value="issues">Needs attention</option>
          {KEY.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
      </div>
      {!!rooms.length && !broken && wants !== null && <button type="button" className="bd-mode" aria-pressed={solid} onClick={() => want(!solid)}>3D view</button>}
      {!!rooms.length && !solid && <button type="button" className="bd-mode" aria-pressed={detailed} onClick={() => expand(!detailed)}>Room details</button>}
    </header>
    {(!detailed || solid) && <ul className="op-key" aria-label="Room status colours">{KEY.filter(([k]) => !past || k !== "cast" && k !== "warn").map(([k, name]) => <li key={k}><i className="bd-key" data-state={k} aria-hidden />{name}</li>)}</ul>}
    {!shown.length && <div className="op-no-rooms" role="status">No matching rooms
      <button type="button" className="bd-mode" onClick={() => { search(""); choose("all"); }}>Clear filters</button></div>}
    {solid ? <Hotel3d floors={storeys(byFloor(rooms, (r) => r.room))} hour={time.getHours() + time.getMinutes() / 60} open={open} lost={() => breaks(true)}
      rooms={rooms.map((r) => ({ ...r, dim: !visible.has(r.room) || (!!lit && !lit.has(r.room)) }))} /> :
    <div className="bd-floors" data-small={detailed && rooms.length <= 12 || undefined}>{order.map((f) => { const bad = f.rooms.filter((r) => r.state === "bad").length; return <div className="bd-floor" key={f.label}><h3>{f.label}{bad > 0 && <small>{bad === f.rooms.length ? `All ${bad}` : bad} down</small>}</h3>
      <div className="bd-rooms">{f.rooms.map((r) => { const Shape = SHAPE[r.state]; return <button key={r.room} type="button" data-state={r.state} data-dim={(lit && !lit.has(r.room)) || undefined} title={r.room + ": " + r.text} aria-label={`Room ${r.room}: ${r.text}`} onClick={() => open(r.room)}><b>{detailed && "Room "}{r.room}</b>{detailed && <span>{r.text}</span>}{Shape ? <Shape size={10} strokeWidth={3} aria-hidden /> : <i className="op-dot" aria-hidden />}</button>; })}</div></div>; })}</div>}
    {found && (found.lines || !!found.equipment?.length) && <footer className="bd-plant" aria-label="Internet and network equipment">
      {found.lines && !past && found.lines.map((l) => <Link className="bd-link" key={l.id} href="/network/lines"><Mark state={({ up: "ok", slow: "warn", down: "bad", unknown: "none" } as const)[l.state]} /><span>{l.name}<small>{l.state === "down" ? "Down" : l.ms === null ? "No reading" : Math.round(l.ms) + " ms"}</small></span></Link>)}
      {found.equipment?.map((e) => { const up = past ? gear?.get(e.id) ?? null : e.status === "online" ? true : e.status === "offline" ? false : null; return <Link className="bd-link" key={e.id} href={"/network/equipment?id=" + encodeURIComponent(e.id)}><Mark state={up === null ? "none" : up ? "ok" : "bad"} /><span>{e.name}<small>{up === null ? "Not checked" : up ? "Answers" : "No answer"}</small></span></Link>; })}</footer>}
  </section>;
}
