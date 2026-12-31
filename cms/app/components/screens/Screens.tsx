"use client";

import { revisionQuery } from "../../lib/revision";
import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import { backendUrl } from "../../lib/cms-config";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { Open, Panel, Pick, Table, Text, Tick } from "../gateway/kit";
import Said from "../Said";
import { when } from "../wifi/shared";
import s from "./screens.module.css";

type Item = { mediaId: string; seconds: number };
type Show = { id: string; revision: string; name: string; items: Item[]; ticker: string | null; clock: boolean; events: boolean };
type Slot = { days: number[]; from: number; to: number; showId: string };
type Screen = { id: string; revision: string; name: string; showId: string | null; schedule: Slot[]; paired: boolean; lastSeen: string | null; playing: string | null };
type Media = { id: string; title: string; type: string; uploaded: boolean; url: string };
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const clock = (m: number) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
const minute = (v: string) => { const [h, m] = v.split(":").map(Number); return (h || 0) * 60 + (m || 0); };
const live = (x: Screen) => !!x.lastSeen && Date.now() - Date.parse(x.lastSeen) < 180_000;
const fileUrl = (m: Media) => (m.url.startsWith("/") ? backendUrl + m.url : m.url);

/** TV and IPTV → Lobby screens: what plays on screens outside the rooms, and when. */
export default function Screens() {
  const { act, busy, version, said } = useAct();
  const data = usePoll<{ screens: Screen[]; shows: Show[]; alert: { text: string; until: string } | null }>("/api/screens?v=" + version, 20_000), library = usePoll<{ items: Media[] }>("/api/library", 60_000);
  const [screen, setScreen] = useState<Partial<Screen> | null>(null), [show, setShow] = useState<Partial<Show> | null>(null), [code, setCode] = useState<{ name: string; code: string; codeUntil: string } | null>(null), [text, setText] = useState(""), [forMin, setForMin] = useState("30");
  if (!data) return <section className="panel"><div className="empty" role={data === null ? "alert" : undefined}>{data === null ? "Lobby screens can’t be read right now." : "Loading…"}</div></section>;
  const { screens, shows, alert } = data, media = (library?.items ?? []).filter((m) => m.uploaded && (m.type === "IMAGE" || m.type === "VIDEO"));
  const showName = (id: string | null | undefined) => shows.find((x) => x.id === id)?.name ?? "Nothing";
  const saveScreen = async () => { const { id, name, showId, schedule } = screen!; if (await act(id ? "PUT" : "POST", "/api/screens" + (id ? "/" + id + revisionQuery(screen!) : ""), { name, showId: showId || null, schedule }, "Saved. The screen follows within half a minute.")) setScreen(null); };
  const saveShow = async () => { const { id, name, items, ticker, clock, events } = show!; if (await act(id ? "PUT" : "POST", "/api/screen-shows" + (id ? "/" + id + revisionQuery(show!) : ""), { name, items, ticker: ticker?.trim() || null, clock, events: !!events }, "Saved. Screens playing it follow within half a minute.")) setShow(null); };
  const remove = async (path: string, name: string, close: () => void) => { if (confirm(`Delete “${name}”?`) && await act("DELETE", path, undefined, "Deleted.")) close(); };
  const connect = async (x: Screen) => { const r = await act<{ code: string; codeUntil: string }>("POST", `/api/screens/${x.id}/code`, {}); if (r) setCode({ name: x.name, ...r }); };
  const items = show?.items ?? [], setItems = (next: Item[]) => setShow({ ...show, items: next });
  const swap = (i: number, j: number) => { const next = [...items]; [next[i], next[j]] = [next[j], next[i]]; setItems(next); };
  const slots = screen?.schedule ?? [], setSlot = (i: number, patch: Partial<Slot>) => setScreen({ ...screen, schedule: slots.map((x, n) => (n === i ? { ...x, ...patch } : x)) });
  return <>
    {!screen && !show && <Said said={said} />}
    <Panel title="Urgent message" note="Covers every lobby screen at once, in place of what is playing.">
      {alert ? <div className="cx-pad"><p className="notice notice-error" role="status"><strong>{alert.text}</strong><br />On every lobby screen until {when(alert.until)}.</p><button type="button" className="btn" disabled={busy} onClick={() => act("DELETE", "/api/screen-alert", undefined, "Taken down.")}>Take it down now</button></div>
        : <form className="cx-pad" onSubmit={async (e) => { e.preventDefault(); if (confirm("Show this on every lobby screen now?") && await act("PUT", "/api/screen-alert", { text, until: new Date(Date.now() + Number(forMin) * 60_000).toISOString() }, "On every lobby screen within half a minute.")) setText(""); }}>
          <div className="form-grid"><Text label="Message" value={text} onChange={(v) => setText(v.slice(0, 300))} placeholder="Please use the stairs. The lifts are being checked." /><Pick label="For" value={forMin} onChange={setForMin} options={[["30", "30 minutes"], ["120", "2 hours"], ["480", "8 hours"], ["1440", "1 day"]]} /></div>
          <div className="cx-actions"><span className="cx-grow" /><button className="btn btn-danger" disabled={busy || !text.trim()}>Show everywhere</button></div></form>}
    </Panel>
    <Panel title="Screens" action={<button type="button" className="btn btn-sm" onClick={() => setScreen({ name: "", showId: shows[0]?.id ?? null, schedule: [] })}>Add screen</button>}>
      <Table head={["Screen", "Playing now", "Timetable", "State", ""]} empty="No screens yet. Make a show first, then add the screen that plays it.">{screens.map((x) => <tr key={x.id} style={{ cursor: "default" }}>
        <td><Open onClick={() => setScreen(x)}>{x.name}</Open></td><td>{showName(x.playing)}</td><td>{x.schedule.length ? x.schedule.length + (x.schedule.length === 1 ? " time slot" : " time slots") : "Always the same"}</td>
        <td><span className={"status " + (!x.paired ? "" : live(x) ? "status-online" : "status-offline")}>{!x.paired ? "Not connected yet" : live(x) ? "Online" : "Not answering"}</span>{x.paired && !live(x) && x.lastSeen && <small className="cx-hint">Last seen {when(x.lastSeen)}</small>}</td>
        <td><button type="button" className="btn btn-sm" disabled={busy} onClick={() => connect(x)}>{x.paired ? "Replace screen" : "Connect"}</button></td></tr>)}</Table></Panel>
    <Panel title="Shows" note="Pictures and videos that play in order, over and over." action={<button type="button" className="btn btn-sm" onClick={() => setShow({ name: "", items: [], ticker: "", clock: true })}>Add show</button>}>
      <Table head={["Show", "Items", "Moving line"]} empty="No shows yet.">{shows.map((x) => <tr key={x.id} onClick={() => setShow(x)}><td><Open onClick={() => setShow(x)}>{x.name}</Open></td><td>{x.items.length}</td><td style={{ whiteSpace: "normal" }}>{x.ticker || "None"}</td></tr>)}</Table></Panel>

    {code && <Drawer title={"Connect " + code.name} onClose={() => setCode(null)}><p>On the screen’s browser, open the guest TV address and add <span className="mono">?view=screen</span>. Then type this code.</p><p className={s.code}>{code.code}</p><p className="cx-hint">Works once, until {new Date(code.codeUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. A screen already connected here stops when the new one connects.</p></Drawer>}

    {show && <Drawer title={show.id ? "Edit show" : "New show"} onClose={() => setShow(null)}><Said said={said} />
      <div className="form-grid"><Text label="Name" wide value={show.name ?? ""} onChange={(name) => setShow({ ...show, name })} placeholder="Lobby daytime" />
        <Text label="Moving line along the bottom (optional)" wide value={show.ticker ?? ""} onChange={(ticker) => setShow({ ...show, ticker: ticker.slice(0, 300) })} />
        <Tick label="Show today’s events" hint="A list of what is on and where, from Guest gateway, Meetings and events." checked={!!show.events} onChange={(events) => setShow({ ...show, events })} />
        <Tick label="Show the time" checked={show.clock ?? true} onChange={(v) => setShow({ ...show, clock: v })} />
        <Pick label="Add from the media library" wide value="" none={library === null ? "The library can’t be read" : media.length ? "Choose a picture or video" : "Upload pictures or videos to the media library first"} options={media.map((m) => [m.id, m.title + (m.type === "VIDEO" ? " (video)" : "")])} onChange={(id) => id && setItems([...items, { mediaId: id, seconds: 10 }])} /></div>
      <ol className={s.items} style={{ marginTop: 16 }}>{items.map((it, i) => { const m = media.find((x) => x.id === it.mediaId), name = m?.title ?? "Removed from the library"; return <li key={i} className={s.item}>
        {m?.type === "IMAGE" ? <img src={fileUrl(m)} alt="" /> : <span data-kind>{m ? "Video" : "Missing"}</span>}
        <div><p>{name}</p>{m?.type === "IMAGE" ? <label className="cx-hint">For <input className="input" style={{ width: 70, display: "inline-block" }} type="number" min={3} max={600} aria-label={"Seconds for " + name} value={it.seconds} onChange={(e) => setItems(items.map((x, n) => (n === i ? { ...x, seconds: Number(e.target.value) } : x)))} /> seconds</label> : <small className="cx-hint">Plays to the end</small>}</div>
        <div className="cx-buttons"><button type="button" className="btn btn-sm" disabled={!i} aria-label={"Move " + name + " up"} onClick={() => swap(i, i - 1)}>Up</button><button type="button" className="btn btn-sm" disabled={i === items.length - 1} aria-label={"Move " + name + " down"} onClick={() => swap(i, i + 1)}>Down</button><button type="button" className="btn btn-sm btn-danger" aria-label={"Remove " + name} onClick={() => setItems(items.filter((_, n) => n !== i))}>Remove</button></div></li>; })}</ol>
      <div className="cx-actions">{show.id && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => remove("/api/screen-shows/" + show.id + revisionQuery(show), show.name!, () => setShow(null))}>Delete</button>}<span className="cx-grow" /><button type="button" className="btn btn-primary" disabled={busy || !show.name?.trim() || (!items.length && !show.events)} onClick={saveShow}>Save</button></div></Drawer>}

    {screen && <Drawer title={screen.id ? "Edit screen" : "New screen"} onClose={() => setScreen(null)}><Said said={said} />
      <div className="form-grid"><Text label="Name" value={screen.name ?? ""} onChange={(name) => setScreen({ ...screen, name })} placeholder="Lobby, by the lifts" /><Pick label="Usually plays" value={screen.showId ?? ""} none="Nothing" options={shows.map((x) => [x.id, x.name])} onChange={(showId) => setScreen({ ...screen, showId })} /></div>
      <h3 style={{ margin: "20px 0 0", fontSize: 14, fontWeight: 500 }}>At other times</h3><p className="cx-hint">The first time slot that fits wins. One that ends before it starts runs past midnight. Times follow the hotel’s time zone.</p>
      {slots.map((x, i) => <div key={i} className={s.slot}>
        <div className={s.days} role="group" aria-label={"Days for slot " + (i + 1)}>{DAYS.map((d, n) => <label key={d} className="cx-tick"><input type="checkbox" checked={x.days.includes(n)} onChange={(e) => setSlot(i, { days: e.target.checked ? [...x.days, n] : x.days.filter((v) => v !== n) })} /><span>{d}</span></label>)}</div>
        <div className="form-grid"><label className="field"><span>From</span><input className="input" type="time" value={clock(x.from)} onChange={(e) => setSlot(i, { from: minute(e.target.value) })} /></label><label className="field"><span>To</span><input className="input" type="time" value={clock(x.to)} onChange={(e) => setSlot(i, { to: minute(e.target.value) })} /></label><Pick label="Plays" wide value={x.showId} options={shows.map((v) => [v.id, v.name])} onChange={(showId) => setSlot(i, { showId })} /></div>
        <div><button type="button" className="btn btn-sm btn-danger" onClick={() => setScreen({ ...screen, schedule: slots.filter((_, n) => n !== i) })}>Remove slot</button></div></div>)}
      {!!shows.length && <button type="button" className="btn btn-sm" style={{ marginTop: 12 }} onClick={() => setScreen({ ...screen, schedule: [...slots, { days: [1, 2, 3, 4, 5], from: 1020, to: 1320, showId: shows[0].id }] })}>Add a time slot</button>}
      <div className="cx-actions">{screen.id && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => remove("/api/screens/" + screen.id + revisionQuery(screen), screen.name!, () => setScreen(null))}>Delete</button>}<span className="cx-grow" /><button type="button" className="btn btn-primary" disabled={busy || !screen.name?.trim() || slots.some((x) => !x.days.length)} onClick={saveScreen}>Save</button></div></Drawer>}
  </>;
}
