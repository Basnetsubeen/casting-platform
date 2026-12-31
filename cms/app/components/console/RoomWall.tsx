"use client";

import type { ReactNode } from "react";
import { byFloor, storeys } from "../../lib/rooms";
import { Hotel3d, useSolid, type Place } from "../scene/View";
import { usePlace } from "./bits";

export type WallState = "on" | "ok" | "warn" | "bad" | "none";
export type WallRoom = { id: string; room: string; detail?: string; state: WallState; text: string };
const WORST: WallState[] = ["bad", "warn", "none", "on", "ok"];

/** Every room on one screen, by floor, or as the hotel in 3D. The text always says what the colour means. `names` says it for the picture. `all` keeps the building whole while a filter hides rooms. `plain` replaces the plain list. */
export default function RoomWall({ rooms, all, names, open, empty, plain, place }: { rooms: WallRoom[]; all?: WallRoom[]; names: Partial<Record<WallState, string>>; open: (id: string) => void; empty: string; plain?: ReactNode; /** The hub passes the hotel's place. A hotel's own console looks it up. */ place?: Place | null }) {
  const { solid, lost, button } = useSolid(), here = usePlace(place);
  if (!(all ?? rooms).length || (!rooms.length && !solid)) return <div className="empty">{empty}</div>;
  // A room with two devices shows the one that needs you most.
  const windows = new Map<string, WallRoom>(), shown = new Set(rooms.map((r) => r.room));
  for (const r of [...(all ?? []), ...rooms]) { const old = windows.get(r.room); if (!old || (r.id !== old.id && WORST.indexOf(r.state) < WORST.indexOf(old.state))) windows.set(r.room, r); }
  return <div>
    <div className="wall-top">{solid && <ul>{(Object.entries(names) as [WallState, string][]).map(([k, name]) => <li key={k}><i data-state={k} aria-hidden />{name}</li>)}</ul>}{button}</div>
    {solid ? <div className="wall-3d"><Hotel3d floors={storeys([...windows.keys()])} place={here} lost={lost} open={(room) => open(windows.get(room)!.id)}
      rooms={[...windows.values()].map((r) => ({ room: r.room, state: r.state === "on" ? "cast" : r.state, text: r.text, dim: !shown.has(r.room) }))} /></div>
    : plain !== undefined ? plain : byFloor(rooms, (r) => r.room).map((f) => { const busy = f.rooms.filter((r) => r.state === "on").length; return <div className="wall-floor" key={f.label}><h3>{f.label}<small>{busy ? `${busy} of ${f.rooms.length} casting` : f.rooms.length + (f.rooms.length === 1 ? " room" : " rooms")}</small></h3>
      <div className="wall-rooms">{f.rooms.map((r) => <button key={r.id} type="button" className="wall-room" data-state={r.state} title={r.room + ": " + r.text} onClick={() => open(r.id)}><b>{r.room}</b>{r.detail && <small>{r.detail}</small>}<span>{r.text}</span></button>)}</div></div>; })}</div>;
}
