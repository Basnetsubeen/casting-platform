import { useCallback, useEffect, useMemo, useState } from "react";
import { Open, Panel, Pick, Table, Text, Tick } from "../components/gateway/kit";
import SaveDrawer from "../components/wifi/SaveDrawer";
import { api } from "../lib/api";
import { UPDATE_STEP, type UpdateStep } from "../lib/updates";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { indexTree, type Tree } from "./tree";

type Step = UpdateStep | "none" | "unknown";
type Release = { version: string; url: string; notes: string; unitId: string | null; first: { id: string; name: string }[]; wait: number | null; state: "first" | "all" | "stopped"; reason: string | null; holding: string | null; changedBy: string; changedAt: string; counts: Partial<Record<Step, number>> };
type Data = { releases: Release[]; running: Record<string, number>; able: string[]; hotels: { id: string; name: string; received: string | null; step: UpdateStep; version: string | null; release: string | null; problem: string | null; percent: number | null }[] };
const path = "/api/fleet/releases";
const COUNT: Record<Step, [string, string]> = { ...UPDATE_STEP, none: ["Not started", "status-unknown"], unknown: ["Can’t be updated from here", "status-unknown"] };
const SHOWN: Step[] = ["done", "downloading", "installing", "waiting", "restarting", "checking", "returned", "refused", "paired", "unsupported", "none", "unknown"];
const when = (t: string) => new Date(t).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const plural = (n: number) => n.toLocaleString() + (n === 1 ? " hotel" : " hotels");

/** System releases on their way to the hotels: a few first, then everyone. */
export function Updates({ tree, showHotel }: { tree: Tree | null | undefined; showHotel: (id: string) => void }) {
  const { token } = useCmsAuth();
  const index = useMemo(() => tree && indexTree(tree), [tree]);
  const [data, setData] = useState<Data | null>(), [adding, add] = useState(false), [note, say] = useState<{ text: string; bad?: boolean }>(), [busy, work] = useState("");
  const load = useCallback(() => (token ? api<Data>(token, path).then(setData, () => setData((old) => old ?? null)) : Promise.resolve()), [token]);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 15_000); return () => clearInterval(t); }, [load]);
  const place = (id: string | null) => (!id ? "Every hotel" : index?.path(id).map((u) => u.name).join(" / ") || "A part that was removed");
  const act = async (r: Release, ask: string, done: string, init: { method: string; body?: unknown }) => {
    if (!confirm(ask)) return;
    work(r.version); say(undefined);
    try { await api(token!, `${path}/${r.version}`, init); say({ text: done }); await load(); } catch (e) { say({ text: (e as Error).message, bad: true }); await load(); }
    work("");
  };
  const versions = data ? Object.entries(data.running).sort((a, b) => b[1] - a[1]) : [];
  return <><header className="cx-head"><h1>System updates</h1><p>Send a release to a few hotels first. The rest follow once those have run it without trouble. Each hotel downloads it at once and restarts between 02:00 and 05:00 by its own clock. A device that doesn’t come up well goes back to its earlier release by itself, and that stops the release here.</p></header>
    {note && <p className={"notice" + (note.bad ? " notice-error" : " notice-ok")} role={note.bad ? "alert" : "status"}>{note.text}</p>}
    <Panel title="Releases" note={versions.length ? "Running now: " + versions.map(([v, n]) => `${v === "unknown" ? "not reported" : v} at ${plural(n)}`).join(", ") + "." : undefined}
      action={<button type="button" className="btn btn-primary btn-sm" disabled={!data || !index} onClick={() => add(true)}>Add release</button>}>
      {!data ? <div className="empty">{data === null ? <><p role="alert">Couldn’t load the releases.</p><button type="button" className="btn" onClick={() => void load()}>Try again</button></> : <p>Loading…</p>}</div>
        : <Table head={["Release", "Where", "State", "Hotels", ""]} empty="No releases yet. Add one when a new version is signed and ready to download.">{data.releases.map((r) => <tr key={r.version}>
          <td style={{ whiteSpace: "normal" }}><strong>{r.version}</strong>{r.notes && <small className="cx-hint" style={{ display: "block", maxWidth: 260 }}>{r.notes}</small>}</td>
          <td style={{ whiteSpace: "normal", minWidth: 130 }}>{r.state === "all" ? place(r.unitId) : r.first.map((h) => h.name).join(", ")}{r.state === "first" && <small className="cx-hint" style={{ display: "block" }}>Then: {place(r.unitId)}</small>}</td>
          <td style={{ whiteSpace: "normal", minWidth: 150 }}><span className={"status " + (r.state === "all" ? "status-online" : r.state === "first" ? "status-degraded" : r.reason ? "status-offline" : "status-unknown")}>{r.state === "all" ? "Open to all" : r.state === "first" ? "First hotels" : "Stopped"}</span>
            <small className="cx-hint" style={{ display: "block", maxWidth: 300 }}>{r.reason ?? r.holding ?? `By ${r.changedBy === "Automatic" ? "the hub itself" : r.changedBy}, ${when(r.changedAt)}`}</small></td>
          <td style={{ whiteSpace: "normal", minWidth: 180 }}><div className="st-counts">{SHOWN.filter((k) => r.counts[k] && (r.state !== "stopped" || (k !== "none" && k !== "unknown"))).map((k) => <span key={k} className={"status " + COUNT[k][1]}>{COUNT[k][0]} {r.counts[k]!.toLocaleString()}</span>)}</div></td>
          <td><div className="cx-actions" style={{ marginTop: 0, flexWrap: "nowrap" }}>
            {r.state === "first" && <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => void act(r, `Open ${r.version} to ${place(r.unitId).toLowerCase() === "every hotel" ? "every hotel" : "all of " + place(r.unitId)} now? ${r.holding ?? ""}`, `${r.version} is open to all. Hotels start within about a minute.`, { method: "PUT", body: { state: "all" } })}>Open to all</button>}
            {r.state !== "stopped" && <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => void act(r, `Stop ${r.version}? Hotels that already run it keep it. The others drop it.`, `${r.version} is stopped.`, { method: "PUT", body: { state: "stopped" } })}>Stop</button>}
            {r.state === "stopped" && !r.reason && <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => void act(r, `Send ${r.version} to its first hotels again?`, `${r.version} is with its first hotels again.`, { method: "PUT", body: { state: "first" } })}>Start again</button>}
            {r.state === "stopped" && <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => void act(r, `Remove ${r.version} from this list?`, `${r.version} is removed.`, { method: "DELETE" })}>Remove</button>}
          </div></td></tr>)}</Table>}
    </Panel>
    {!!data?.hotels.length && <Panel title="Hotels on their way" note="Those that need someone come first."><Table head={["Hotel", "Runs", "Gets", "Step", "Last report"]} empty="">{data.hotels.map((h) => <tr key={h.id} onClick={() => showHotel(h.id)}>
      <td><Open onClick={() => showHotel(h.id)}>{h.name}</Open></td><td>{h.release ?? "Not reported"}</td><td>{h.version ?? "Nothing"}</td>
      <td style={{ whiteSpace: "normal" }}><span className={"status " + UPDATE_STEP[h.step][1]}>{UPDATE_STEP[h.step][0]}{h.percent !== null && ` ${h.percent}%`}</span>{h.problem && <small className="cx-hint" style={{ display: "block" }}>{h.problem}</small>}</td>
      <td>{h.received ? when(h.received) : "Never"}</td></tr>)}</Table></Panel>}
    {adding && data && index && <Add tree={tree!} able={new Set(data.able)} close={() => { add(false); void load(); }} token={token!} />}
  </>;
}

function Add({ tree, able, close, token }: { tree: Tree; able: Set<string>; close: () => void; token: string }) {
  const index = useMemo(() => indexTree(tree), [tree]);
  const [f, set] = useState({ version: "", url: "", notes: "", unitId: "all", first: [] as string[], wait: "24" }), [q, find] = useState("");
  const put = (patch: Partial<typeof f>) => set((old) => ({ ...old, ...patch }));
  const inside = tree.rows.filter((h) => able.has(h.id) && (f.unitId === "all" || index.path(h.unitId).some((u) => u.id === f.unitId)));
  const needle = q.trim().toLowerCase(), rows = inside.filter((h) => f.first.includes(h.id) || !needle || h.name.toLowerCase().includes(needle)).sort((a, b) => Number(f.first.includes(b.id)) - Number(f.first.includes(a.id)) || a.name.localeCompare(b.name));
  const save = async () => {
    if (!f.first.length) throw new Error("Choose at least one hotel to go first.");
    await api(token, path, { method: "POST", body: { version: f.version.trim(), url: f.url.trim(), notes: f.notes, unitId: f.unitId === "all" ? null : f.unitId, first: f.first, wait: f.wait === "ask" ? null : Number(f.wait) } });
  };
  return <SaveDrawer title="Add release" onClose={close} save={save}><div className="cx-stack">
    <Text label="Version" value={f.version} onChange={(version) => put({ version })} placeholder="1.4.0" required hint="Exactly as it was signed. A file that holds another version is refused." />
    <Text label="Download address" value={f.url} onChange={(url) => put({ url })} placeholder="https://" required hint="The signed .raucb file. Its signature has to sit beside it, with .mldsa added to the name." />
    <Text label="What is new" value={f.notes} onChange={(notes) => put({ notes })} />
    <Pick label="Hotels" value={f.unitId} options={[["all", "Every hotel"], ...index.places.map(([id, name]) => [id, name] as [string, string])]} onChange={(unitId) => put({ unitId, first: [] })} />
    <fieldset className="cx-plain"><legend className="cx-label">These go first</legend>
      {inside.length > 8 && <input className="input" style={{ width: "100%" }} type="search" aria-label="Find a hotel" placeholder="Find a hotel" value={q} onChange={(e) => find(e.target.value)} />}
      {rows.slice(0, Math.max(8, f.first.length)).map((h) => <Tick key={h.id} label={h.name} checked={f.first.includes(h.id)} onChange={(on) => put({ first: on ? [...f.first, h.id] : f.first.filter((x) => x !== h.id) })} />)}
      <p className="cx-hint">{!inside.length ? "No hotel here can be updated from the hub yet." : rows.length > 8 ? `${(rows.length - Math.max(8, f.first.length)).toLocaleString()} more. Search to find them.` : "Choose hotels where someone can help if it goes wrong."}</p></fieldset>
    <Pick label="Then everyone" value={f.wait} options={[["24", "After a day without trouble"], ["72", "After three days without trouble"], ["168", "After a week without trouble"], ["ask", "When I say so"]]} onChange={(wait) => put({ wait })} hint="It waits longer while a first hotel is offline or has a low health score." />
  </div></SaveDrawer>;
}
