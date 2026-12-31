"use client";

import { localTime as time } from "../../lib/local-time";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { inTrouble, usePoll } from "../console/bits";
import RoomWall, { type WallRoom } from "../console/RoomWall";
import { StatusLabel } from "../DevicesWorkspace";
import Drawer from "../Drawer";
import { Panel } from "../gateway/kit";
import type { Device } from "../../hooks/useDeviceManager";
import { byFloor } from "../../lib/rooms";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import s from "./rooms.module.css";

type Seen = { lastSeen: string | null };
type Room = { room: string; occupied: boolean; leaves: string | null; privacy: boolean; tablet: Seen | null; tvs: Seen[]; casting: number; requests: number; orders: number; late: boolean; unread: number; wakeUp: string | null };
type Tone = "bad" | "warn" | undefined;
const FILTERS = { all: "All rooms", occupied: "Occupied", trouble: "Needs attention", casting: "Casting", asking: "Waiting for staff" } as const;
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : one + "s"}`;
/** iPads check in every few seconds, so ten quiet minutes means it is off or out of reach. */
const quiet = (x: Seen) => !x.lastSeen || Date.now() - Date.parse(x.lastSeen) > 600_000;

/** What to say about a room, most urgent first. A switched-off TV is normal, so it is said but never raised. */
export function facts(r: Room, devices: Device[]): { tone: Tone; lines: string[] } {
  const bad: string[] = [], warn: string[] = [], plain: string[] = [];
  if (r.orders) (r.late ? bad : warn).push(plural(r.orders, "order") + (r.late ? ", late" : ""));
  if (r.requests) warn.push(plural(r.requests, "request"));
  for (const d of devices) {
    const what = d.kind === "tv" ? "TV" : "Chromecast";
    if (d.state.status === "degraded") warn.push(what + " has a problem");
    else if (d.state.status === "offline") (d.kind === "tv" ? plain : warn).push(what + (d.kind === "tv" ? " off" : " offline"));
  }
  if (r.tablet && quiet(r.tablet)) warn.push("iPad offline");
  if (r.casting) plain.push(plural(r.casting, "phone") + " casting");
  if (r.privacy) plain.push("Do not disturb");
  if (r.wakeUp) plain.push("Wake-up " + time(r.wakeUp));
  if (r.unread) plain.push(plural(r.unread, "message") + " unread");
  return { tone: bad.length ? "bad" : warn.length ? "warn" : undefined, lines: [...bad, ...warn, ...plain] };
}

/** Rooms and devices → Room board: every room on one screen. */
export default function Board() {
  const { can } = useCmsAuth();
  const rooms = usePoll<Room[]>("/api/ops/room-board", 15_000), devices = usePoll<Device[]>("/api/dm/devices", 30_000);
  const [show, setShow] = useState<keyof typeof FILTERS>("all"), [find, setFind] = useState(""), [open, setOpen] = useState<string | null>(useSearchParams().get("room"));
  if (!rooms) return <section className="panel"><div className="empty" role={rooms === null ? "alert" : undefined}>{rooms === null ? "Rooms can’t be read right now." : "Loading…"}</div></section>;
  const inRoom = new Map<string, Device[]>();
  for (const d of devices ?? []) if (d.roomNumber) inRoom.set(d.roomNumber, [...(inRoom.get(d.roomNumber) ?? []), d]);
  const all = rooms.map((r) => { const mine = inRoom.get(r.room) ?? []; return { ...r, devices: mine, ...facts(r, mine) }; });
  type Row = (typeof all)[number];
  const keep: Record<keyof typeof FILTERS, (r: Row) => boolean> = { all: () => true, occupied: (r) => r.occupied, trouble: (r) => !!r.tone, casting: (r) => r.casting > 0, asking: (r) => r.orders + r.requests > 0 };
  const shown = all.filter((r) => keep[show](r) && (!find.trim() || r.room.toLowerCase().includes(find.trim().toLowerCase())));
  const one = all.find((r) => r.room === open);
  // Without the devices nobody knows whether a quiet room is fine.
  const onWall = (r: Row): WallRoom => ({ id: r.room, room: r.room, state: r.tone ?? (r.casting ? "on" : devices ? "ok" : "none"), text: [r.occupied ? "Occupied" : "Vacant", ...r.lines.slice(0, 3)].join(", ") });
  return <>
    {devices === null && <p className="notice notice-error" role="alert">TVs and Chromecasts can’t be read right now, so this shows only what the rooms themselves report.</p>}
    <Panel title={plural(all.length, "room")} note={`${all.filter((r) => r.occupied).length} occupied. Updates by itself.`} action={<input className="input" type="search" aria-label="Find a room" placeholder="Find a room" value={find} onChange={(e) => setFind(e.target.value)} />}>
      <div className={"cx-pad " + s.filters} role="group" aria-label="Show">{(Object.keys(FILTERS) as (keyof typeof FILTERS)[]).map((k) =>
        <button key={k} type="button" className={"btn btn-sm" + (show === k ? " btn-primary" : "")} aria-pressed={show === k} onClick={() => setShow(k)}>{FILTERS[k]} ({all.filter(keep[k]).length})</button>)}</div>
      {!shown.length && <div className="empty">{all.length ? "No room matches." : "No rooms yet. Add them under Guests and rooms."}</div>}
      {!!all.length && <RoomWall names={{ on: "Casting", ok: "Nothing waiting", warn: "Needs attention", bad: "Late order", none: "Not known" }} all={all.map(onWall)} rooms={shown.map(onWall)} open={setOpen} empty="" plain={byFloor(shown, (r) => r.room).map((f) => <div className={s.floor} key={f.label}><h3>{f.label}</h3><div className={s.grid}>{f.rooms.map((r) =>
        <button type="button" key={r.room} className={s.room} data-tone={r.tone} onClick={() => setOpen(r.room)}>
          <span className={s.head}><strong>{r.room}</strong><span>{r.occupied ? "Occupied" : "Vacant"}</span></span>
          <ul className={s.facts}>{r.lines.slice(0, 3).map((l) => <li key={l}>{l}</li>)}{r.lines.length > 3 && <li>{r.lines.length - 3} more</li>}</ul>
        </button>)}</div></div>)} />}
    </Panel>
    {one && <Drawer title={"Room " + one.room} onClose={() => setOpen(null)}>
      <p style={{ marginTop: 0 }}>{one.occupied ? "Occupied" + (one.leaves ? ", leaves " + new Date(one.leaves).toLocaleDateString([], { dateStyle: "medium" }) : "") : "Vacant"}.</p>
      {one.lines.length > 0 && <ul className={s.plain}>{one.lines.map((l) => <li key={l}>{l}</li>)}</ul>}
      <div className="table-wrap"><table className="dtable"><thead><tr><th>Device</th><th>Status</th></tr></thead><tbody>
        {one.devices.map((d) => <tr key={d.id} style={{ cursor: "default" }}><td><Link className="cx-open" href={"/rooms/devices?device=" + encodeURIComponent(d.id)}>{d.name}</Link></td><td><StatusLabel status={d.state.status} /></td></tr>)}
        {one.tablet && <tr style={{ cursor: "default" }}><td>iPad</td><td><StatusLabel status={quiet(one.tablet) ? "offline" : "online"} /></td></tr>}
        {!one.devices.length && !one.tablet && <tr style={{ cursor: "default" }}><td colSpan={2}>No devices in this room.</td></tr>}</tbody></table></div>
      <div className="cx-buttons" style={{ marginTop: 16 }}>
        {can("system.view") && <Link className="btn btn-sm btn-primary" href={"/rooms/troubleshoot?room=" + encodeURIComponent(one.room)}>Guest troubleshooting ↗</Link>}
        <Link className="btn btn-sm" href={"/casting/troubleshoot?room=" + encodeURIComponent(one.room)}>Check casting</Link>
        <Link className="btn btn-sm" href={"/iptv/troubleshoot?room=" + encodeURIComponent(one.room)}>Check TV</Link>
        {can("guests.manage") && <><Link className="btn btn-sm" href="/rooms/orders">Orders</Link><Link className="btn btn-sm" href={"/rooms/messages?room=" + encodeURIComponent(one.room)}>Message guest</Link></>}
      </div>
      {one.devices.some(inTrouble) && <p className="cx-hint">Start with the check for the device that has the problem. It names the next step.</p>}
    </Drawer>}
  </>;
}
