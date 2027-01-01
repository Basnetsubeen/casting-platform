"use client";

import Link from "next/link";
import { useState } from "react";
import library from "../lib/app-library.json";
import { Check, Choice, Frame, siteNames, time, useSecurity, type Rules, type Threat } from "./security/useSecurity";
import UnusedApps from "./security/UnusedApps";
import s from "./security.module.css";

const STATE = {
  off: ["", "Off"], starting: ["status-degraded", "Starting"], running: ["status-online", "Inspecting internet traffic"], down: ["status-offline", "Stopped"],
} as const;
const NONE: Rules = { mode: "block", apps: [], sites: [] };

/** Security → Threat protection, and Security → Apps and websites. */
export default function SecurityPanel({ view }: { view: "threats" | "apps" }) {
  const use = useSecurity(), [sites, setSites] = useState<Record<string, string>>({}), [chosen, setChosen] = useState(""), [find, setFind] = useState("");
  const emptyAllow = Object.entries(use.policy?.networks ?? {}).find(([, r]) => r.mode === "allow" && !r.apps.length && !r.sites.length)?.[0];
  return <Frame use={use} onDiscard={() => setSites({})} blocked={emptyAllow && `Choose at least one app or website to allow on ${use.nameOf(emptyAllow)}.`}>{({ data, status, policy, busy, edit, act, call, now, nameOf, appName }) => {
  const network = status.networks.find((n) => n.id === chosen) ?? status.networks[0];
  const rules = (network && policy.networks[network.id]) || NONE;
  const editRules = (change: Partial<Rules>) => edit({ networks: { ...policy.networks, [network.id]: { ...rules, ...change } } });
  const groups = [...new Set(status.catalog.map((a) => a.group))];
  const isolate = (t: Threat) => confirm(`Isolate ${t.device.ip} until someone lets it back in? It loses the internet and every hotel network.`)
    && act(() => call("/api/security/isolate", "POST", { ...(t.device.mac ? { mac: t.device.mac } : {}), ip: t.device.ip, minutes: null }));
  const ignore = (t: Threat) => confirm(`Stop checking for “${t.title}” on every network?`) && now((p) => ({ ignored: [...p.ignored, t.sid] }));

  // Head office's rules are enforced already. Say so, or staff can't tell why something is blocked.
  const asked = status.standard, one = view === "apps" && network ? asked?.[network.role === "HOTSPOT" ? "guests" : "hotel"] : null;
  const checking = status.policy.threats !== "off" || (asked && asked.threats !== "off");
  const age = status.rules.updated && Date.now() - status.rules.updated;
  const issue = status.state !== "running" ? null
    : status.traffic?.failed ? `${status.traffic.failed} rules rejected. Check the engine log and the last policy change.`
    : status.ruleShortfall ? `Engine reports ${status.traffic?.loaded ?? 0} rules. This policy requires at least ${status.ruleShortfall}. Check the reload log.`
    : status.reloadUnconfirmed ? "The engine has not confirmed the new policy. Check the reload result."
    : !checking ? null
    : status.traffic?.loaded === 0 ? "No rules loaded by the engine. Check the live policy."
    : !status.rules.count || !status.rules.updated || age == null ? "Threat rules or their update time are missing. Check the update connection."
    : age < -60_000 ? "The update time is in the future. Check the appliance clock."
    : age > 48 * 3_600_000 ? "Threat rules are over 48 hours old. Check updates before relying on inspection." : null;
  const extra = one ? [...one.apps.map(appName), ...(one.categories ?? []).map((c) => appName("in-" + c)), ...one.files.map((f) => status.fileTypes?.find((t) => t.id === f)?.name ?? f), ...one.sites] : [];
  return <>
    {status.containmentPending && <p role="alert" className="notice notice-error">Device isolation is awaiting a firewall update. Check the gateway before assuming the device is contained.</p>}
    {view === "threats" && asked && asked.threats !== "off" && <p className="notice">Head office asks for at least “{asked.threats === "block" ? "Block" : "Report only"}”. A weaker choice here has no effect.</p>}
    {extra.length > 0 && <p className="notice">Head office also blocks these on {nameOf(network.id)}: {extra.join(", ")}.</p>}
    {view === "threats" && <section className="panel">
      <div className="panel-head">
        <div><h2 className="panel-title">Inspection</h2>
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>Checks traffic between hotel networks and the internet.</div></div>
        <span className={"status " + (issue ? "status-degraded" : STATE[status.state][0])} role="status">{status.applying ? "Applying changes" : issue ? "Check threat rules" : STATE[status.state][1]}</span>
      </div>
      <div className={s.body}>
        <Choice label="Harmful traffic" value={policy.threats} options={[["off", "Off"], ["watch", "Report only"], ["block", "Block"]]} onChange={(threats) => edit({ threats })} />
        <p className="muted" style={{ fontSize: 13 }}>{policy.threats === "off" ? "Malware, attacks and phishing are not checked."
          : policy.threats === "watch" ? "Threats are listed below but not stopped. Start here for a few days, then choose Block."
          : "High-confidence threats are stopped. Less certain ones are listed below."}</p>
        <p className="muted" style={{ fontSize: 13 }}>{policy.autoIsolate ? "A device that is clearly infected or attacks is cut off until someone decides." : "Infected devices are reported but not cut off."} <Link href="/review/automatic">Change what acts by itself</Link></p>
        <Choice label="How much of each connection to read" value={policy.depth} options={[["start", "First megabyte"], ["full", "Everything"]]} onChange={(depth) => edit({ depth })} />
        <p className="muted" style={{ fontSize: 13 }}>{policy.depth === "start" ? "Nearly every threat shows at the start. This keeps large downloads and video fast." : "Finds threats deep inside long downloads. It needs much more processor time, so watch the speed on busy evenings."}</p>
        <Choice label="If inspection stops working" value={policy.onFailure} options={[["continue", "Keep internet on"], ["stop", "Cut internet"]]} onChange={(onFailure) => edit({ onFailure })} />
        <dl className={s.facts}>
          <div><dt>Engine rules loaded</dt><dd>{status.traffic?.loaded?.toLocaleString() ?? "Unknown"}</dd></div>
          <div><dt>Threat signatures on disk</dt><dd>{status.rules.count ? status.rules.count.toLocaleString() : "None yet"}</dd></div>
          <div><dt>Set to block</dt><dd>{status.rules.count ? status.rules.blocking.toLocaleString() : "None yet"}</dd></div>
          <div><dt>Rules updated</dt><dd>{status.rules.updated ? time(status.rules.updated) : "Never"}</dd></div>
          <div><dt>Traffic inspected</dt><dd>{status.traffic?.mbps == null ? "Not measured" : status.traffic.mbps + " Mbps"}</dd></div>
        </dl>
        {issue && <p role="alert" className="notice notice-error">{issue}</p>}
        {status.rules.error && <p className="notice notice-error" role="alert">{status.rules.error}</p>}
        <div className={s.actions}>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => act(() => call("/api/security/rules/update", "POST"))}>Update rules now</button>
          {!!status.policy.ignored.length && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => now(() => ({ ignored: [] }))}>
            Check {status.policy.ignored.length} ignored {status.policy.ignored.length === 1 ? "threat" : "threats"} again</button>}
        </div>
      </div>
    </section>}

    {view === "apps" && <section className="panel">
      <div className="panel-head"><div><h2 className="panel-title">Rules for each network</h2>
        <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>Changes affect new connections. Apps already open may keep working until they reconnect.</div></div></div>
      {!network ? <div className="empty">No network with internet access is set up. Add one under Network, Networks and VLANs.</div> : <div className={s.body}>
        <fieldset><legend>Network</legend><div className="segmented" style={{ flexWrap: "wrap" }}>{status.networks.map((n) =>
          <button key={n.id} type="button" className="btn btn-sm" aria-pressed={n.id === network.id} onClick={() => setChosen(n.id)}>{nameOf(n.id)}</button>)}</div></fieldset>
        <fieldset><legend>Rule for {nameOf(network.id)}</legend><div className="segmented" style={{ flexWrap: "wrap" }}>
          <button type="button" className="btn btn-sm" aria-pressed={rules.mode === "block"} onClick={() => editRules({ mode: "block" })}>Allow all except chosen</button>
          <button type="button" className="btn btn-sm" aria-pressed={rules.mode === "allow"} onClick={() => editRules({ mode: "allow" })}>Block all except chosen</button>
        </div></fieldset>
        {rules.mode === "allow" && network.role === "HOTSPOT" && <p className="notice notice-error">Guests will lose every app and website that isn’t chosen here.</p>}
        {rules.mode === "block" && network.mayOpen && <UnusedApps use={{ ...use, data, status, policy }} network={network.id} blocked={rules.apps} onBlock={(apps) => editRules({ apps: [...rules.apps, ...apps] })} />}
        {rules.mode === "block" && status.lists && <fieldset><legend>Kinds of website</legend><div className={s.wide}>
          {library.categories.map((c) => <label key={c.id} className={s.check}>
            <input type="checkbox" checked={!!rules.categories?.includes(c.id)} onChange={(e) => editRules({ categories: e.target.checked ? [...(rules.categories ?? []), c.id] : rules.categories?.filter((v) => v !== c.id) })} />
            <span>{c.name}<span className={s.hint}>{c.note ? c.note + ". " : ""}{c.size.toLocaleString()} websites</span></span></label>)}</div></fieldset>}
        {status.lists && <fieldset><legend>Find an app</legend>
          <input className="input" type="search" aria-label="Find an app" value={find} placeholder={`Search ${(status.catalog.length + library.apps.length).toLocaleString()} apps`} onChange={(e) => setFind(e.target.value)} />
          <div className={s.apps}>{[...status.catalog, ...library.apps].filter((a) => (find.trim() ? (a.name + " " + a.group).toLowerCase().includes(find.trim().toLowerCase()) : !status.catalog.includes(a) && rules.apps.includes(a.id))).slice(0, 60).map((a) => <label key={a.id} className={s.check}>
            <input type="checkbox" checked={rules.apps.includes(a.id)} onChange={(e) => editRules({ apps: e.target.checked ? [...rules.apps, a.id] : rules.apps.filter((v) => v !== a.id) })} />
            <span>{a.name}<span className={s.hint}>{a.group}</span></span></label>)}</div></fieldset>}
        {!find.trim() && groups.map((group) => <fieldset key={group}><legend>{group}</legend><div className={s.apps}>
          {status.catalog.filter((a) => a.group === group).map((a) => <label key={a.id} className={s.check}>
            <input type="checkbox" checked={rules.apps.includes(a.id)}
              onChange={(e) => editRules({ apps: e.target.checked ? [...rules.apps, a.id] : rules.apps.filter((v) => v !== a.id) })} />
            <span>{a.name}{a.note && <span className={s.hint}>{a.note}</span>}</span></label>)}
        </div></fieldset>)}
        <label className="field"><span>Other websites</span>
          <textarea className="input" rows={3} placeholder="example.com" value={sites[network.id] ?? rules.sites.join("\n")}
            onChange={(e) => { setSites({ ...sites, [network.id]: e.target.value }); editRules({ sites: siteNames(e.target.value) }); }} />
          <span className={s.hint}>One per line. Each name covers everything under it.</span></label>
        {rules.mode === "block" && status.lists && <label className="field"><span>Always open</span>
          <textarea className="input" rows={2} placeholder="example.com" value={sites["except " + network.id] ?? (rules.except ?? []).join("\n")}
            onChange={(e) => { setSites({ ...sites, ["except " + network.id]: e.target.value }); editRules({ except: siteNames(e.target.value) }); }} />
          <span className={s.hint}>Websites that open here even when an app or category above would block them.</span></label>}
      </div>}
    </section>}

    {view === "threats" && policy.flood && <section className="panel">
      <div className="panel-head"><div><h2 className="panel-title">Floods and broken packets</h2>
        <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>Stops one device, or one visitor from the internet, from opening so many connections that everyone else suffers.</div></div></div>
      <div className={s.body}>
        <Choice label="Too many new connections" value={policy.flood.mode} options={[["off", "Off"], ["watch", "Report only"], ["block", "Block"]]} onChange={(mode) => edit({ flood: { ...policy.flood!, mode } })} />
        {policy.flood.mode !== "off" && <div className="form-grid">{([["device", "From one device, a second", "A busy laptop stays under 100.", 50], ["visitor", "From one internet address, a second", "For services opened with port forwarding.", 10]] as const).map(([key, label, hint, min]) =>
          <label key={key} className="field"><span>{label}</span><input className="input" type="number" min={min} max={5000} value={policy.flood![key]} onChange={(e) => edit({ flood: { ...policy.flood!, [key]: Number(e.target.value) } })} /><span className={s.hint}>{hint}</span></label>)}</div>}
        {policy.flood.mode !== "off" && status.stopped && <p className="muted" style={{ fontSize: 13 }}>In the last 7 days: {status.stopped.flood_in.toLocaleString()} packets over the limit from the internet, {status.stopped.odd_packets.toLocaleString()} broken packets that only scanners send. Devices over the limit are listed below.</p>}
      </div>
    </section>}

    {view === "threats" && !!status.isolated.length && <section className="panel">
      <div className="panel-head"><h2 className="panel-title">Isolated devices</h2><Link className="btn btn-sm" href="/review">Review them</Link></div>
      <div className="table-wrap"><table className="dtable"><thead><tr><th>Device</th><th>Reason</th><th>Until</th><th aria-label="Actions" /></tr></thead>
        <tbody>{status.isolated.map((d) => <tr key={d.mac}><td className="mono">{d.ip ?? d.mac}</td><td>{d.reason}</td><td>{d.until === null ? "Until someone decides" : time(d.until)}</td>
          <td><button type="button" className="btn btn-sm" disabled={busy} aria-label={"Release " + (d.ip ?? d.mac)} onClick={() => act(() => call("/api/security/isolate/" + encodeURIComponent(d.mac), "DELETE"))}>Release</button></td></tr>)}</tbody></table></div>
    </section>}

    {view === "threats" && <section className="panel">
      <div className="panel-head"><div><h2 className="panel-title">Threats in the last 7 days</h2></div></div>
      {!data.events.threats.length ? <div className="empty">{status.policy.threats === "off" ? "Threat checks are off." : "None found."}</div> :
        <div className="table-wrap"><table className="dtable"><thead><tr><th>Last seen</th><th>Threat</th><th>Device</th><th>Result</th><th>Times</th><th aria-label="Actions" /></tr></thead>
          <tbody>{data.events.threats.slice(0, 100).map((t) => <tr key={t.id}>
            <td>{time(t.last)}</td><td style={{ whiteSpace: "normal" }}>{t.title}<span className={s.hint}>{t.severity === "Unknown" ? "" : t.severity + ", "}{t.category}{t.host ? ", " + t.host : ""}</span></td>
            <td><span className="mono">{t.device.ip}</span><span className={s.hint}>{nameOf(t.network)}, {t.outgoing ? "outgoing" : "incoming"}</span></td>
            <td><span className={"status " + (t.blocked ? "status-online" : "status-degraded")}>{t.blocked ? "Blocked" : "Not blocked"}</span></td><td>{t.count}</td>
            <td><div className={s.actions} style={{ flexWrap: "nowrap" }}>
              <button type="button" className="btn btn-sm" disabled={busy || status.isolated.some((d) => d.mac === t.device.mac)} aria-label={"Isolate " + t.device.ip} onClick={() => isolate(t)}>Isolate</button>
              <button type="button" className="btn btn-sm" disabled={busy || status.policy.ignored.includes(t.sid)} aria-label={"Ignore " + t.title} onClick={() => ignore(t)}>Ignore</button>
            </div></td></tr>)}</tbody></table></div>}
    </section>}

    {view === "apps" && !!data.events.apps.length && <section className="panel">
      <div className="panel-head"><div><h2 className="panel-title">Blocked apps in the last 7 days</h2>
        <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>Totals only. Guests are never named.</div></div></div>
      <div className="table-wrap"><table className="dtable"><thead><tr><th>App</th><th>Network</th><th>Attempts</th></tr></thead>
        <tbody>{data.events.apps.slice(0, 20).map((a) => <tr key={a.network + a.app}><td>{appName(a.app)}</td><td>{nameOf(a.network)}</td><td>{a.count.toLocaleString()}</td></tr>)}</tbody></table></div>
    </section>}
  </>;
  }}</Frame>;
}
