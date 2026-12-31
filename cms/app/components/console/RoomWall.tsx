"use client";

import { byFloor } from "../../lib/rooms";

export type WallState = "on" | "ok" | "warn" | "bad" | "none";
export type WallRoom = { id: string; room: string; detail?: string; state: WallState; text: string };

/** Every room on one screen, by floor. The text always says what the colour means. */
export default function RoomWall({ rooms, open, empty }: { rooms: WallRoom[]; open: (id: string) => void; empty: string }) {
  if (!rooms.length) return <div className="empty">{empty}</div>;
  return <div>{byFloor(rooms, (r) => r.room).map((f) => { const busy = f.rooms.filter((r) => r.state === "on").length; return <div className="wall-floor" key={f.label}><h3>{f.label}<small>{busy ? `${busy} of ${f.rooms.length} casting` : f.rooms.length + (f.rooms.length === 1 ? " room" : " rooms")}</small></h3>
    <div className="wall-rooms">{f.rooms.map((r) => <button key={r.id} type="button" className="wall-room" data-state={r.state} title={r.room + ": " + r.text} onClick={() => open(r.id)}><b>{r.room}</b>{r.detail && <small>{r.detail}</small>}<span>{r.text}</span></button>)}</div></div>; })}</div>;
}
