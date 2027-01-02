"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { backendUrl } from "../../lib/cms-config";
import { useAct } from "../../hooks/useAct";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { Open, Panel, Pick, Table, Text, Tick, when } from "../gateway/kit";
import Said from "../Said";
import OtherLanguages, { complete, type Words } from "./OtherLanguages";
import s from "./rooms.module.css";

type Template = { id: string; name: string; title: string; body: string; choices: string[]; words?: Words };
type Answer = { id: string; room: string; title: string; sentAt: string; readAt: string | null; reply: string | null };
type Group = { id: string; name: string; rooms: string[]; left: number; pictures?: string[] };
type Picture = { id: string; title: string; url: string; groupOnly: boolean };
const FILL = "{guest} becomes the guest’s name and {room} the room number.";

function Body({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return <label className="field span-2"><span>Message</span><textarea className="input" rows={4} maxLength={500} value={value} onChange={(e) => onChange(e.target.value)} /><small className="cx-hint">{FILL} {500 - value.length} characters left.</small></label>;
}

/** Up to four answers, one press each on the TV. */
const Answers = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => <Text label="Answers the guest can pick" wide value={value} onChange={onChange} placeholder="Yes, Later, Please call me" hint="Up to four, with commas between them. Leave empty for a message that needs no answer." />;
const split = (v: string) => [...new Set(v.split(",").map((x) => x.trim().slice(0, 24)).filter(Boolean))].slice(0, 4);

/** Rooms and devices → Messages: write to one room, a group or everyone, from a saved text if there is one. */
export default function Messages() {
  const asked = useSearchParams().get("room");
  const { act, busy, version, said } = useAct();
  const templates = usePoll<Template[]>("/api/ops/message-templates?v=" + version, 60_000), house = usePoll<{ groups: Group[]; rooms: string[] }>("/api/ops/guest-groups?v=" + version, 30_000);
  const [to, setTo] = useState(asked ? "room:" + asked : "all"), [title, setTitle] = useState(""), [body, setBody] = useState(""), [choices, setChoices] = useState(""), [typed, setTyped] = useState(""), [words, setWords] = useState<Words>({});
  const { can } = useCmsAuth(), texts = usePoll<{ on: boolean; ready: boolean; rooms: number }>("/api/ops/messages/texts?v=" + version, 60_000);
  const answers = usePoll<Answer[]>("/api/ops/message-answers?v=" + version, 15_000);
  const [template, setTemplate] = useState<Partial<Template> | null>(null), [group, setGroup] = useState<Partial<Group> | null>(null);
  const library = usePoll<Picture[]>(group ? "/api/ops/guest-groups/library" : null, 60_000);
  const edit = (t: Partial<Template>) => { setTemplate(t); setTyped((t.choices ?? []).join(", ")); };
  const rooms = house?.rooms ?? [], groups = house?.groups ?? [], kind = to.split(":")[0], id = to.slice(kind.length + 1);
  const reach = kind === "all" ? rooms.length : kind === "group" ? groups.find((g) => g.id === id)?.rooms.length ?? 0 : rooms.includes(id) ? 1 : 0;
  const send = async () => {
    if (kind === "all" && !confirm(`Send this to all ${reach} occupied rooms?`)) return;
    const path = kind === "all" ? "/api/ops/messages/occupied" : kind === "group" ? `/api/ops/guest-groups/${id}/message` : `/api/ops/rooms/${encodeURIComponent(id)}/messages`;
    if (await act<{ sent?: number }>("POST", path, { title, body, choices: split(choices), words }, (r) => `Sent to ${r.sent ?? 1} ${(r.sent ?? 1) === 1 ? "room" : "rooms"}. It shows on the room’s TV until the guest reads it.`)) { setTitle(""); setBody(""); setChoices(""); setWords({}); }
  };
  const saveGroup = async (g: Partial<Group>) => {
    const done = await act<{ id: string }>(g.id ? "PUT" : "POST", "/api/ops/guest-groups" + (g.id ? "/" + g.id : ""), { name: g.name, rooms: g.rooms }, "Saved."), was = groups.find((x) => x.id === g.id)?.pictures ?? [];
    if (!done) return;
    // A group saved without its pictures stays open, so the next Save changes it and doesn't add a second one.
    const id = g.id ?? done.id;
    // One may have been deleted from the library meanwhile.
    const pictures = (g.pictures ?? []).filter((p) => library?.some((l) => l.id === p));
    if (library && pictures.join() !== was.join() && !await act("PUT", `/api/ops/guest-groups/${id}/pictures`, { pictures }, "Saved.")) return setGroup({ ...g, id });
    setGroup(null);
  };
  const save = async (what: "message-templates" | "guest-groups", v: { id?: string }, data: object, close: () => void) => { if (await act(v.id ? "PUT" : "POST", `/api/ops/${what}${v.id ? "/" + v.id : ""}`, data, "Saved.")) close(); };
  const remove = async (what: "message-templates" | "guest-groups", v: { id?: string; name?: string }, close: () => void) => { if (confirm(`Delete “${v.name}”?`) && await act("DELETE", `/api/ops/${what}/${v.id}`, undefined, "Deleted.")) close(); };
  const waiting = (v: unknown) => (v === null ? "Can’t be read right now." : v ? "" : "Loading…");
  return <>
    {!template && !group && <Said said={said} />}
    <Panel title="Send a message"><form className="cx-pad" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <div className="form-grid">
        <Pick label="To" value={to} onChange={setTo} options={[["all", `All occupied rooms (${rooms.length})`], ...groups.map((g): [string, string] => ["group:" + g.id, `${g.name} (${g.rooms.length})`]), ...rooms.map((r): [string, string] => ["room:" + r, "Room " + r])]} />
        <Pick label="Start from" value="" none="Choose a template" options={(templates ?? []).map((t) => [t.id, t.name])} onChange={(v) => { const t = templates?.find((x) => x.id === v); if (t) { setTitle(t.title); setBody(t.body); setChoices((t.choices ?? []).join(", ")); setWords(t.words ?? {}); } }} />
        <label className="field span-2"><span>Title</span><input className="input" maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <Body value={body} onChange={setBody} />
        <Answers value={choices} onChange={setChoices} />
        <OtherLanguages value={words} onChange={setWords} />
      </div>
      <div className="cx-actions"><span className="cx-hint">{house && !reach ? "Nobody is checked in there now." : ""}</span><span className="cx-grow" /><button className="btn btn-primary" disabled={busy || !title.trim() || !body.trim() || !complete(words) || !reach}>Send to {reach} {reach === 1 ? "room" : "rooms"}</button></div>
    </form></Panel>
    {texts && <Panel title="Messages as texts" note="For guests who aren’t in front of their TV."><div className="cx-pad">
      {can("config.manage") ? <Tick label="Let guests get messages as texts on their phone" checked={texts.on} onChange={(on) => { if (on || !texts.rooms || confirm(`Stop the texts and delete the numbers of ${texts.rooms} ${texts.rooms === 1 ? "room" : "rooms"}?`)) void act("PUT", "/api/ops/messages/texts", { on }, on ? "On. Guests find it on the page their phone opens from the code on the room TV." : "Off. The guests’ numbers are deleted."); }}
        hint="The guest gives a number on the phone page and confirms it with a code. Every message to their room is then also a text, until check-out. Each text costs the hotel money. A fifth of the day’s texts stays free for Wi-Fi codes." />
        : <p>Guests can’t get messages as texts unless IT turns it on. It is {texts.on ? "on" : "off"}.</p>}
      {texts.on && (texts.ready ? <p className="cx-hint">{texts.rooms ? `${texts.rooms} ${texts.rooms === 1 ? "room gets" : "rooms get"} them now.` : "No guest has asked for them yet."} The phone page opens only while guests can order from their phone. <Link href="/rooms/orders">Room orders</Link></p>
        : <p className="notice">No texts go out yet. Set up the hotel’s Twilio account first, under Codes by text message. <Link href="/gateway/areas#texts">Hotels and service areas</Link></p>)}
    </div></Panel>}
    {!!answers?.length && <Panel title="Answers" note="Questions from the last 7 days, newest first.">
      <Table head={["Room", "Question", "Answer", "Asked"]} empty="">{answers.map((a) => <tr key={a.id} style={{ cursor: "default" }}><td><strong>{a.room}</strong></td><td style={{ whiteSpace: "normal" }}>{a.title}</td><td>{a.reply ? <strong>{a.reply}</strong> : <span className="cx-hint">{a.readAt ? "Closed without an answer" : "Not read yet"}</span>}</td><td>{when(Date.parse(a.sentAt))}</td></tr>)}</Table></Panel>}
    <Panel title="Guest groups" note="Tours, weddings and conferences. A room leaves its group when its guest checks out." action={<button type="button" className="btn btn-sm" onClick={() => setGroup({ name: "", rooms: [] })}>Add group</button>}>
      <Table head={["Group", "Rooms", "Checked out"]} empty={waiting(house) || "No groups yet."}>{groups.map((g) => <tr key={g.id} onClick={() => setGroup(g)}><td><Open onClick={() => setGroup(g)}>{g.name}</Open></td><td style={{ whiteSpace: "normal" }}>{g.rooms.join(", ") || "None"}</td><td>{g.left || "None"}</td></tr>)}</Table></Panel>
    <Panel title="Templates" note="Texts staff send often, so everyone says it the same way." action={<button type="button" className="btn btn-sm" onClick={() => edit({ name: "", title: "", body: "" })}>Add template</button>}>
      <Table head={["Name", "Title", "Message"]} empty={waiting(templates) || "No templates yet."}>{(templates ?? []).map((t) => <tr key={t.id} onClick={() => edit(t)}><td><Open onClick={() => edit(t)}>{t.name}</Open></td><td>{t.title}</td><td style={{ whiteSpace: "normal" }}>{t.body}</td></tr>)}</Table></Panel>
    {template && <Drawer title={template.id ? "Edit template" : "New template"} onClose={() => setTemplate(null)}><Said said={said} /><div className="form-grid">
      <Text label="Name" wide value={template.name ?? ""} onChange={(name) => setTemplate({ ...template, name })} placeholder="Late check-out" />
      <Text label="Title" wide value={template.title ?? ""} onChange={(v) => setTemplate({ ...template, title: v.slice(0, 60) })} />
      <Body value={template.body ?? ""} onChange={(v) => setTemplate({ ...template, body: v })} />
      <Answers value={typed} onChange={setTyped} />
      <OtherLanguages value={template.words} onChange={(words) => setTemplate({ ...template, words })} /></div>
      <div className="cx-actions">{template.id && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => remove("message-templates", template, () => setTemplate(null))}>Delete</button>}<span className="cx-grow" />
        <button type="button" className="btn btn-primary" disabled={busy || !template.name?.trim() || !template.title?.trim() || !template.body?.trim() || !complete(template.words)} onClick={() => save("message-templates", template, { name: template.name, title: template.title, body: template.body, choices: split(typed), words: template.words ?? {} }, () => setTemplate(null))}>Save</button></div></Drawer>}
    {group && <Drawer title={group.id ? "Edit group" : "New group"} onClose={() => setGroup(null)}><Said said={said} /><div className="form-grid">
      <Text label="Name" wide value={group.name ?? ""} onChange={(name) => setGroup({ ...group, name })} placeholder="Garden wedding" /></div>
      <fieldset className="cx-plain" style={{ marginTop: 16 }}><legend>Rooms ({group.rooms!.length} chosen)</legend>{!rooms.length && <p className="cx-hint">Nobody is checked in.</p>}
        <div className={s.pick}>{rooms.map((r) => <label key={r} className="cx-tick"><input type="checkbox" checked={group.rooms!.includes(r)} onChange={(e) => setGroup({ ...group, rooms: e.target.checked ? [...group.rooms!, r] : group.rooms!.filter((x) => x !== r) })} /><span>{r}</span></label>)}</div></fieldset>
      <fieldset className="cx-plain" style={{ marginTop: 16 }}><legend>Photos for these rooms ({group.pictures?.length ?? 0} chosen)</legend>
        <p className="cx-hint">They show under Guest services on the group’s TVs until check-out. A photo you choose no longer shows in the gallery of every room.</p>
        {library && !library.length && <p className="cx-hint">Upload photos in the media library first.</p>}
        <div className={s.photos}>{library?.map((p) => <label key={p.id}><img src={backendUrl + p.url} alt="" loading="lazy" /><span className="cx-tick"><input type="checkbox" checked={!!group.pictures?.includes(p.id)} onChange={(e) => setGroup({ ...group, pictures: e.target.checked ? [...group.pictures ?? [], p.id] : group.pictures!.filter((x) => x !== p.id) })} /><span>{p.title}</span></span></label>)}</div></fieldset>
      <div className="cx-actions">{group.id && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => remove("guest-groups", group, () => setGroup(null))}>Delete</button>}<span className="cx-grow" />
        <button type="button" className="btn btn-primary" disabled={busy || !group.name?.trim() || !group.rooms!.length} onClick={() => void saveGroup(group)}>Save</button></div></Drawer>}
  </>;
}
