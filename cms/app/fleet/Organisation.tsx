import { TransferReview, reviewMessage } from "./TransferReview";
import { useMemo, useState } from "react";
import { Building2, ChevronDown, ChevronRight, Globe2, Layers, Plus, Tag } from "lucide-react";
import Drawer from "../components/Drawer";
import { usePoll } from "../components/console/bits";
import { Net3d, useSolid } from "../components/scene/View";
import type { Client } from "./Dashboard";
import { indexTree, orgMap, type HotelNow, KINDS, type Index, type Kind, type Tree, type Unit } from "./tree";
import { plural } from "../lib/live";

export const UNIT_ICON = { REGION: Globe2, CLIENT: Building2, BRAND: Tag, GROUP: Layers };
const REGIONS = ["APAC", "EMEA", "Europe", "America"];
/** What usually comes next below each type. Any other type can still be chosen. */
const NEXT: Record<Kind, Kind> = { REGION: "CLIENT", CLIENT: "BRAND", BRAND: "GROUP", GROUP: "GROUP" };
const hotels = (n: number) => plural(n, "hotel");

type Draft = { unit?: Unit; parentId: string | null };
function UnitEditor({ draft, index, call, close, saved }: { draft: Draft; index: Index; call: Client; close: () => void; saved: (reviewed?: boolean) => void }) {
  const { unit } = draft;
  const [name, setName] = useState(unit?.name ?? ""), [parentId, setParent] = useState(draft.parentId);
  const [kind, setKind] = useState<Kind>(unit?.kind ?? (draft.parentId ? NEXT[index.unit(draft.parentId)!.kind] : "REGION"));
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [sure, setSure] = useState(false);
  const inHere = unit ? index.count(unit.id) : 0, parts = unit ? index.children(unit.id).length : 0;
  const used = new Set(index.children(parentId).map((u) => u.name.toLowerCase()));
  const ideas = kind === "REGION" && !unit ? REGIONS.filter((r) => !used.has(r.toLowerCase())) : [];
  async function send(path: string, body: object) {
    setBusy(true);
    setError("");
    try { await call("/portfolio/units" + path, body, AbortSignal.timeout(20000)); saved(); close(); }
    catch (e) { setError((e as Error).message); setBusy(false); }
  }
  const blocked = parts ? "Move or delete what is inside it first." : inHere ? "Move its hotels somewhere else first."
    : unit?.accounts ? "It limits " + (unit.accounts === 1 ? "1 account" : unit.accounts + " accounts") + ". Change that under Users first." : "";
  return <Drawer title={unit ? unit.name : "Add to the organisation"} onClose={close}>
    <form className="cx-stack" onSubmit={(e) => { e.preventDefault(); if (!unit) send("", { name, kind, parentId }); }}>
      <label className="field"><span>Type</span>
        <select disabled={busy} className="input" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
          {Object.entries(KINDS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></label>
      <label className="field"><span>Name</span>
        <input disabled={busy} className="input" autoFocus required maxLength={64} value={name} onChange={(e) => setName(e.target.value)} /></label>
      {!!ideas.length && <div className="cx-buttons" role="group" aria-label="Common regions">{ideas.map((r) => <button key={r} type="button" className="btn btn-sm" onClick={() => setName(r)}>{r}</button>)}</div>}
      <label className="field"><span>Inside</span>
        <select disabled={busy} className="input" value={parentId ?? ""} onChange={(e) => setParent(e.target.value || null)}>
          <option value="">Top level</option>
          {index.places.filter(([id]) => !unit || !index.path(id).some((p) => p.id === unit.id)).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select></label>
      {unit && parentId !== unit.parentId && inHere > 0 && <p className="notice">Moving it changes who can see its {hotels(inHere)}. Accounts limited to the old place lose them, and accounts limited to the new place gain them.</p>}
      {unit && name.trim() !== unit.name && kind !== "GROUP" && <p className="cx-hint">Accounts limited to this part keep their access. Accounts limited by an older name filter don’t follow a new name.</p>}
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {unit ? <TransferReview key={JSON.stringify([name, kind, parentId])} path={"/portfolio/units/" + unit.id}
        body={{ name, kind, parentId }} disabled={!name.trim()} call={call} label="Save changes" lock={setBusy}
        busy={busy} done={(reviewed) => { saved(reviewed); close(); }} />
        : <button className="btn btn-primary" disabled={busy || !name.trim()}>{busy ? "Saving…" : "Add"}</button>}
    </form>
    {unit && <section className="fo-delete">
      <h3 className="cx-subhead">Delete</h3>
      {blocked ? <p className="cx-hint">{blocked}</p> : sure
        ? <div className="cx-buttons"><button type="button" className="btn btn-danger" disabled={busy} onClick={() => send("/" + unit.id + "/delete", {})}>Delete {unit.name}</button>
          <button type="button" className="btn" disabled={busy} onClick={() => setSure(false)}>Keep it</button></div>
        : <button type="button" className="btn" onClick={() => setSure(true)}>Delete this part</button>}
    </section>}
  </Drawer>;
}

/** Regions, clients, brands and hotels in 3D, each with how it is now. A part opens its settings, a hotel its page. */
function OrganisationMap({ index, edit, showHotel }: { index: Index; edit: (u: Unit) => void; showHotel: (id: string) => void }) {
  const { solid, lost, button } = useSolid(), now = usePoll<{ hotels: (HotelNow & { id: string })[] }>("/api/fleet/now", 30_000);
  const map = useMemo(() => orgMap(index, new Map((now?.hotels ?? []).map((h) => [h.id, h]))), [index, now]);
  if (map.shape.length < 2 || !button) return null;
  return <section className="panel"><div className="panel-head"><div><h2 className="panel-title">The organisation now</h2><p className="cx-hint">{now === null ? "How the hotels are can’t be read right now." : "Each part shows how its hotels are. Choose a part to change it, or a hotel to open it."}{map.left ? ` ${map.left.toLocaleString("en")} hotels without a known fault are only counted.` : ""}</p></div>{button}</div>
    {solid && <Net3d shape={map.shape} knots={map.knots} lost={lost} label={`The organisation with ${index.places.length} parts.`} open={(key) => { const id = key.slice(2), u = key.startsWith("u:") && index.unit(id); if (u) edit(u); else if (key.startsWith("h:")) showHotel(id); }} />}</section>;
}

/** Where every hotel belongs: regions, clients, brands and units, nested in any order. */
export function Organisation({ call, tree, changed, showHotel }: { call: Client; tree: Tree | null | undefined; changed: () => void; showHotel: (id: string) => void }) {
  const index = useMemo(() => tree && indexTree(tree), [tree]);
  const [opened, setOpened] = useState<Set<string>>(), [q, search] = useState("");
  const [draft, edit] = useState<Draft>();
  const [picked, pick] = useState<Set<string>>(new Set()), [to, setTo] = useState("");
  const [busy, setBusy] = useState(false), [note, setNote] = useState<{ text: string; bad?: boolean }>();
  const head = <header className="cx-head fl-flex"><div><h1>Organisation</h1>
    <p>Arrange hotels by region, client, brand or your own units. Accounts can be limited to any part, and see everything inside it.</p></div>
    {index && <button type="button" className="btn btn-primary" onClick={() => edit({ parentId: null })}><Plus size={17} aria-hidden /> Add region or client</button>}</header>;
  if (!tree || !index) return <>{head}<section className="panel"><div className="empty">{tree === null
    ? <><p role="alert">Couldn’t load the organisation.</p><button type="button" className="btn" onClick={changed}>Try again</button></> : "Loading…"}</div></section></>;

  const needle = q.trim().toLowerCase(), hit = (...v: string[]) => v.some((s) => s.toLowerCase().includes(needle));
  // A small organisation starts open. A large one shows its top level.
  const open = opened ?? new Set(tree.units.filter((u) => tree.units.length + tree.rows.length <= 60 || !u.parentId).map((u) => u.id));
  const toggle = (id: string) => { const s = new Set(open); if (!s.delete(id)) s.add(id); setOpened(s); };
  const shown = new Set<string>();
  if (needle) {
    for (const u of tree.units) if (hit(u.name)) for (const p of index.path(u.id)) shown.add(p.id);
    for (const h of tree.rows) if (hit(h.name, h.id)) for (const p of index.path(h.unitId)) shown.add(p.id);
  }
  const lines: React.ReactNode[] = [];
  const walk = (parent: string | null, depth: number) => {
    const indent = { paddingLeft: 8 + depth * 24 };
    for (const u of index.children(parent)) {
      if (needle && !shown.has(u.id)) continue;
      const Mark = UNIT_ICON[u.kind], empty = !index.children(u.id).length && !index.hotels(u.id).length, out = !!needle || open.has(u.id);
      lines.push(<tr key={u.id}>
        <td><div className="fo-name" style={indent}>
          {empty || needle ? <span className="fo-gap" /> : <button type="button" className="icon-btn" aria-expanded={out} aria-label={(out ? "Collapse " : "Expand ") + u.name} onClick={() => toggle(u.id)}>{out ? <ChevronDown size={17} /> : <ChevronRight size={17} />}</button>}
          <Mark size={17} aria-hidden /><button type="button" className="cx-open" title="Rename, move or delete" onClick={() => edit({ unit: u, parentId: u.parentId })}>{u.name}</button></div></td>
        <td>{KINDS[u.kind]}</td><td className="cx-num">{index.count(u.id).toLocaleString()}</td><td className="cx-num">{u.accounts || "None"}</td>
        <td className="fo-act"><button type="button" className="btn btn-sm" onClick={() => edit({ parentId: u.id })}>Add inside<span className="fo-hide"> {u.name}</span></button></td></tr>);
      if (out) walk(u.id, depth + 1);
    }
    for (const h of index.hotels(parent)) {
      if (needle && !hit(h.name, h.id)) continue;
      lines.push(<tr key={"h-" + h.id} data-picked={picked.has(h.id) || undefined}>
        <td><div className="fo-name" style={indent}><input type="checkbox" disabled={busy} aria-label={"Choose " + h.name} checked={picked.has(h.id)}
          onChange={() => { const s = new Set(picked); if (!s.delete(h.id)) s.add(h.id); pick(s); }} />
          <button type="button" className="cx-open fo-hotel" title={h.id} onClick={() => showHotel(h.id)}>{h.name}</button></div></td>
        <td>Hotel</td><td /><td /><td /></tr>);
    }
  };
  walk(null, 0);
  const batch = [...picked].sort().slice(0, 500);
  function moved(reviewed: boolean) {
    setNote({ text: reviewed ? reviewMessage : "Processed " + hotels(batch.length) + "." });
    pick(new Set([...picked].filter((id) => !batch.includes(id))));
    if (batch.length === picked.size) setTo("");
    changed();
  }
  return <>{head}
    {note && <p className={"notice" + (note.bad ? " notice-error" : "")} role={note.bad ? "alert" : "status"}>{note.text}</p>}
    <OrganisationMap index={index} edit={(unit) => edit({ unit, parentId: unit.parentId })} showHotel={showHotel} />
    <section className="panel fo">
      <div className="panel-head"><input className="input" type="search" aria-label="Find a part or hotel" placeholder="Find a part or hotel" value={q} onChange={(e) => search(e.target.value)} />
        <span className="cx-hint">{hotels(tree.rows.length)} in {tree.units.length.toLocaleString()} {tree.units.length === 1 ? "part" : "parts"}</span></div>
      {picked.size > 0 && <div className="fo-move" role="group" aria-label="Move hotels"><strong>{hotels(picked.size)} chosen</strong>
        <select className="input" aria-label="Move to" disabled={busy} value={to} onChange={(e) => setTo(e.target.value)}><option value="">Move to…</option>{index.places.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
        <button type="button" className="btn" disabled={busy} onClick={() => pick(new Set())}>Clear</button>
        {picked.size > 500 && <span className="cx-hint">Reviewing the first 500 by hotel ID. Remaining hotels stay selected for the next review.</span>}
        <TransferReview key={JSON.stringify([batch, to])} call={call} disabled={!to} busy={busy} lock={setBusy}
          path="/portfolio/move" body={{ hotels: batch, unitId: to }} done={moved} label={"Move " + hotels(batch.length)} />
      </div>}
      {lines.length ? <div className="table-wrap"><table className="dtable"><thead><tr><th>Name</th><th>Type</th><th>Hotels</th><th>Limited accounts</th><th><span className="fo-hide">Add</span></th></tr></thead><tbody>{lines}</tbody></table></div>
        : <div className="empty">{needle ? "Nothing matches." : "Add your first region, such as APAC or EMEA. Then add clients, brands and hotels inside it."}</div>}
    </section>
    {draft && <UnitEditor key={draft.unit?.id ?? "new-" + draft.parentId} draft={draft} index={index} call={call} close={() => edit(undefined)} saved={(reviewed) => {
      setNote(reviewed ? { text: reviewMessage } : undefined);
      if (draft.parentId) setOpened(new Set([...open, draft.parentId]));
      changed();
    }} />}
  </>;
}
