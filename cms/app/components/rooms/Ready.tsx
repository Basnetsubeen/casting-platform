"use client";

import Link from "next/link";
import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import Drawer from "../Drawer";
import Said from "../Said";
import { usePoll } from "../console/bits";
import RoomWall, { type WallState } from "../console/RoomWall";
import { Open, Panel, Table } from "../gateway/kit";

/** Mirrors backend/src/room-ready.ts. */
type State = "ready" | "not-ready" | "unchecked" | "guest" | "nothing";
type Room = { room: string; left: number | null; state: State; say: string; steps: { id: string; ok: boolean | null; say: string }[]; tests: string[] };
const LOOK: Record<State, WallState> = { ready: "ok", "not-ready": "bad", unchecked: "warn", nothing: "none", guest: "none" };
const SHORT: Record<string, string> = { guest: "Signed in", screen: "Still playing", cast: "Casting", tv: "TV", ipad: "iPad", place: "Wrong room", jobs: "Open jobs" };
const STEP: Record<string, string> = { guest: "Last guest", screen: "Screen", cast: "Casting", tv: "TV", ipad: "iPad", place: "Devices", jobs: "Jobs" };
const ago = (at: number) => { const m = Math.max(1, Math.round((Date.now() - at) / 60_000)); return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const brief = (bad: Room["steps"]) => SHORT[bad[0].id] + (bad.length > 1 ? ` +${bad.length - 1}` : "");
const rooms = (n: number) => `${n.toLocaleString()} ${n === 1 ? "room" : "rooms"}`;

/** Rooms and devices → Ready for guests: what the next guest would find in every empty room. */
export default function Ready() {
  const { can } = useCmsAuth(), { act, busy, version, said } = useAct(), data = usePoll<{ on: boolean; rooms: Room[] }>("/api/ops/room-ready?v=" + version, 20_000), [open, setOpen] = useState<string | null>(null);
  if (!data) return <Panel title="Ready for guests"><div className="empty">{data === null ? <p role="alert">The rooms can’t be checked right now. The service for TVs and Chromecasts may be restarting.</p> : "Loading…"}</div></Panel>;
  const empty = data.rooms.filter((r) => r.state !== "guest"), of = (s: State) => empty.filter((r) => r.state === s), bad = of("not-ready"), one = data.rooms.find((r) => r.room === open);
  const judged = empty.length - of("nothing").length, short = (r: Room) => r.state === "ready" ? "Ready" : r.state === "nothing" ? "No devices" : r.state === "unchecked" ? "Not tested" : brief(r.steps.filter((x) => x.ok === false));
  return <>
    <Said said={said} />
    <Panel title={!empty.length ? "Every room has a guest" : `${of("ready").length} of ${rooms(judged)} ready for the next guest`}
      note={<>{bad.length ? `${rooms(bad.length)} would give the next guest a problem. ` : ""}{of("unchecked").length ? `${rooms(of("unchecked").length)} not tested since the last guest. ` : ""}{data.rooms.length - empty.length} with a guest now.</>}
      action={can("devices.manage") && <button type="button" role="switch" aria-checked={data.on} className={"btn btn-sm" + (data.on ? "" : " btn-primary")} disabled={busy} onClick={() => void act("PUT", "/api/ops/room-ready", { on: !data.on }, data.on ? "Rooms are only checked now." : "Rooms are got ready as soon as a guest leaves.")}>{data.on ? "Stop getting rooms ready" : "Get rooms ready automatically"}</button>}>
      <p className="cx-pad cx-hint">{data.on ? "When a guest leaves, the room signs them out, tests casting after five minutes and puts an Android TV back to sleep. LG and Samsung TVs may stay on after the test. What still fails after half an hour becomes a job for staff. Rooms that were already empty are covered by the timed tests under " : "Rooms are checked, but nothing is done about what is found. Turned on, each room is tested and tidied as soon as its guest leaves."}{data.on && <><Link href="/casting/quality">Quality and tests</Link>.</>}</p>
      <RoomWall names={{ ok: "Ready", warn: "Not tested", bad: "Not ready", none: "No devices" }} rooms={empty.map((r) => ({ id: r.room, room: r.room, state: LOOK[r.state], text: short(r) }))} open={setOpen} empty="No room is empty." />
    </Panel>
    {!!bad.length && <Panel title="Fix before the next guest"><Table head={["Room", "What the guest would find", "Last guest left"]} empty="">{bad.map((r) => <tr key={r.room} onClick={() => setOpen(r.room)}><td><Open onClick={() => setOpen(r.room)}>{r.room}</Open></td>
      <td className="eq-text">{r.steps.filter((x) => x.ok === false).map((x) => x.say).join(". ")}</td><td>{r.left ? ago(r.left) : "—"}</td></tr>)}</Table></Panel>}
    {one && <Drawer title={"Room " + one.room} onClose={() => setOpen(null)}>
      <p style={{ marginTop: 0 }}>{one.say}.{one.left ? ` The last guest left ${ago(one.left)}.` : ""}</p>
      {!!one.steps.length && <ol className="checks">{one.steps.map((x) => <li key={x.id} className={"check" + (x.ok === null ? "" : x.ok ? " check-ok" : " check-fail")}><span className="check-mark" aria-hidden>{x.ok === null ? "–" : x.ok ? "✓" : "✕"}</span>
        <span><strong>{STEP[x.id]}</strong><span className="visually-hidden"> {x.ok === null ? "Not known" : x.ok ? "Fine" : "Problem"}</span></span><span className="check-detail">{x.say}.</span></li>)}</ol>}
      <div className="cx-buttons" style={{ marginTop: 16 }}>
        {can("devices.control") && one.tests.map((id) => <button key={id} type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void act("POST", "/api/dm/casting/test/" + encodeURIComponent(id), {}, "Tested. The result is on this page.")}>{busy ? "Testing…" : "Test casting now"}</button>)}
        <Link className="btn btn-sm" href={"/casting/troubleshoot?room=" + encodeURIComponent(one.room)}>Check casting</Link>
        <Link className="btn btn-sm" href={"/iptv/troubleshoot?room=" + encodeURIComponent(one.room)}>Check TV</Link>
        {can("system.view") && <Link className="btn btn-sm" href={"/rooms/board?room=" + encodeURIComponent(one.room)}>Open on the room board</Link>}</div>
    </Drawer>}
  </>;
}
