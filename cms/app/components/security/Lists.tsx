"use client";

import { useState } from "react";
import Drawer from "../Drawer";
import { Open, Panel, Table } from "../gateway/kit";
import s from "../security.module.css";
import { Choice, Frame, time, useSecurity, type ThreatList } from "./useSecurity";

const fresh = (): ThreatList => ({ id: Math.random().toString(36).slice(2, 10), name: "", url: "", action: "watch" });

/** Security, Threat lists: harmful names and addresses that someone else keeps. */
export default function Lists() {
  const use = useSecurity(), [one, setOne] = useState<ThreatList | null>(null);
  return <Frame use={use}>{({ status, policy, busy, act, call, now }) => {
    if (!status.lists) return <section className="panel"><div className="empty">Update this appliance to use threat lists.</div></section>;
    const lists = policy.lists ?? [], known = (id: string) => status.lists!.find((l) => l.id === id), old = one && lists.find((l) => l.id === one.id);
    const save = async (e: React.FormEvent) => { e.preventDefault(); if (await now((p) => ({ lists: old ? (p.lists ?? []).map((l) => (l.id === one!.id ? one! : l)) : [...(p.lists ?? []), one!] }))) setOne(null); };
    return <>
      <Panel title="Your lists" note="Names, addresses and fingerprints of files (SHA-256) from a security provider or your head office. Fetched again every six hours." action={<button type="button" className="btn btn-primary btn-sm" disabled={lists.length >= 10} onClick={() => setOne(fresh())}>Add a list</button>}>
        <Table head={["Name", "Holds", "Action", "Updated"]} empty="No lists yet. Add the address of a text file with one name, address or fingerprint on each line.">{lists.map((l) => { const k = known(l.id); return <tr key={l.id} onClick={() => setOne(l)}>
          <td><Open onClick={() => setOne(l)}>{l.name}</Open><small className="cx-hint">{new URL(l.url).hostname}</small></td>
          <td>{k?.updated ? <>{k.names.toLocaleString()} names<small className="cx-hint">{k.addresses.toLocaleString()} addresses{k.hashes ? `, ${k.hashes.toLocaleString()} fingerprints` : ""}{k.skipped ? `, ${k.skipped.toLocaleString()} lines not understood` : ""}</small></> : "Not fetched yet"}</td>
          <td><span className={"status " + (l.action === "block" ? "status-online" : "status-degraded")}>{l.action === "block" ? "Block" : "Report only"}</span></td>
          <td style={{ whiteSpace: "normal" }}>{k?.updated ? time(k.updated) : "—"}{k?.error && <small className="cx-hint cx-warn">{k.error}</small>}</td></tr>; })}</Table>
        <p className="cx-hint cx-pad">Stopped from outside in the last 7 days: {(status.stopped?.listed_in ?? 0).toLocaleString()} packets. Attempts from inside are under Incidents. Hotel networks and very large ranges are never taken from a list. Check that the provider’s terms allow use in a hotel.</p>
      </Panel>
      <Panel title="Names blocked automatically" note="A device sent data to these inside name lookups, a way to get past a firewall. Each is blocked for a day.">
        <Table head={["Name", "Until", ""]} empty="None.">{(status.held ?? []).map((h) => <tr key={h.name} style={{ cursor: "default" }}><td className="mono">{h.name}</td><td>{time(h.until)}</td><td><button type="button" className="btn btn-sm" disabled={busy} aria-label={"Allow " + h.name} onClick={() => void act(() => call("/api/security/held/" + encodeURIComponent(h.name), "DELETE"))}>Allow</button></td></tr>)}</Table>
      </Panel>
      {one && <Drawer title={old ? old.name : "Add a list"} onClose={() => setOne(null)}><form className={s.body} style={{ padding: 0 }} onSubmit={(e) => void save(e)}>
        <label className="field"><span>Name</span><input className="input" required maxLength={60} value={one.name} placeholder="Known phishing sites" onChange={(e) => setOne({ ...one, name: e.target.value })} /></label>
        <label className="field"><span>Web address</span><input className="input mono" required type="url" pattern="https://.+" maxLength={500} value={one.url} placeholder="https://" onChange={(e) => setOne({ ...one, url: e.target.value.trim() })} /><small className="cx-hint">A text file, hosts file or ad-block list. It must start with https:// and be on the public internet.</small></label>
        <Choice label="What to do" value={one.action} options={[["watch", "Report only"], ["block", "Block"]]} onChange={(action) => setOne({ ...one, action })} />
        <p className="cx-hint">Start with Report only for a few days. A mistake in a list then shows up before it stops anyone.</p>
        <div className="cx-actions">{old && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => confirm(`Stop using “${old.name}”?`) && void now((p) => ({ lists: (p.lists ?? []).filter((l) => l.id !== old.id) })).then((ok) => ok && setOne(null))}>Remove</button>}<span className="cx-grow" /><button type="button" className="btn" onClick={() => setOne(null)}>Cancel</button><button className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button></div>
      </form></Drawer>}
    </>;
  }}</Frame>;
}
