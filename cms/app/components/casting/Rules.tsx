"use client";

import { useEffect, useState } from "react";
import { dm } from "../../hooks/useDeviceManager";
import { guardLeaving } from "../../lib/leave";
import { roomList, roomText } from "../../lib/rooms";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { Num, Open, Panel, Pick, Table, Text, Tick } from "../gateway/kit";

export type CastRule = { apps: { mode: "any" | "except" | "only"; names: string[] }; maxVolume: number | null; quiet: { from: string; to: string; maxVolume: number } | null; maxHours: number | null };
type Group = { id: string; name: string; rooms: string[]; rule: CastRule };
export type CastRules = { everyone: CastRule; groups: Group[]; checkout: { stop: boolean; volume: number | null } };
export type Usage = { day: string; apps: Record<string, [number, number]>; peak: number | null }[];
const COMMON = ["YouTube", "Netflix", "Prime Video", "Disney+", "Spotify", "Apple TV", "YouTube Music", "Screen mirroring", "Other video or music"];
const FREE: CastRule = { apps: { mode: "any", names: [] }, maxVolume: null, quiet: null, maxHours: null };

export function saying(r: CastRule) {
  const names = r.apps.names.join(", ");
  return [r.apps.mode === "any" ? "Any app" : r.apps.mode === "only" ? "Only " + names : names ? "Any app except " + names : "Any app", r.maxVolume !== null && `at most ${r.maxVolume}% volume`,
    r.quiet && `${r.quiet.maxVolume}% from ${r.quiet.from} to ${r.quiet.to}`, r.maxHours && `closes after ${r.maxHours} h`].filter(Boolean).join(", ");
}

/** Casting → Rules: what guests may cast, how loud, and what happens when they leave. */
export default function Rules() {
  const { token, can } = useCmsAuth(), may = can("devices.manage");
  const saved = usePoll<CastRules>("/api/dm/casting/rules", 3_600_000), usage = usePoll<Usage>("/api/dm/casting/usage?days=90", 3_600_000);
  const [draft, set] = useState<CastRules | null>(null), [base, setBase] = useState<CastRules | null>(null), [open, setOpen] = useState<Group | null>(null), [busy, setBusy] = useState(false), [said, say] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { if (saved && !base) { setBase(saved); set(saved); } }, [saved, base]);
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(base);
  useEffect(() => { guardLeaving(dirty ? "Leave without saving the casting rules?" : null); return () => guardLeaving(null); }, [dirty]);
  if (!draft) return <section className="panel"><div className="empty" role={saved === null ? "alert" : undefined}>{saved === null ? "The rules can’t be read right now." : "Loading…"}</div></section>;
  const apps = [...new Set([...COMMON, ...(usage ?? []).flatMap((d) => Object.keys(d.apps))])].filter((a) => a !== "Other apps" && a !== "Unknown app");
  const save = async () => {
    setBusy(true); say(null);
    try { const next = await dm<CastRules>(token!, "/casting/rules", { method: "POST", body: draft }); setBase(next); set(next); say({ ok: true, text: "Saved. Every connected Chromecast follows the new rules now." }); } catch (e) { say({ ok: false, text: (e as Error).message }); }
    setBusy(false);
  };
  const checkout = (c: Partial<CastRules["checkout"]>) => set({ ...draft, checkout: { ...draft.checkout, ...c } });
  const keep = (g: Group) => { set({ ...draft, groups: draft.groups.some((x) => x.id === g.id) ? draft.groups.map((x) => (x.id === g.id ? g : x)) : [...draft.groups, g] }); setOpen(null); };
  return <>
    <p className="notice">A Chromecast can’t refuse an app, so one that isn’t allowed closes about a second after it opens.</p>
    <fieldset className="cx-plain" disabled={!may || busy}>
      <Panel title="Every room" note="Used wherever no group below applies."><div className="cx-pad"><RuleForm rule={draft.everyone} apps={apps} change={(everyone) => set({ ...draft, everyone })} /></div></Panel>
      <Panel title="Groups of rooms" note="Rules of their own, for example for a kids’ club, meeting rooms or suites." action={may && <button type="button" className="btn btn-sm" onClick={() => setOpen({ id: "g" + Date.now().toString(36), name: "", rooms: [], rule: FREE })}>Add a group</button>}>
        <Table head={["Group", "Rooms", "Rules"]} empty="No groups. Every room has the same rules.">{draft.groups.map((g) => <tr key={g.id} style={{ cursor: "default" }}><td><Open onClick={() => setOpen(g)}>{g.name}</Open></td><td style={{ whiteSpace: "normal" }}>{roomText(g.rooms)}</td><td style={{ whiteSpace: "normal" }}>{saying(g.rule)}</td></tr>)}</Table></Panel>
      <Panel title="When a guest checks out" note="Also when a new guest name is entered for a room."><div className="cx-pad">
        <Tick label="Close whatever is still cast" checked={draft.checkout.stop} onChange={(stop) => checkout({ stop })} hint="The next guest never finds the last one’s video on the TV." />
        <Tick label="Set the volume for the next guest" checked={draft.checkout.volume !== null} onChange={(on) => checkout({ volume: on ? 30 : null })} />
        {draft.checkout.volume !== null && <div style={{ maxWidth: 200, marginTop: 8 }}><Num label="Volume, %" min={0} max={100} value={draft.checkout.volume} onChange={(volume) => checkout({ volume })} /></div>}</div></Panel>
    </fieldset>
    {said && <p className={"notice" + (said.ok ? "" : " notice-error")} role="status">{said.text}</p>}
    {may && <div className="cx-savebar cx-buttons"><button type="button" className="btn btn-primary" disabled={!dirty || busy} onClick={save}>{busy ? "Saving…" : "Save rules"}</button>{dirty && <button type="button" className="btn" disabled={busy} onClick={() => set(base)}>Undo changes</button>}</div>}
    {open && <GroupForm key={open.id} group={open} apps={apps} onClose={() => setOpen(null)} done={keep} remove={draft.groups.some((g) => g.id === open.id) ? () => { set({ ...draft, groups: draft.groups.filter((g) => g.id !== open.id) }); setOpen(null); } : undefined} may={may} />}
  </>;
}

function RuleForm({ rule, apps, change }: { rule: CastRule; apps: string[]; change: (r: CastRule) => void }) {
  const [more, setMore] = useState(""), { mode, names } = rule.apps, list = [...new Set([...apps, ...names])];
  const add = () => { const v = more.trim(); if (v) change({ ...rule, apps: { mode, names: [...new Set([...names, v])] } }); setMore(""); };
  return <div className="form-grid">
    <Pick label="Guests can cast" value={mode} options={[["any", "Any app"], ["except", "Any app except these"], ["only", "Only these apps"]]} onChange={(v) => change({ ...rule, apps: { mode: v as "any", names } })} wide />
    {mode !== "any" && <fieldset className="cx-plain span-2"><legend className="cx-label">{mode === "only" ? "Allowed apps" : "Blocked apps"}</legend><div className="cx-picks" style={{ marginTop: 0 }}>{list.map((a) => <label key={a} className="cx-tick"><input type="checkbox" checked={names.includes(a)} onChange={(e) => change({ ...rule, apps: { mode, names: e.target.checked ? [...names, a] : names.filter((n) => n !== a) } })} /><span>{a}</span></label>)}</div>
      <div className="cx-line" style={{ marginTop: 12, maxWidth: 420 }}><label className="field"><span>Another app</span><input className="input" value={more} maxLength={60} placeholder="Name shown on the TV" onChange={(e) => setMore(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} /></label><button type="button" className="btn" disabled={!more.trim()} onClick={add}>Add</button></div>
      {names.includes("Screen mirroring") !== (mode === "only") && <p className="cx-hint">Guests can’t mirror a phone or a browser tab, so an app can’t be shown that way either.</p>}</fieldset>}
    <Tick label="Limit the volume" checked={rule.maxVolume !== null} onChange={(on) => change({ ...rule, maxVolume: on ? 70 : null })} hint="Turned down when a guest goes above it. The TV’s own remote is not affected." />
    {rule.maxVolume !== null && <Num label="Loudest, %" min={0} max={100} value={rule.maxVolume} onChange={(maxVolume) => change({ ...rule, maxVolume })} />}
    <Tick label="Quieter at night" checked={!!rule.quiet} onChange={(on) => change({ ...rule, quiet: on ? { from: "22:00", to: "07:00", maxVolume: 35 } : null })} />
    {rule.quiet && <div className="cx-line span-2">{(["from", "to"] as const).map((k) => <label key={k} className="field"><span>{k === "from" ? "From" : "Until"}</span><input className="input" type="time" required value={rule.quiet![k]} onChange={(e) => change({ ...rule, quiet: { ...rule.quiet!, [k]: e.target.value } })} /></label>)}
      <Num label="Loudest, %" min={0} max={100} value={rule.quiet.maxVolume} onChange={(maxVolume) => change({ ...rule, quiet: { ...rule.quiet!, maxVolume } })} /></div>}
    <Tick label="Close an app that stays open" checked={rule.maxHours !== null} onChange={(on) => change({ ...rule, maxHours: on ? 8 : null })} hint="For a TV left playing in an empty room." />
    {rule.maxHours !== null && <Num label="After, hours" min={1} max={24} value={rule.maxHours} onChange={(maxHours) => change({ ...rule, maxHours })} />}
  </div>;
}

function GroupForm({ group, apps, onClose, done, remove, may }: { group: Group; apps: string[]; onClose: () => void; done: (g: Group) => void; remove?: () => void; may: boolean }) {
  const [name, setName] = useState(group.name), [rooms, setRooms] = useState(roomText(group.rooms)), [rule, setRule] = useState(group.rule), list = roomList(rooms);
  return <Drawer title={group.name || "New group"} onClose={onClose}>
    <fieldset className="cx-plain" disabled={!may}><div className="form-grid"><Text label="Name" value={name} onChange={setName} placeholder="Meeting rooms" wide /><Text label="Rooms" value={rooms} onChange={setRooms} placeholder="101-120, 305" hint={rooms.trim() && !list ? "Write rooms like 101-120, 305." : list ? list.length + (list.length === 1 ? " room" : " rooms") : "Ranges and single rooms, with commas between them."} wide /></div>
      <div style={{ marginTop: 20 }}><RuleForm rule={rule} apps={apps} change={setRule} /></div></fieldset>
    <div className="cx-actions">{remove && may && <button type="button" className="btn btn-danger" onClick={remove}>Remove</button>}<span className="cx-grow" /><button type="button" className="btn" onClick={onClose}>Cancel</button>{may && <button type="button" className="btn btn-primary" disabled={!name.trim() || !list} onClick={() => done({ ...group, name: name.trim(), rooms: list!, rule })}>Done</button>}</div>
    <p className="cx-hint">Save the rules on the page behind to put this into use.</p>
  </Drawer>;
}
