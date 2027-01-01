"use client";

import { useEffect, useState } from "react";
import { Panel, Table } from "../gateway/kit";
import s from "../security.module.css";
import OwnSignatures from "./OwnSignatures";
import Programs from "./Programs";
import { ACTIONS, Choice, Frame, useSecurity, type Action, type Ready } from "./useSecurity";

type Signature = { sid: number; title: string; category: string; severity: string; confidence: string; cve: string | null; action: Action; changed: boolean };
type Found = { total: number; items: Signature[]; categories: { id: string; total: number; watch: number; block: number }[] };
const still = { cursor: "default" } as const;

/** Security → Threat protection → Signatures. */
export default function Signatures() {
  const use = useSecurity(), { status, call } = use;
  const [q, setQ] = useState(""), [category, setCategory] = useState(""), [action, setAction] = useState(""), [page, setPage] = useState(0);
  const [found, setFound] = useState<Found | null>(null), [error, setError] = useState("");
  // Counts depend on the saved policy and the loaded rules, so both ask again.
  const saved = JSON.stringify([status?.policy.categories, status?.policy.signatures, status?.policy.ignored, status?.policy.threats, status?.rules.updated]);
  useEffect(() => {
    if (!status) return;
    let on = true;
    const timer = setTimeout(() => {
      const find = new URLSearchParams(Object.entries({ q, category, action, page: String(page) }).filter(([, v]) => v));
      call<Found>("/api/security/signatures?" + find).then((f) => { if (on) { setFound(f); setError(""); } }, (e: Error) => on && setError(e.message));
    }, 250);
    return () => { on = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, category, action, page, saved]);

  return <Frame use={use}>{({ status, policy, busy, edit, now }) => {
    const nameOf = (id: string) => status.categories.find((c) => c.id === id)?.name ?? id;
    const set = (sig: Signature, to: Action) => now((p) => {
      const { [sig.sid]: _, ...signatures } = p.signatures, ignored = p.ignored.filter((n) => n !== sig.sid);
      return to === "off" ? { signatures, ignored: [...ignored, sig.sid] } : { signatures: { ...signatures, [sig.sid]: to }, ignored };
    });
    const reset = (sig: Signature) => now((p) => { const { [sig.sid]: _, ...signatures } = p.signatures; return { signatures, ignored: p.ignored.filter((n) => n !== sig.sid) }; });
    const mine = policy.own && <OwnSignatures use={use as Ready} />;
    if (!status.rules.updated) return <>{mine}<Panel title="Signatures"><div className="empty">The threat rules arrive a few minutes after you turn on threat protection.</div></Panel></>;
    return <>
      {mine}
      {policy.threats === "off" && <p className="notice" style={{ margin: 0 }}>Threat protection is off, so none of these are checked yet.</p>}
      <Panel title="Categories" note="“Automatic” follows the setting for harmful traffic and leaves out signatures that often raise false alarms.">
        <Table head={["Category", "Signatures", "Blocking", "Reporting", "Treat as"]} empty="Loading…">{status.categories.map((c) => {
          const n = found?.categories.find((v) => v.id === c.id);
          return <tr key={c.id} style={still}><td style={{ whiteSpace: "normal" }}><strong>{c.name}</strong><span className={s.hint}>{c.note}</span></td>
            <td className="cx-num">{n ? n.total.toLocaleString() : "—"}</td><td className="cx-num">{n ? n.block.toLocaleString() : "—"}</td><td className="cx-num">{n ? n.watch.toLocaleString() : "—"}</td>
            <td><select className="input" aria-label={"Treat " + c.name + " as"} value={policy.categories[c.id] ?? ""} onChange={(e) => {
              const { [c.id]: _, ...rest } = policy.categories;
              edit({ categories: e.target.value ? { ...rest, [c.id]: e.target.value as Action } : rest });
            }}><option value="">Automatic</option>{Object.entries(ACTIONS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></td></tr>;
        })}</Table>
      </Panel>
      <Panel title="Find a signature" note="Search by name, number or CVE. A change here applies at once and wins over its category.">
        <div className={s.filters}>
          <label className="field"><span>Search</span><input className="input" type="search" value={q} placeholder="CVE-2021-44228" onChange={(e) => { setQ(e.target.value); setPage(0); }} /></label>
          <label className="field"><span>Category</span><select className="input" value={category} onChange={(e) => { setCategory(e.target.value); setPage(0); }}><option value="">All</option>{status.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label className="field"><span>Action</span><select className="input" value={action} onChange={(e) => { setAction(e.target.value); setPage(0); }}><option value="">All</option><option value="block">Block</option><option value="watch">Report only</option><option value="off">Off</option><option value="changed">Changed by staff</option></select></label>
        </div>
        {error ? <p className="notice notice-error cx-pad" role="alert">{error}</p> : <Table head={["Signature", "Severity", "Action"]} empty={found ? "No signature matches." : "Loading…"}>{(found?.items ?? []).map((sig) =>
          <tr key={sig.sid} style={still}><td style={{ whiteSpace: "normal" }}>{sig.title}<span className={s.hint}>{[sig.sid, nameOf(sig.category), sig.cve].filter(Boolean).join(", ")}</span></td>
            <td>{sig.severity}<span className={s.hint}>{sig.confidence} confidence</span></td>
            <td><div className={s.actions} style={{ flexWrap: "nowrap" }}><Choice hidden label={"Action for " + sig.title} value={sig.action} disabled={busy} options={[["off", "Off"], ["watch", "Report"], ["block", "Block"]]} onChange={(v) => void set(sig, v)} />
              {sig.changed && <button type="button" className="btn btn-sm" disabled={busy} aria-label={"Undo the change to " + sig.title} onClick={() => void reset(sig)}>Undo</button>}</div>{sig.changed && <span className={s.hint}>Changed by staff</span>}</td></tr>)}</Table>}
        {found && found.total > 50 && <div className={s.pager}><span>{(page * 50 + 1).toLocaleString()} to {Math.min(found.total, page * 50 + 50).toLocaleString()} of {found.total.toLocaleString()}</span>
          <button type="button" className="btn btn-sm" disabled={!page} onClick={() => setPage(page - 1)}>Previous</button><button type="button" className="btn btn-sm" disabled={(page + 1) * 50 >= found.total} onClick={() => setPage(page + 1)}>Next</button></div>}
      </Panel>
    </>;
  }}</Frame>;
}

/** Security → Threat protection → Downloads. */
export function Files() {
  const use = useSecurity();
  return <Frame use={use}>{({ status, policy, data, edit, nameOf, appName }) => {
    const stopped = data.events.apps.filter((a) => a.app.startsWith("file:"));
    return <>
      <Panel title="Blocked downloads" note="Choose what can’t be downloaded on each network. Files are recognised by their content where possible, so renaming one doesn’t help.">
        {!status.networks.length ? <div className="empty">No network with internet access is set up.</div> :
          <div className="table-wrap"><table className="dtable"><thead><tr><th>File type</th>{status.networks.map((n) => <th key={n.id} className={s.tick}>{nameOf(n.id)}</th>)}</tr></thead><tbody>
            {status.fileTypes.map((t) => <tr key={t.id} style={still}><td style={{ whiteSpace: "normal" }}><strong>{t.name}</strong><span className={s.hint}>{t.note}</span></td>
              {status.networks.map((n) => { const types = policy.files[n.id] ?? []; return <td key={n.id} className={s.tick}><label className={s.box}><input type="checkbox" aria-label={"Block " + t.name.toLowerCase() + " on " + nameOf(n.id)} checked={types.includes(t.id)}
                onChange={(e) => edit({ files: { ...policy.files, [n.id]: e.target.checked ? [...types, t.id] : types.filter((v) => v !== t.id) } })} /></label></td>; })}</tr>)}
          </tbody></table></div>}
        <p className="cx-hint cx-pad">Files on encrypted websites are only seen on networks with SSL inspection. {status.policy.tls.networks.length ? "It is on for " + status.policy.tls.networks.map(nameOf).join(", ") + "." : "It is off, so most downloads aren’t checked yet."}</p>
      </Panel>
      {policy.programs && <Programs use={{ ...use, data, status, policy }} />}
      {!!stopped.length && <Panel title="Stopped in the last 7 days"><Table head={["Type", "Network", "Times"]} empty="">{stopped.map((a) => <tr key={a.network + a.app} style={still}><td>{appName(a.app).replace("Downloads: ", "").replace(/^./, (c) => c.toUpperCase())}</td><td>{nameOf(a.network)}</td><td className="cx-num">{a.count.toLocaleString()}</td></tr>)}</Table></Panel>}
    </>;
  }}</Frame>;
}
