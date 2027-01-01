"use client";

import { useEffect, useState } from "react";
import { Panel, Table } from "../gateway/kit";
import s from "../security.module.css";
import { Check, time, type Ready } from "./useSecurity";

type Program = { sha256: string; name: string; size: number; at: number; last: number; count: number; network: string; device: { ip: string; mac: string | null }; host: string | null; blocked: boolean; list: string | null; decision: { what: "ok" | "block"; by: string; at: number } | null };
const size = (n: number) => (n < 1_000_000 ? Math.max(1, Math.round(n / 1000)) + " KB" : (n / 1_000_000).toFixed(1) + " MB");
const stateOf = (p: Program) => p.blocked ? ["status-online", "Blocked"] : p.decision ? ["", "Allowed"] : p.list ? ["status-offline", "On a list"] : ["status-degraded", "New"];

/** Every program that came in on the hotel's own networks, known by its fingerprint. */
export default function Programs({ use }: { use: Ready }) {
  const { status, policy, edit, call, act, busy, nameOf } = use, own = status.networks.filter((n) => n.mayOpen), on = !!status.policy.programs!.length;
  const [list, setList] = useState<Program[] | null>(null), [error, setError] = useState(""), [find, setFind] = useState("");
  // `status` is a new object after every refresh of the page, so this follows it.
  useEffect(() => { call<Program[]>("/api/security/programs").then((l) => { setList(l); setError(""); }).catch((e: Error) => setError(e.message)); }, [status]); // eslint-disable-line react-hooks/exhaustive-deps
  const decide = (p: Program, decision: "ok" | "block" | null) => act(() => call("/api/security/programs/" + p.sha256, "PUT", { decision }));
  const q = find.trim().toLowerCase(), found = (list ?? []).filter((p) => !q || [p.name, p.host, p.device.ip, p.sha256, p.list].some((v) => v?.toLowerCase().includes(q)))
    .sort((a, b) => Number(!!a.decision) - Number(!!b.decision) || b.last - a.last);
  return <Panel title="Programs people downloaded" note="Takes the fingerprint of every program and script that arrives, so one that turns out to be harmful can be blocked and its device found. The files themselves are never kept.">
    <div className={s.body}>
      {!own.length ? <p className="muted">No staff or private network is set up. Guests’ downloads are never followed.</p> : <fieldset><legend>Follow downloads on</legend>{own.map((n) => <Check key={n.id} label={nameOf(n.id)} checked={policy.programs!.includes(n.id)}
        hint={policy.tls.networks.includes(n.id) ? undefined : "SSL inspection is off here, so programs from encrypted websites aren’t seen."} onChange={(v) => edit({ programs: v ? [...policy.programs!, n.id] : policy.programs!.filter((x) => x !== n.id) })} />)}
        <span className={s.hint}>Whole downloads are read while this is on, which needs more processor time. Guests’ downloads are never followed.</span></fieldset>}
      {(list?.length ?? 0) > 10 && <label className="field"><span>Find a program</span><input className="input" type="search" value={find} placeholder="Name, website, device or fingerprint" onChange={(e) => setFind(e.target.value)} /></label>}
    </div>
    {error ? <p className="notice notice-error cx-pad" role="alert">{error}</p> : <Table head={["Program", "Came from", "Last download", "State", ""]} empty={!list ? "Loading…" : q ? "No program matches." : on ? "None yet." : "Choose a network above to start."}>{found.slice(0, 100).map((p) => { const [shape, text] = stateOf(p); return <tr key={p.sha256} style={{ cursor: "default" }}>
      <td style={{ whiteSpace: "normal" }}><strong>{p.name}</strong><span className={s.hint}>{size(p.size)} <a href={"https://www.virustotal.com/gui/file/" + p.sha256} target="_blank" rel="noopener noreferrer" title="Opens VirusTotal with the fingerprint only" aria-label={"Look up " + p.name + " on VirusTotal"}>Look up {p.sha256.slice(0, 8)}</a></span></td>
      <td style={{ whiteSpace: "normal" }}>{p.host ?? "Unknown website"}<span className={s.hint}>To {p.device.ip}, {nameOf(p.network)}</span></td>
      <td>{time(p.last)}<span className={s.hint}>{p.count === 1 ? "Once" : p.count.toLocaleString() + " times"}</span></td>
      <td style={{ whiteSpace: "normal" }}><span className={"status " + shape}>{text}</span>{(p.decision || p.list) && <span className={s.hint}>{p.decision ? "By " + p.decision.by : "Named on “" + p.list + "”"}</span>}</td>
      <td><div className={s.actions} style={{ flexWrap: "nowrap" }}>{p.decision ? <button type="button" className="btn btn-sm" disabled={busy} aria-label={"Undo the decision about " + p.name} onClick={() => void decide(p, null)}>Undo</button> : <>
        {!p.blocked && <button type="button" className="btn btn-sm" disabled={busy} aria-label={"Block " + p.name} onClick={() => void decide(p, "block")}>Block</button>}
        <button type="button" className="btn btn-sm" disabled={busy} aria-label={"Allow " + p.name} onClick={() => void decide(p, "ok")}>Allow</button></>}</div></td></tr>; })}</Table>}
    {found.length > 100 && <p className="cx-hint cx-pad">Showing 100 of {found.length.toLocaleString()}.</p>}
    <p className="cx-hint cx-pad">A blocked program can’t be downloaded again. Devices that already have it keep it, so check them. One inside a zip file, or from a USB stick, isn’t seen.</p>
  </Panel>;
}
