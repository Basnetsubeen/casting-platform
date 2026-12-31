"use client";

import Link from "next/link";
import { useState } from "react";
import { Plus } from "lucide-react";
import { useAct } from "../../hooks/useAct";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { Open, Panel, Pick, Table, Text, Tick } from "../gateway/kit";
import Said from "../Said";

type Settings = { on: boolean; system: "3cx" | "8x8" | "other"; name: string; link: string | null; calls: "internal" | "national" | "international"; note: string; numbers: { label: string; number: string }[] };
type Row = { room: string; occupied: boolean; number: string | null; own: "none" | "ready" | "renew" };
const SYSTEMS: [string, string][] = [["3cx", "3CX"], ["8x8", "8x8"], ["other", "Another system"]];
const CALLS: [string, string][] = [["internal", "Inside the hotel"], ["national", "Also in this country"], ["international", "Also to other countries"]];
const OWN: Record<Row["own"], string> = { none: "Hotel’s link", ready: "Own code on the TV", renew: "Used by an earlier guest" };

/** Rooms and devices, Phone calls: guests call from their own phone through the hotel's phone system. */
export default function Phones() {
  const { can } = useCmsAuth(), manage = can("config.manage"), { act, busy, version, said, clear } = useAct();
  const data = usePoll<{ settings: Settings; rooms: Row[] }>("/api/phones?v=" + version, 30_000);
  const [draft, edit] = useState<Settings>(), [room, open] = useState<Row>(), [number, setNumber] = useState(""), [link, setLink] = useState("");
  if (!data) return <section className="panel"><div className="empty" role={data === null ? "alert" : undefined}>{data === null ? "Phone calls can’t be read right now." : "Loading…"}</div></section>;
  const saved = data.settings, renew = data.rooms.filter((r) => r.own === "renew"), system = SYSTEMS.find(([id]) => id === saved.system)![1];
  const set = (patch: Partial<Settings>) => edit((d) => d && { ...d, ...patch }), line = (i: number, patch: object) => set({ numbers: draft!.numbers.map((n, j) => (j === i ? { ...n, ...patch } : n)) });
  const show = (r: Row) => { clear(); setNumber(r.number ?? ""); setLink(""); open(r); };
  const put = async (own?: string | null) => { if (await act("PUT", "/api/phones/rooms/" + encodeURIComponent(room!.room), { number: number.trim() || null, ...(own !== undefined && { link: own }) }, `Room ${room!.room} is saved.`)) open(undefined); };
  return <>
    {!draft && !room && <Said said={said} />}
    <Panel title="Calls from the guest’s own phone" note={<>The TV shows a code. The guest scans it and calls through your phone system. Add a <b>Phone calls</b> tile to a <Link href="/iptv/classes">TV class</Link> to show it.</>}
      action={manage && <button type="button" className="btn btn-sm" onClick={() => { clear(); edit(saved); }}>Settings</button>}>
      <dl className="facts" style={{ padding: "14px 16px" }}><dt>On the TVs</dt><dd>{saved.on ? "On" : "Off"}</dd><dt>Phone system</dt><dd>{saved.system === "other" ? saved.name || "Another system" : system}</dd>
        <dt>Hotel’s link</dt><dd>{saved.link ? "Set" : "Not set"}</dd><dt>Guests are told they can call</dt><dd>{CALLS.find(([id]) => id === saved.calls)![1]}</dd></dl>
    </Panel>
    {!!renew.length && <p className="cx-warn" role="status">{renew.length === 1 ? `Room ${renew[0].room} had a code of its own` : `${renew.length} rooms had codes of their own`} for a guest who has left. The TV no longer shows it, but that guest’s phone may still be signed in: sign it out in your phone system, then remove the code here or set a new one.</p>}
    <Panel title="Rooms" note="Optional. Give a room its extension, and a code that signs the guest’s phone in as that room.">
      <Table head={["Room", "Guest", "Extension", "Code on the TV"]} empty="No rooms yet.">{data.rooms.map((r) => <tr key={r.room} onClick={() => show(r)}><td><Open onClick={() => show(r)}>{r.room}</Open></td><td>{r.occupied ? "Staying" : "Empty"}</td><td className="cx-num">{r.number ?? ""}</td>
        <td><span className={"status " + (r.own === "renew" ? "status-degraded" : r.own === "ready" ? "status-online" : "")}>{OWN[r.own]}</span></td></tr>)}</Table></Panel>

    {room && <Drawer title={"Room " + room.room} onClose={() => open(undefined)}><Said said={said} />
      <form onSubmit={(e) => { e.preventDefault(); void put(link.trim() || undefined); }}><div className="form-grid">
        <Text label="Extension" value={number} onChange={setNumber} placeholder="1201" hint="The TV shows it, so other rooms can call this one." />
        <Text wide mono label="The room’s own code" value={link} onChange={setLink} placeholder={room.own === "none" ? "https://" : "Leave empty to keep the one that is set"}
          hint={room.occupied ? "The link inside the set-up code your phone system makes for this extension. It can sign a phone in, so it is never shown here again. It ends on the TV at check-out." : "Check the guest in first: a code belongs to one stay."} /></div>
        <div className="cx-actions">{room.own !== "none" && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void put(null)}>Remove the code</button>}<span className="cx-grow" /><button className="btn btn-primary" disabled={busy || (!!link.trim() && !room.occupied)}>Save</button></div></form></Drawer>}

    {draft && <Drawer title="Phone call settings" onClose={() => edit(undefined)}><Said said={said} />
      <form onSubmit={(e) => { e.preventDefault(); void act("PUT", "/api/phones", { ...draft, link: draft.link?.trim() || null }, "Saved. The TVs follow within a minute.").then((ok) => ok && edit(undefined)); }}>
        <Tick label="Show phone calls on the TVs and iPads" checked={draft.on} onChange={(on) => set({ on })} />
        <div className="form-grid" style={{ marginTop: 16 }}>
          <Pick label="Phone system" value={draft.system} options={SYSTEMS} onChange={(v) => set({ system: v as Settings["system"] })} />
          {draft.system === "other" && <Text label="Name of its app" value={draft.name} onChange={(name) => set({ name: name.slice(0, 40) })} />}
          <Text wide mono label="Link for every room" value={draft.link ?? ""} onChange={(v) => set({ link: v })} placeholder="https://" hint={draft.system === "3cx" ? "In 3CX, a call link of an extension, queue or ring group, such as reception. It opens in the phone’s browser." : draft.system === "8x8" ? "A page of your 8x8 account that guests can call from. 8x8’s own app asks for an account, so guests can’t sign in with a code alone." : "A call page, sip:reception@example.com or tel:+61255501234."} />
          <Pick label="Guests can call" value={draft.calls} options={CALLS} onChange={(v) => set({ calls: v as Settings["calls"] })} hint="Only what the TV says. Your phone system decides what is allowed, so set its call limits too." />
          <Text wide label="Note about prices" value={draft.note} onChange={(v) => set({ note: v.slice(0, 200) })} hint="Such as “Calls abroad cost 1.20 a minute and go on the room bill.” Shown as you write it." />
        </div>
        <h3 style={{ margin: "20px 0 8px" }}>Numbers on the TV</h3>
        {draft.numbers.map((n, i) => <div key={i} className="form-grid" style={{ gridTemplateColumns: "1fr 1fr auto", alignItems: "end", marginBottom: 8 }}><Text label="Name" value={n.label} onChange={(v) => line(i, { label: v.slice(0, 30) })} placeholder="Reception" />
          <Text label="Number" value={n.number} onChange={(v) => line(i, { number: v })} placeholder="9" /><button type="button" className="btn btn-sm" aria-label={`Remove ${n.label || "number " + (i + 1)}`} onClick={() => set({ numbers: draft.numbers.filter((_, j) => j !== i) })}>Remove</button></div>)}
        {draft.numbers.length < 8 && <button type="button" className="btn btn-sm" onClick={() => set({ numbers: [...draft.numbers, { label: "", number: "" }] })}><Plus size={15} aria-hidden /> Add number</button>}
        <div className="cx-actions"><span className="cx-grow" /><button className="btn btn-primary" disabled={busy}>Save</button></div></form></Drawer>}
  </>;
}
