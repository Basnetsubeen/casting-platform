"use client";

import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { newId } from "../iptv/headend-data";
import { Open, Panel, Pick, Table, Text } from "../gateway/kit";
import Said from "../Said";
import s from "./rooms.module.css";

type Words = { language: string; title: string; body: string };
type Saved = { id: string; name: string; texts: Words[] };
type RoomRow = { room: string; screens: number; state?: "read" | "showing" | "lost" | "waiting" | "none" };
type State = { active: { id: string; kind: "emergency" | "drill"; texts: Words[]; rooms: string[] | null; startedAt: string; startedBy: string } | null; messages: Saved[]; panel: { messageId: string } | null; rooms: RoomRow[]; others: number };
const STATE: Record<NonNullable<RoomRow["state"]>, [string, string]> = {
  none: ["status-offline", "No paired TV or iPad"], waiting: ["status-offline", "Not shown yet"], lost: ["status-degraded", "Shown, then lost contact"], showing: ["status-online", "On screen now"], read: ["status-online", "Guest pressed OK"],
};
const ORDER = ["none", "waiting", "lost", "showing", "read"];
const many = (n: number, one: string) => `${n} ${n === 1 ? one : one + "s"}`;

/** Rooms and devices, Emergency message: one message over every hotel screen, and the rooms it has not reached. */
export default function Emergency() {
  const { can } = useCmsAuth(), manage = can("guests.manage"), { act, busy, version, said } = useAct();
  const now = usePoll<State>("/api/ops/emergency?v=" + version, 4000);
  const [choice, setChoice] = useState(""), [where, setWhere] = useState("all"), [rooms, setRooms] = useState<string[]>([]);
  const [asking, setAsking] = useState<"emergency" | "drill" | null>(null), [draft, setDraft] = useState<Saved | null>(null), [key, setKey] = useState("");
  if (!now) return <p className="empty">{now === null ? "This couldn’t be read. Trying again." : "Loading…"}</p>;
  const chosen = now.messages.find((m) => m.id === choice) ?? now.messages[0], target = where === "all" ? null : rooms, up = now.active;
  const begin = async () => { if (await act("POST", "/api/ops/emergency", { kind: asking, texts: chosen.texts, rooms: target }, "It is going to the screens now.")) setAsking(null); };
  const store = async (list: Saved[]) => { if (await act("PUT", "/api/ops/emergency/messages", { messages: list }, "Saved.")) setDraft(null); };
  const patch = (i: number, v: Partial<Words>) => setDraft((d) => d && { ...d, texts: d.texts.map((t, n) => (n === i ? { ...t, ...v } : t)) });
  const missing = now.rooms.filter((r) => r.state && ["none", "waiting", "lost"].includes(r.state));
  return <>
    {!asking && !draft && <Said said={said} />}
    {up ? <>
      <Panel title={up.kind === "drill" ? "A drill is on screens now" : "An emergency message is on screens now"} note={`Started by ${up.startedBy} at ${new Date(up.startedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} for ${up.rooms ? many(up.rooms.length, "room") : "every screen"}.${up.kind === "drill" ? " A drill ends by itself after 30 minutes." : " It stays until somebody ends it."}`}>
        <div className="cx-pad"><strong>{up.texts[0].title}</strong><p>{up.texts[0].body}</p>
          {manage && <div className="cx-actions"><button className="btn btn-primary" disabled={busy} onClick={() => void act("POST", "/api/ops/emergency/end", { allClear: true }, "Ended. Screens show “All clear” for five minutes.")}>End and show “All clear”</button>
            <button className="btn" disabled={busy} onClick={() => void act("POST", "/api/ops/emergency/end", { allClear: false }, "Ended.")}>End without a message</button></div>}</div>
      </Panel>
      <Panel title={missing.length ? `${many(missing.length, "room")} not reached` : "Every room was reached"} note={`Go to these rooms first. A TV that is switched off, or on another input, can’t show it, and nobody may be looking at a screen that does.${now.others ? ` ${many(now.others, "other screen")} without a paired room ${now.others === 1 ? "is" : "are"} also showing it.` : ""}`}>
        <Table head={["Room", "Message", "Paired screens"]} empty="No rooms.">
          {[...now.rooms].sort((a, b) => ORDER.indexOf(a.state!) - ORDER.indexOf(b.state!)).map((r) => { const [cls, text] = STATE[r.state!]; return <tr key={r.room} style={{ cursor: "default" }}><td>{r.room}</td><td><span className={"status " + cls}>{text}</span></td><td>{r.screens}</td></tr>; })}
        </Table>
      </Panel>
    </> : manage && chosen && <Panel title="Show a message on every TV" note="It replaces whatever is on, with sound, on room TVs, lobby screens and room iPads. Guests can’t close it.">
      <div className="cx-pad"><div className="form-grid">
        <Pick label="Message" value={chosen.id} options={now.messages.map((m) => [m.id, m.name])} onChange={setChoice} />
        <Pick label="Where" value={where} options={[["all", "Everywhere"], ["rooms", "Chosen rooms"]]} onChange={setWhere} /></div>
        {where === "rooms" && <fieldset className="cx-plain"><legend className="cx-hint">{many(rooms.length, "room")} chosen</legend><div className={s.pick}>{now.rooms.map((r) => <label key={r.room} className="cx-tick"><input type="checkbox" checked={rooms.includes(r.room)} onChange={(e) => setRooms(e.target.checked ? [...rooms, r.room] : rooms.filter((v) => v !== r.room))} /><span>{r.room}</span></label>)}</div></fieldset>}
        <p><strong>{chosen.texts[0].title}</strong><br />{chosen.texts[0].body}{chosen.texts.length > 1 && <small className="cx-hint">Also in {chosen.texts.slice(1).map((t) => t.language).join(", ")}</small>}</p>
        <div className="cx-actions"><button className="btn btn-danger" disabled={busy || (where === "rooms" && !rooms.length)} onClick={() => setAsking("emergency")}>Start emergency message</button>
          <button className="btn" disabled={busy || (where === "rooms" && !rooms.length)} onClick={() => setAsking("drill")}>Start a drill</button></div>
        <p className="cx-hint">This doesn’t replace the building’s alarm. Chromecasts keep playing on their own TV input until the guest changes it.</p></div>
    </Panel>}
    {!up && <Panel title="Saved messages" note="Have each language checked by somebody who speaks it." action={manage && <button className="btn" onClick={() => setDraft({ id: newId(), name: "", texts: [{ language: "English", title: "", body: "" }] })}>Add message</button>}>
      <Table head={["Name", "Heading", "Languages"]} empty="No messages yet.">
        {now.messages.map((m) => <tr key={m.id} onClick={() => manage && setDraft(m)}><td>{manage ? <Open onClick={() => setDraft(m)}>{m.name}</Open> : m.name}</td><td>{m.texts[0].title}</td><td>{m.texts.map((t) => t.language).join(", ")}</td></tr>)}
      </Table></Panel>}
    {!up && can("config.manage") && <Panel title="Fire panel" note="A relay on the building’s alarm panel can start the message by itself, everywhere, and end it when the alarm returns to normal.">
      <form className="cx-pad" onSubmit={(e) => { e.preventDefault(); const messageId = new FormData(e.currentTarget).get("panel"); if (now.panel && !confirm("Make a new key? The panel’s present key stops working.")) return; void act<{ key: string }>("POST", "/api/ops/emergency/panel", { messageId }, "Copy the key now. It is not shown again.").then((r) => r && setKey(r.key)); }}>
        <div className="form-grid"><label className="field"><span>Message to start</span><select name="panel" className="input" defaultValue={now.panel?.messageId ?? now.messages[0]?.id}>{now.messages.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label></div>
        {key && <p>Send <code>POST /api/emergency/panel</code> with <code>{"{\"state\":\"alarm\"}"}</code> or <code>{"{\"state\":\"normal\"}"}</code> and the header <code style={{ overflowWrap: "anywhere" }}>Authorization: Bearer {key}</code></p>}
        <div className="cx-actions"><span className={"status " + (now.panel ? "status-online" : "status-offline")}>{now.panel ? "A panel can start it" : "Not connected"}</span><span className="cx-grow" />
          {now.panel && <button type="button" className="btn" disabled={busy} onClick={() => confirm("Disconnect the panel?") && void act("DELETE", "/api/ops/emergency/panel", undefined, "Disconnected.").then(() => setKey(""))}>Disconnect</button>}
          <button className="btn btn-primary" disabled={busy || !now.messages.length}>{now.panel ? "Make a new key" : "Connect a panel"}</button></div>
      </form></Panel>}
    {asking && chosen && <Drawer title={asking === "drill" ? "Start a drill" : "Start emergency message"} onClose={() => setAsking(null)}>
      <Said said={said} />
      <p>{target ? `Screens in ${many(target.length, "room")} (${target.slice(0, 12).join(", ")}${target.length > 12 ? "…" : ""})` : "Every room TV, lobby screen and room iPad"} will show this within seconds{asking === "drill" ? ", marked as a drill" : ""}:</p>
      {chosen.texts.map((t) => <p key={t.language}><strong>{t.title}</strong><br />{t.body}</p>)}
      <div className="cx-actions"><button className="btn" onClick={() => setAsking(null)}>Cancel</button><span className="cx-grow" /><button className={"btn " + (asking === "drill" ? "btn-primary" : "btn-danger")} disabled={busy} onClick={() => void begin()}>{asking === "drill" ? "Start the drill" : "Show it now"}</button></div>
    </Drawer>}
    {draft && <Drawer title={now.messages.some((m) => m.id === draft.id) ? "Edit message" : "Add message"} onClose={() => setDraft(null)}>
      <Said said={said} />
      <form onSubmit={(e) => { e.preventDefault(); void store(now.messages.some((m) => m.id === draft.id) ? now.messages.map((m) => (m.id === draft.id ? draft : m)) : [...now.messages, draft]); }}>
        <div className="form-grid"><Text label="Name" value={draft.name} onChange={(name) => setDraft({ ...draft, name })} required wide />
          {draft.texts.map((t, i) => <fieldset key={i} className="cx-plain span-2"><div className="form-grid">
            <Text label="Language" value={t.language} onChange={(language) => patch(i, { language })} required /><Text label="Heading" value={t.title} onChange={(title) => patch(i, { title })} required />
            <label className="field span-2"><span>What guests should do</span><textarea className="input" rows={3} maxLength={300} required value={t.body} onChange={(e) => patch(i, { body: e.target.value })} /></label>
            {i > 0 && <button type="button" className="btn" onClick={() => setDraft({ ...draft, texts: draft.texts.filter((_, n) => n !== i) })}>Remove {t.language || "language"}</button>}</div></fieldset>)}</div>
        <div className="cx-actions">{draft.texts.length < 6 && <button type="button" className="btn" onClick={() => setDraft({ ...draft, texts: [...draft.texts, { language: "", title: "", body: "" }] })}>Add a language</button>}
          {now.messages.length > 1 && now.messages.some((m) => m.id === draft.id) && <button type="button" className="btn" onClick={() => confirm(`Delete “${draft.name}”?`) && void store(now.messages.filter((m) => m.id !== draft.id))}>Delete</button>}
          <span className="cx-grow" /><button className="btn btn-primary" disabled={busy}>Save</button></div>
      </form></Drawer>}
  </>;
}
