"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { useAct } from "../../hooks/useAct";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { Panel, Pick, Table, Text } from "../gateway/kit";
import Said from "../Said";
import { when } from "../wifi/shared";

type Slot = { id: string; title: string; startsAt: string; endsAt: string } | null;
export type MeetingRoom = { id: string; roomNumber: string; chromecastIp: string; isActive: boolean; phones: number; on: Slot; next: Slot };
type Room = { id: string; roomNumber: string; meeting: boolean };

/** Casting → Meeting rooms: screens people can cast to only during an event. */
export default function MeetingRooms() {
  const { token } = useCmsAuth(), { act, busy, version, said, clear } = useAct();
  const rooms = usePoll<MeetingRoom[]>("/api/meeting-rooms?v=" + version, 15_000), [all, setAll] = useState<Room[]>([]);
  const [add, setAdd] = useState<{ id: string; name: string; ip: string } | null>(null), [site, setSite] = useState("");
  useEffect(() => { if (token && add) api<Room[]>(token, "/api/rooms").then(setAll, () => {}); }, [token, add]);
  useEffect(() => setSite(process.env.NEXT_PUBLIC_TV_APP_URL ?? window.location.protocol + "//" + window.location.hostname + ":5173"), []);
  const save = async () => {
    const { id, name, ip } = add!, known = all.find((r) => r.id === id)?.roomNumber, room = known ?? name.trim();
    // A room that was made but couldn't be marked is in the list the next time, so trying again is safe.
    if (!known && !all.some((r) => r.roomNumber === room) && !(await act("POST", "/api/rooms", { roomNumber: room, chromecastIp: ip.trim() }))) return;
    if (await act("PUT", "/api/meeting-rooms/" + encodeURIComponent(room), { meeting: true }, `${room} is a meeting room.`)) setAdd(null);
  };
  const remove = (r: MeetingRoom) => confirm(`Stop using ${r.roomNumber} as a meeting room?${r.phones ? ` ${r.phones} ${r.phones === 1 ? "phone loses" : "phones lose"} the screen now.` : ""} It becomes an ordinary room, where anyone who sees its code can cast.`)
    && void act("PUT", "/api/meeting-rooms/" + encodeURIComponent(r.roomNumber), { meeting: false }, `${r.roomNumber} is an ordinary room again.`);
  return <>
    {!add && <Said said={said} />}
    <Panel title="Meeting rooms" note={<>Phones can pair from ten minutes before an event until it ends. Then every phone is disconnected and the screen is cleared. Choose the rooms when you add an <Link href="/gateway/events">event</Link>.</>}
      action={<button type="button" className="btn btn-primary btn-sm" onClick={() => { clear(); setAdd({ id: "", name: "", ip: "" }); }}><Plus size={15} /> Add meeting room</button>}>
      <Table head={["Room", "Now", "Next", "Phones", "Screen", ""]} empty={rooms === undefined ? "Loading…" : rooms === null ? "Meeting rooms can’t be read right now." : "No meeting rooms yet."}>
        {(rooms ?? []).map((r) => <tr key={r.id} style={{ cursor: "default" }}><td>{r.roomNumber}<small className="cx-hint mono">{r.chromecastIp}</small></td>
          <td className="eq-text"><span className={"status " + (r.on ? "status-online" : "")}>{r.on ? "In use" : "Free"}</span>{r.on && <small className="cx-hint">{r.on.title}, until {when(r.on.endsAt)}</small>}</td>
          <td className="eq-text">{r.next ? <>{r.next.title}<small className="cx-hint">{when(r.next.startsAt)}</small></> : "Nothing in the next day"}</td><td className="cx-num">{r.phones}</td>
          <td><a href={`${site}/?view=meeting&room=${encodeURIComponent(r.roomNumber)}`} target="_blank" rel="noreferrer">Open the screen</a></td>
          <td><button type="button" className="btn btn-sm" disabled={busy} aria-label={"Stop using " + r.roomNumber + " as a meeting room"} onClick={() => remove(r)}>Remove</button></td></tr>)}
      </Table>
      {!!rooms?.length && <p className="cx-hint cx-pad">Set the TV in each room to open its screen address. It shows what is on, what comes next and the code to cast.</p>}
    </Panel>
    {add && <Drawer title="Add meeting room" onClose={() => setAdd(null)}><Said said={said} />
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}><div className="form-grid">
        <Pick wide label="Room" value={add.id} none="A new room" options={all.filter((r) => !r.meeting).map((r) => [r.id, r.roomNumber])} onChange={(id) => setAdd({ ...add, id })} hint="A room with a guest checked in can’t be used." />
        {!add.id && <><Text label="Name, as guests know it" required value={add.name} placeholder="Boardroom" onChange={(name) => setAdd({ ...add, name })} />
          <Text label="Chromecast address" required mono value={add.ip} placeholder="10.30.0.40" onChange={(ip) => setAdd({ ...add, ip })} /></>}
      </div><div className="cx-actions"><span className="cx-grow" /><button type="button" className="btn" onClick={() => setAdd(null)}>Cancel</button><button className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : "Add"}</button></div></form>
    </Drawer>}
  </>;
}
