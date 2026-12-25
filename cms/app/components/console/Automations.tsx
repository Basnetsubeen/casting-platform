"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { api } from "../../lib/api";
import { ACTIONS, describe, fits, hasRoom, KINDS, LEVEL, LEVELS, RECIPES, type Action, type Do, type Kind, type Rule } from "../../lib/events";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import Drawer from "../Drawer";
import { netOptions, Num, Open, Panel, Pick, Table, Text, Tick } from "../gateway/kit";
import { useGateway } from "../gateway/GatewayProvider";
import { usePoll } from "./bits";

type Result = { do: Do | null; ok: boolean; text: string };
type Run = { id: string; at: string; title: string; state: "RUNNING" | "DONE" | "FAILED" | "TRIAL"; results: Result[]; automation?: { name: string } };
type Item = Rule & { id: string; updatedBy: string; day: number; last: Run | null };
type List = { items: Item[]; kinds: Kind[]; can: Do[] };
type Preview = { days: number; matched: number; missing: string[]; runs: { at: number; title: string; room?: string }[] };
const ROOT = "/api/ops/automations", STATE: Record<Run["state"], [string, string]> = { DONE: ["Done", "status-online"], FAILED: ["Problem", "status-offline"], TRIAL: ["Trial", ""], RUNNING: ["Running", ""] };
const when = (at: string | number) => new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const clock = (m?: number) => (m === undefined ? "" : `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`), minutes = (t: string) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : undefined);

/** System → Automations. When this happens in one product, do that in another. */
export default function Automations() {
  const { token } = useCmsAuth(), { plan } = useGateway();
  const [round, again] = useState(0), list = usePoll<List>(`${ROOT}?r=${round}`, 15_000), runs = usePoll<Run[]>(`${ROOT}/runs?r=${round}`, 15_000);
  const [edit, setEdit] = useState<{ id?: string; rule: Rule } | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const nets = plan ? netOptions(plan) : [], network = (id: string) => nets.find(([n]) => n === id)?.[1].split(",")[0] ?? id;
  const send = async (work: () => Promise<unknown>) => { setBusy(true); setError(""); try { await work(); again((n) => n + 1); return true; } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); } };
  const plain = ({ name, on, trial, when: w, actions, cooldown, perHour }: Rule): Rule => ({ name, on, trial, when: w, actions, cooldown, perHour });
  const change = (i: Item, part: Partial<Rule>) => send(() => api(token!, `${ROOT}/${i.id}`, { method: "PUT", body: { ...plain(i), ...part } }));
  const recipes = RECIPES.filter(({ rule: r }) => list?.kinds.includes(r.when.kind) && r.actions.every((a) => list.can.includes(a.do)) && !list.items.some((i) => i.name === r.name));
  const blank: Rule = { ...RECIPES[0].rule, name: "", when: { kind: list?.kinds[0] ?? "alert", count: 1, minutes: 10 }, actions: [] };
  return <>
    {error && !edit && <p className="notice notice-error" role="alert">{error}</p>}
    <Panel title="Automations" note="Checked every ten seconds, here in the hotel. They keep working without the internet." action={<button type="button" className="btn btn-primary btn-sm" disabled={!list} onClick={() => { setError(""); setEdit({ rule: blank }); }}><Plus size={15} /> New automation</button>}>
      <Table head={["Name", "When", "Then", "Last 24 hours", "State", ""]} empty={list === null ? "These can’t be read right now." : list ? "None yet. Start with one below." : "Loading…"}>
        {(list?.items ?? []).map((i) => <tr key={i.id} className={i.on ? undefined : "cx-off"} onClick={() => { setError(""); setEdit({ id: i.id, rule: plain(i) }); }}>
          <td><Open onClick={() => setEdit({ id: i.id, rule: plain(i) })}>{i.name}</Open></td><td style={{ whiteSpace: "normal" }}>{describe(i, network)}</td><td style={{ whiteSpace: "normal" }}>{i.actions.map((a) => ACTIONS[a.do].label).join(", ")}</td>
          <td><span className="cx-num">{i.day.toLocaleString()} {i.day === 1 ? "time" : "times"}</span>{i.last && <small className="cx-hint">Last {when(i.last.at)}</small>}</td>
          <td><span className={"status " + (i.on && !i.trial ? "status-online" : "")}>{!i.on ? "Off" : i.trial ? "On trial" : "On"}</span></td>
          <td onClick={(e) => e.stopPropagation()}><div className="cx-buttons">{i.on && i.trial && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void change(i, { trial: false })}>Go live</button>}<button type="button" className="btn btn-sm" disabled={busy} onClick={() => void change(i, { on: !i.on })}>{i.on ? "Turn off" : "Turn on"}</button></div></td></tr>)}
      </Table>
    </Panel>
    {!!recipes.length && <Panel title="Start with one of these" note="Each starts on trial. It writes down what it would do, and does nothing until you say so."><div className="au-recipes">{recipes.map(({ rule: r, note }) => <button key={r.name} type="button" onClick={() => { setError(""); setEdit({ rule: r }); }}>
      <strong>{r.name}</strong><span>{describe(r, network)}. {r.actions.map((a) => ACTIONS[a.do].label).join(", ")}.</span><small>{note}</small></button>)}</div></Panel>}
    <Panel title="What they did"><Table head={["When", "Automation", "Because", "Result", ""]} empty={runs === null ? "This can’t be read right now." : "Nothing yet."}>
      {(runs ?? []).slice(0, 50).map((r) => <tr key={r.id} style={{ cursor: "default" }}><td>{when(r.at)}</td><td>{r.automation?.name}</td><td style={{ whiteSpace: "normal" }}>{r.title}</td>
        <td style={{ whiteSpace: "normal" }}>{r.state === "TRIAL" ? "Would have run." : r.results.map((x, n) => <span key={n} className="cx-line-item">{x.do ? ACTIONS[x.do].label + ": " : ""}{x.text}</span>)}</td><td><span className={"status " + STATE[r.state][1]}>{STATE[r.state][0]}</span></td></tr>)}</Table></Panel>
    {edit && list && <Edit key={edit.id ?? edit.rule.name} start={edit.rule} fresh={!edit.id} list={list} nets={nets} error={error} busy={busy} token={token!} onClose={() => setEdit(null)}
      onRemove={async () => { if (confirm(`Remove “${edit.rule.name}”? What it did is removed too.`) && (await send(() => api(token!, `${ROOT}/${edit.id}`, { method: "DELETE" })))) setEdit(null); }}
      onSave={async (r) => { if (await send(() => api(token!, edit.id ? `${ROOT}/${edit.id}` : ROOT, { method: edit.id ? "PUT" : "POST", body: r }))) setEdit(null); }} />}
  </>;
}

function Edit({ start, fresh, list, nets, error, busy, token, onSave, onRemove, onClose }: { start: Rule; fresh: boolean; list: List; nets: [string, string][]; error: string; busy: boolean; token: string; onSave: (r: Rule) => void; onRemove: () => void; onClose: () => void }) {
  const [r, set] = useState(start), [tried, setTried] = useState<Preview | string | null>(null), w = r.when;
  const put = (part: Partial<Rule>) => { set({ ...r, ...part }); setTried(null); }, whenever = (part: Partial<Rule["when"]>) => put({ when: { ...w, ...part } });
  const act = (d: Do, part: object) => put({ actions: r.actions.map((a) => (a.do === d ? ({ ...a, ...part } as Action) : a)) });
  const most = (kind: Kind) => (kind.startsWith("guest.") ? 500 : 60);
  const choose = (kind: Kind) => put({ perHour: Math.min(r.perHour, most(kind)), when: { count: w.count, minutes: w.minutes, from: w.from, to: w.to, kind }, actions: r.actions.filter((a) => fits(kind, a.do)).map((a) => (a.do === "message" && !hasRoom(kind) ? { ...a, rooms: "all" as const } : a)) });
  const test = async () => { setTried("Looking at the last week…"); try { setTried(await api<Preview>(token, ROOT + "/preview", { method: "POST", body: { ...r, name: r.name || "Test" } })); } catch (e) { setTried((e as Error).message); } };
  return <Drawer title={fresh ? "New automation" : r.name} onClose={onClose}>
    <div className="form-grid">
      <Text label="Name" wide value={r.name} placeholder="Cut off infected devices" onChange={(name) => put({ name })} />
      <h3 className="span-2 au-step">When this happens</h3>
      <Pick label="Event" wide value={w.kind} options={list.kinds.map((k) => [k, KINDS[k]])} onChange={(k) => choose(k as Kind)} />
      <Pick label="Severity" value={w.level ?? "info"} options={LEVELS.map((l) => [l, l === "info" ? "Any" : l === "critical" ? "Critical only" : LEVEL[l][0] + " or worse"])} onChange={(l) => whenever({ level: l === "info" ? undefined : (l as "high") })} />
      {["threat", "device.unknown"].includes(w.kind) && <Pick label="Network" none="Any network" value={w.network ?? ""} options={nets} onChange={(n) => whenever({ network: n || undefined })} />}
      <Text label="With this text" value={w.text ?? ""} placeholder="Any" onChange={(t) => whenever({ text: t || undefined })} />
      <Num label="Times" value={w.count} min={1} max={100} onChange={(count) => whenever({ count })} hint={w.count > 1 ? "For the same device or room" : undefined} />
      {w.count > 1 && <Num label="Within minutes" value={w.minutes} min={1} max={1440} onChange={(m) => whenever({ minutes: m })} />}
      <label className="field"><span>Only from</span><input className="input" type="time" value={clock(w.from)} onChange={(e) => whenever({ from: minutes(e.target.value), to: e.target.value ? w.to ?? 0 : undefined })} /></label>
      <label className="field"><span>Until</span><input className="input" type="time" value={clock(w.to)} disabled={w.from === undefined} onChange={(e) => whenever({ to: minutes(e.target.value) ?? 0 })} /></label>
      <h3 className="span-2 au-step">Do this</h3>
      {(Object.keys(ACTIONS) as Do[]).filter((d) => fits(w.kind, d) && list.can.includes(d)).map((d) => { const a = r.actions.find((x) => x.do === d); return <div key={d} className="span-2 au-action">
        <Tick label={ACTIONS[d].label} hint={ACTIONS[d].note} checked={!!a} onChange={(on) => put({ actions: on ? [...r.actions, { ...ACTIONS[d].start, ...(d === "message" && !hasRoom(w.kind) ? { rooms: "all" } : {}) } as Action] : r.actions.filter((x) => x.do !== d) })} />
        {a?.do === "isolate" && <div className="form-grid"><Pick label="It comes back" value={a.minutes === null ? "review" : "time"} options={[["review", "When someone decides under Review"], ["time", "After a set time"]]} onChange={(v) => act(d, { minutes: v === "review" ? null : 60 })} />{a.minutes !== null && <Num label="Minutes" value={a.minutes} min={5} max={1440} onChange={(m) => act(d, { minutes: m })} />}</div>}
        {a?.do === "screen" && <div className="form-grid"><Text label="Message" wide value={a.text} onChange={(text) => act(d, { text })} /><Num label="For minutes" value={a.minutes} min={1} max={720} onChange={(m) => act(d, { minutes: m })} /></div>}
        {a?.do === "message" && <div className="form-grid"><Text label="Title" value={a.title} onChange={(title) => act(d, { title })} /><Pick label="To" value={a.rooms} options={[...(hasRoom(w.kind) ? [["event", "The room it happened in"] as [string, string]] : []), ["all", "Every occupied room"]]} onChange={(rooms) => act(d, { rooms })} /><Text label="Message" wide value={a.body} onChange={(body) => act(d, { body })} /></div>}
        {a?.do === "task" && <div className="form-grid"><Text label="Job" wide value={a.title} placeholder="Check the Chromecast" onChange={(title) => act(d, { title })} /></div>}
      </div>; })}
      <h3 className="span-2 au-step">Limits</h3>
      <Num label="Wait before repeating, minutes" value={r.cooldown} min={5} max={1440} onChange={(cooldown) => put({ cooldown })} hint="For the same device or room" />
      <Num label="At most each hour" value={r.perHour} min={1} max={most(w.kind)} onChange={(perHour) => put({ perHour })} />
      <Tick label="On" checked={r.on} onChange={(on) => put({ on })} />
      <Tick label="Trial" hint="Write down what it would do, and do nothing." checked={r.trial} onChange={(trial) => put({ trial })} />
    </div>
    <div className="au-test"><button type="button" className="btn btn-sm" disabled={!r.actions.length} onClick={() => void test()}>Try it on the last 7 days</button>
      {typeof tried === "string" ? <p role="status">{tried}</p> : tried && <div role="status"><p>{tried.missing.length ? "Part of the last week can’t be read right now. " : ""}{tried.runs.length ? `It would have run ${tried.runs.length === 50 ? "at least 50" : tried.runs.length} ${tried.runs.length === 1 ? "time" : "times"}, for ${tried.matched} matching ${tried.matched === 1 ? "event" : "events"}.` : tried.matched ? "It matched, but never often enough to run." : "Nothing in the last week matches."}</p>
        <ul>{tried.runs.slice(0, 5).map((x, i) => <li key={i}><time>{when(x.at)}</time> {x.title}{x.room ? `, room ${x.room}` : ""}</li>)}</ul></div>}</div>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    <div className="cx-actions">{!fresh && <button type="button" className="btn btn-danger" disabled={busy} onClick={onRemove}>Remove</button>}<span className="cx-grow" /><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy} onClick={() => onSave(r)}>Save</button></div>
  </Drawer>;
}
