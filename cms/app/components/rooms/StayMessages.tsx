"use client";

import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { Open, Panel, Pick, Table, Text, Tick } from "../gateway/kit";
import Said from "../Said";
import OtherLanguages, { complete, type Words } from "./OtherLanguages";
import { clock } from "../../lib/local-time";

type Message = { id?: string; name: string; moment: "EVENING" | "BEFORE_LEAVING" | "LEAVING_DAY"; atMinute: number; title: string; body: string; isActive: boolean; words?: Words; sentThisWeek?: number };
const MOMENT: Record<Message["moment"], string> = { EVENING: "Every evening of the stay", BEFORE_LEAVING: "The day before they leave", LEAVING_DAY: "The day they leave" };
const IDEAS: Message[] = [
  { name: "Good night", moment: "EVENING", atMinute: 21 * 60, title: "Good night, {guest}", body: "Breakfast is from 7. You can set a wake-up call under Guest services. Sleep well.", isActive: true },
  { name: "Leaving tomorrow", moment: "BEFORE_LEAVING", atMinute: 18 * 60, title: "Your last evening with us", body: "Check-out is until 11 tomorrow. Would you like to stay longer or need a taxi? Tell us under Guest services.", isActive: true },
  { name: "Check-out morning", moment: "LEAVING_DAY", atMinute: 8 * 60, title: "Good morning, {guest}", body: "You can see your bill on this TV under Guest services. Thank you for staying with us.", isActive: true },
];

/** Rooms and devices → Messages → Automatic: what every guest is told at the same point of the stay. */
export default function StayMessages() {
  const { act, busy, version, said } = useAct();
  const rows = usePoll<Message[]>("/api/ops/stay-messages?v=" + version, 60_000), [one, setOne] = useState<Message | null>(null);
  const save = async () => { const { id, sentThisWeek: _, ...body } = one!; if (await act(id ? "PUT" : "POST", "/api/ops/stay-messages" + (id ? "/" + id : ""), body, "Saved.")) setOne(null); };
  const ideas = IDEAS.filter((i) => rows && !rows.some((r) => r.name === i.name));
  return <>
    {!one && <Said said={said} />}
    <Panel title="Automatic messages" note="Shown on the room’s TV until the guest presses OK. Each guest gets each one once a day at most." action={<button type="button" className="btn btn-sm" onClick={() => setOne({ name: "", moment: "EVENING", atMinute: 1260, title: "", body: "", isActive: true })}>Add message</button>}>
      <Table head={["Name", "When", "Title", "Sent this week", "State"]} empty={rows === null ? "Can’t be read right now." : rows ? "No automatic messages yet." : "Loading…"}>{(rows ?? []).map((r) => <tr key={r.id} className={r.isActive ? undefined : "cx-off"} onClick={() => setOne(r)}>
        <td><Open onClick={() => setOne(r)}>{r.name}</Open></td><td>{MOMENT[r.moment]}, {clock(r.atMinute)}</td><td style={{ whiteSpace: "normal" }}>{r.title}</td><td className="cx-num">{r.sentThisWeek}</td><td><span className={"status " + (r.isActive ? "status-online" : "")}>{r.isActive ? "On" : "Off"}</span></td></tr>)}</Table>
      {ideas.length > 0 && <div className="cx-pad cx-buttons"><span className="cx-hint">Start from:</span>{ideas.map((i) => <button key={i.name} type="button" className="btn btn-sm" onClick={() => setOne(i)}>{i.name}</button>)}</div>}</Panel>
    {one && <Drawer title={one.id ? "Edit message" : "New message"} onClose={() => setOne(null)}><Said said={said} /><div className="form-grid">
      <Text label="Name" wide value={one.name} onChange={(name) => setOne({ ...one, name: name.slice(0, 60) })} placeholder="Good night" />
      <Pick label="When" value={one.moment} onChange={(m) => setOne({ ...one, moment: m as Message["moment"] })} options={Object.entries(MOMENT)} hint={one.moment === "EVENING" ? "Not on the evening of the day they leave." : "Only guests whose departure date is known."} />
      <label className="field"><span>Time</span><input className="input" type="time" required value={clock(one.atMinute)} onChange={(e) => { const [h, m] = e.target.value.split(":").map(Number); setOne({ ...one, atMinute: (h || 0) * 60 + (m || 0) }); }} /></label>
      <Text label="Title" wide value={one.title} onChange={(title) => setOne({ ...one, title: title.slice(0, 60) })} />
      <label className="field span-2"><span>Message</span><textarea className="input" rows={4} maxLength={500} value={one.body} onChange={(e) => setOne({ ...one, body: e.target.value })} /><small className="cx-hint">{"{guest} becomes the guest’s name and {room} the room number."}</small></label>
      <OtherLanguages value={one.words} onChange={(words) => setOne({ ...one, words })} />
      <Tick label="Send this message" checked={one.isActive} onChange={(isActive) => setOne({ ...one, isActive })} /></div>
      <div className="cx-actions">{one.id && <button type="button" className="btn btn-danger" disabled={busy} onClick={async () => { if (confirm(`Delete “${one.name}”?`) && await act("DELETE", "/api/ops/stay-messages/" + one.id, undefined, "Deleted.")) setOne(null); }}>Delete</button>}<span className="cx-grow" />
        <button type="button" className="btn btn-primary" disabled={busy || !one.name.trim() || !one.title.trim() || !one.body.trim() || !complete(one.words)} onClick={() => void save()}>Save</button></div></Drawer>}
  </>;
}
