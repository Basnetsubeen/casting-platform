"use client";

import { Play, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import type { Found } from "../../lib/live";
import { byFloor } from "../../lib/rooms";
import { Mark } from "./Live";

export type Window = { room: string; state: "cast" | "ok" | "warn" | "bad" | "none"; text: string };
const SHAPE = { cast: Play, ok: null, warn: TriangleAlert, bad: X, none: null };
const KEY: [Window["state"], string][] = [["cast", "Casting"], ["ok", "Ready"], ["warn", "Fails a check"], ["bad", "No answer"], ["none", "Not checked"]];

/** The hotel as a building: a window for each room, the top floor first, and what feeds them at the bottom. */
export default function Building({ rooms, found, lit, past, gear, open }: { rooms: Window[]; found: Found | null | undefined; /** Only these rooms stand out. */ lit: Set<string> | null; past: string | null; /** Equipment that answered at that moment. */ gear?: Map<string, boolean | null>; open: (room: string) => void }) {
  const floors = byFloor(rooms, (r) => r.room), order = [...floors.filter((f) => f.floor !== null).reverse(), ...floors.filter((f) => f.floor === null)];
  return <section className="bd" aria-label="Every room" data-past={past ? "" : undefined}>
    <header><h2>{past ? "The building at " + past : "The building now"}</h2><ul aria-label="What the windows mean">{KEY.filter(([k]) => !past || k !== "cast" && k !== "warn").map(([k, name]) => { const Shape = SHAPE[k]; return <li key={k}><i className="bd-key" data-state={k}>{Shape && <Shape size={9} strokeWidth={3} aria-hidden />}</i>{name}</li>; })}</ul></header>
    <div className="bd-floors">{order.map((f) => { const bad = f.rooms.filter((r) => r.state === "bad").length; return <div className="bd-floor" key={f.label}><h3>{f.label}{bad > 0 && <small>{bad === f.rooms.length ? `All ${bad}` : bad} down</small>}</h3>
      <div className="bd-rooms">{f.rooms.map((r) => { const Shape = SHAPE[r.state]; return <button key={r.room} type="button" data-state={r.state} data-dim={(lit && !lit.has(r.room)) || undefined} title={r.room + ": " + r.text} aria-label={`Room ${r.room}: ${r.text}`} onClick={() => open(r.room)}><b>{r.room}</b>{Shape && <Shape size={10} strokeWidth={3} aria-hidden />}</button>; })}</div></div>; })}</div>
    {found && (found.lines || !!found.equipment?.length) && <footer className="bd-plant" aria-label="Internet and network equipment">
      {found.lines && !past && found.lines.map((l) => <Link key={l.id} href="/network/lines"><Mark state={({ up: "ok", slow: "warn", down: "bad", unknown: "none" } as const)[l.state]} /><span>{l.name}<small>{l.state === "down" ? "Down" : l.ms === null ? "No reading" : Math.round(l.ms) + " ms"}</small></span></Link>)}
      {found.equipment?.map((e) => { const up = past ? gear?.get(e.id) ?? null : e.status === "online" ? true : e.status === "offline" ? false : null; return <Link key={e.id} href={"/network/equipment?id=" + encodeURIComponent(e.id)}><Mark state={up === null ? "none" : up ? "ok" : "bad"} /><span>{e.name}<small>{up === null ? "Not checked" : up ? "Answers" : "No answer"}</small></span></Link>; })}</footer>}
  </section>;
}
