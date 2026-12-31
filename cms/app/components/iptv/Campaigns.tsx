"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useAct } from "../../hooks/useAct";
import { api } from "../../lib/api";
import { DAYS } from "../../lib/gateway";
import { backendUrl } from "../../lib/cms-config";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { local, Open, Panel, Pick, Table, Text, Tick, when } from "../gateway/kit";
import type { Library } from "../media/types";
import s from "../rooms/rooms.module.css";
import Said from "../Said";
import { TYPE_LABEL, TILE_TYPES } from "../tv/types";

type Campaign = { title: string; message: string; priority: string; isActive: boolean; startDate: string | null; endDate: string | null; days: number[]; fromMinute: number | null; toMinute: number | null; audience: string; audienceValues: string[]; tile: string | null; imageId: string | null; backgroundColor: string | null; textColor: string | null };
type Row = Campaign & { id: string; updatedAt: string; screens: number; state: "showing" | "waiting" | "ended" | "off"; aimed: number; reached: number; opened: number; hours: number[]; advice: string | null };
type Reply = { campaigns: Row[]; hidden: string[]; rooms: string[]; groups: { id: string; name: string }[]; staying: number; counting: number };
const NEW: Campaign = { title: "", message: "", priority: "NORMAL", isActive: true, startDate: null, endDate: null, days: [], fromMinute: null, toMinute: null, audience: "all", audienceValues: [], tile: null, imageId: null, backgroundColor: null, textColor: null };
const FIELDS = Object.keys(NEW) as (keyof Campaign)[];
const STATE = { showing: ["Showing", "status-online"], waiting: ["Waiting for its time", "status-degraded"], ended: ["Ended", ""], off: ["Off", ""] } as const;
const PRIORITY: [string, string][] = [["LOW", "Low"], ["NORMAL", "Normal"], ["HIGH", "High"], ["URGENT", "Urgent"]];
const AUDIENCE: [string, string][] = [["all", "Every TV"], ["rooms", "Chosen rooms"], ["group", "A guest group"], ["language", "Guests by language"], ["vip", "VIP guests"], ["leaving", "Guests leaving today or tomorrow"]];
const names = new Intl.DisplayNames(undefined, { type: "language" });
const LANGUAGES = ["en", "zh", "ja", "ko", "de", "fr", "es", "it", "pt", "nl", "ru", "ar", "hi", "id", "th", "vi"].map((c): [string, string] => [c, names.of(c) ?? c]);
const clock = (m: number) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0"), minutes = (v: string) => (v ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3)) : null);
const share = (n: number, of: number) => (of ? ` (${Math.round((n / of) * 100)}%)` : "");
const times = (c: Campaign) => [c.startDate && Date.parse(c.startDate) > Date.now() && "From " + when(Date.parse(c.startDate)), c.endDate && "Until " + when(Date.parse(c.endDate)),
  c.days.length > 0 && c.days.length < 7 && [1, 2, 3, 4, 5, 6, 0].filter((d) => c.days.includes(d)).map((d) => DAYS[d].slice(0, 3)).join(", "), c.fromMinute !== null && c.toMinute !== null && `${clock(c.fromMinute)} to ${clock(c.toMinute)}`].filter(Boolean).join(", ") || "Always";

/** TV and IPTV → Announcements and offers: who sees each one, when, and how many stays saw and opened it. Never which room. */
export default function Campaigns() {
  const { token } = useCmsAuth(), { act, busy, version, said, clear } = useAct();
  const reply = usePoll<Reply>("/api/ops/announcements?v=" + version, 30_000), [library, setLibrary] = useState<Library | null>(null), [one, setOne] = useState<(Campaign & { id?: string; updatedAt?: string }) | null>(null);
  useEffect(() => { if (token) api<Library>(token, "/api/library").then(setLibrary, () => {}); }, [token]);
  const open = (c: Campaign & { id?: string; updatedAt?: string }) => { clear(); setOne(Object.fromEntries([...FIELDS, "id" as const, "updatedAt" as const].map((k) => [k, c[k]])) as Campaign & { id?: string; updatedAt?: string }); };
  const set = (patch: Partial<Campaign>) => setOne((v) => v && { ...v, ...patch });
  const list = reply?.campaigns ?? [], row = list.find((c) => c.id === one?.id), pictures = library?.items.filter((i) => i.uploaded && i.type === "IMAGE") ?? [], groups = reply?.groups ?? [];
  const aim = (c: Campaign) => c.audience === "rooms" ? `${c.audienceValues.length} ${c.audienceValues.length === 1 ? "room" : "rooms"}` : c.audience === "group" ? groups.find((g) => c.audienceValues.includes(g.id))?.name ?? "A group that was removed"
    : c.audience === "language" ? c.audienceValues.map((v) => names.of(v)).join(", ") : AUDIENCE.find(([k]) => k === c.audience)?.[1] ?? c.audience;
  const save = async () => { const { id, updatedAt: version, ...body } = one!; if (await act(id ? "PUT" : "POST", "/api/announcements" + (id ? "/" + id : ""), { ...body, version }, "Saved. TVs show it within half a minute.")) setOne(null); };
  const remove = async () => { if (confirm(`Remove “${one!.title}” and its figures?`) && await act("DELETE", `/api/announcements/${one!.id}?version=${encodeURIComponent(one!.updatedAt!)}`, undefined, "Removed.")) setOne(null); };
  const flip = (key: "audienceValues", v: string, on: boolean) => set({ [key]: on ? [...one![key], v] : one![key].filter((x) => x !== v) });
  const image = pictures.find((p) => p.id === one?.imageId), most = Math.max(1, ...(row?.hours ?? []));
  const needs = one && ["rooms", "group", "language"].includes(one.audience) && !one.audienceValues.length, half = one && (one.fromMinute === null) !== (one.toMinute === null);
  return <>
    {!one && <Said said={said} />}
    {!!reply?.hidden.length && <p className="notice">TVs in {reply.hidden.map((n) => `“${n}”`).join(", ")} don’t show these. Turn on “Announcements banner” in the <Link href="/iptv/classes">class</Link> and publish it.</p>}
    <Panel title="Announcements and offers" note="Shown at the top of the TV’s home screen, three at a time, the most important first."
      action={<button type="button" className="btn btn-primary btn-sm" onClick={() => open(NEW)}><Plus size={15} aria-hidden /> Add announcement</button>}>
      <Table head={["Title", "For", "When", "Status", "Seen by", "Opened"]} empty={reply === undefined ? "Loading…" : reply === null ? "Announcements can’t be read right now." : "Nothing yet. Tell guests about the restaurant, the spa or a late check-out."}>
        {list.map((c) => <tr key={c.id} onClick={() => open(c)}><td style={{ whiteSpace: "normal", minWidth: 220 }}><Open onClick={() => open(c)}>{c.title}</Open><small className="cx-hint">{c.message}</small>{c.advice && <small className="cx-hint cx-warn">{c.advice}</small>}</td>
          <td>{aim(c)}{c.audience !== "all" && <small className="cx-hint">{c.aimed} {c.aimed === 1 ? "room" : "rooms"} now</small>}</td><td style={{ whiteSpace: "normal", minWidth: 140 }}>{times(c)}</td>
          <td><span className={"status " + STATE[c.state][1]}>{STATE[c.state][0]}</span></td><td>{c.reached.toLocaleString()} {c.reached === 1 ? "stay" : "stays"}{c.screens > 0 && <small className="cx-hint">On {c.screens.toLocaleString()} {c.screens === 1 ? "TV" : "TVs"} since the last change</small>}</td><td>{c.tile ? c.opened.toLocaleString() + share(c.opened, c.reached) : <span className="muted">Nothing to open</span>}</td></tr>)}
      </Table>
      {reply && list.length > 0 && <p className="cx-hint cx-pad">Each stay counts once. Counting works on TVs that were set up with a room code: {reply.counting} of the {reply.staying} occupied rooms have one. No room or guest is recorded.</p>}
    </Panel>
    {one && <Drawer title={one.id ? one.title || "Announcement" : "New announcement"} onClose={() => setOne(null)}>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}><fieldset className="cx-plain" disabled={busy}>
        <div className="form-grid">
          <Text wide required label="Title" value={one.title} placeholder="Late supper at the bar" onChange={(v) => set({ title: v.slice(0, 80) })} />
          <label className="field span-2"><span>Message</span><textarea className="input" required rows={3} maxLength={400} value={one.message} onChange={(e) => set({ message: e.target.value })} /></label>
          <Pick label="Opens" value={one.tile ?? ""} none="Nothing" options={TILE_TYPES.map((t) => [t, TYPE_LABEL[t]])} onChange={(v) => set({ tile: v || null })} hint="Guests can select it on TVs that have this tile." />
          <Pick label="Picture" value={one.imageId ?? ""} none="No picture" options={pictures.map((p) => [p.id, p.title])} onChange={(v) => set({ imageId: v || null })} hint={<Link href="/iptv/media">Add pictures in the Media library</Link>} />
          {image && <img className="span-2" src={`${backendUrl}/media/files/${image.id}`} alt="The chosen picture" style={{ width: 192, aspectRatio: "16 / 9", objectFit: "cover", borderRadius: 6 }} />}
          <Pick label="For" value={one.audience} options={AUDIENCE} onChange={(audience) => set({ audience, audienceValues: [] })} hint={["group", "language", "vip", "leaving"].includes(one.audience) ? "Only on TVs set up with a room code." : undefined} />
          {one.audience === "group" ? <Pick label="Group" value={one.audienceValues[0] ?? ""} none="Choose a group" options={groups.map((g) => [g.id, g.name])} onChange={(v) => set({ audienceValues: v ? [v] : [] })} hint={groups.length ? undefined : <Link href="/rooms/messages">Add a guest group first</Link>} />
            : <Pick label="Importance" value={one.priority} options={PRIORITY} onChange={(priority) => set({ priority })} hint="High and urgent ones also keep the screen saver off." />}
          {(one.audience === "rooms" || one.audience === "language") && <fieldset className="cx-plain span-2"><legend className="cx-label">{one.audience === "rooms" ? `Rooms (${one.audienceValues.length} chosen)` : "Languages"}</legend>
            <div className={s.pick}>{(one.audience === "rooms" ? (reply?.rooms ?? []).map((r): [string, string] => [r, r]) : LANGUAGES).map(([v, label]) => <label key={v} className="cx-tick"><input type="checkbox" checked={one.audienceValues.includes(v)} onChange={(e) => flip("audienceValues", v, e.target.checked)} /><span>{label}</span></label>)}</div></fieldset>}
          {(["startDate", "endDate"] as const).map((k) => <label key={k} className="field"><span>{k === "startDate" ? "Starts" : "Ends"} (optional)</span><input className="input" type="datetime-local" value={one[k] ? local(Date.parse(one[k]!)) : ""} onChange={(e) => { const at = Date.parse(e.target.value); set({ [k]: at ? new Date(at).toISOString() : null }); }} /></label>)}
          <div className="span-2"><span className="cx-label">Days</span><div className="segmented">{[1, 2, 3, 4, 5, 6, 0].map((v) => <button key={v} type="button" className="btn btn-sm" aria-label={DAYS[v]} aria-pressed={one.days.includes(v)} onClick={() => set({ days: one.days.includes(v) ? one.days.filter((d) => d !== v) : [...one.days, v] })}>{DAYS[v].slice(0, 3)}</button>)}</div><p className="cx-hint">Choose none for every day.</p></div>
          {(["fromMinute", "toMinute"] as const).map((k) => <label key={k} className="field"><span>{k === "fromMinute" ? "From" : "To"} (optional)</span><input className="input" type="time" value={one[k] === null ? "" : clock(one[k]!)} onChange={(e) => set({ [k]: minutes(e.target.value) })} /></label>)}
          <Tick label="Show on TVs" checked={one.isActive} onChange={(isActive) => set({ isActive })} />
        </div>
        {row && row.reached > 0 && <figure className="cx-plain" style={{ margin: "20px 0 0" }}><figcaption className="cx-label">Stays that saw it, by hour of the day</figcaption>
          <div className="tl-bars" style={{ height: 72 }} role="img" aria-label={"Most around " + clock(row.hours.indexOf(most) * 60)}>{row.hours.map((n, h) => <span key={h} title={`${clock(h * 60)}: ${n}`} style={{ flex: 1, height: "100%", display: "flex", alignItems: "flex-end" }}><i style={{ width: "100%", height: (n / most) * 100 + "%" }} /></span>)}</div>
          <div className="cx-hint" style={{ display: "flex", justifyContent: "space-between" }}><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:00</span></div></figure>}
        {said && !said.ok && <p className="notice notice-error" role="alert">{said.text}</p>}
        <div className="cx-actions">{one.id && <button type="button" className="btn btn-danger" onClick={() => void remove()}>Remove</button>}<span className="cx-grow" />
          <button type="button" className="btn" onClick={() => setOne(null)}>Cancel</button><button className="btn btn-primary" disabled={!one.title.trim() || !one.message.trim() || !!needs || !!half}>Save</button></div>
      </fieldset></form>
    </Drawer>}
  </>;
}
