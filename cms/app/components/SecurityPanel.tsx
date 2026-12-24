"use client";

import { useState } from "react";
import { Check, Choice, Frame, siteNames, time, useSecurity, type Rules, type Threat } from "./security/useSecurity";
import s from "./security.module.css";

const STATE = {
  off: ["", "Off"], starting: ["status-degraded", "Starting"], running: ["status-online", "Inspecting internet traffic"], down: ["status-offline", "Stopped"],
} as const;
const NONE: Rules = { mode: "block", apps: [], sites: [] };

/** Security → Threat protection, and Security → Apps and websites. */
export default function SecurityPanel({ view }: { view: "threats" | "apps" }) {
  const use = useSecurity(), [sites, setSites] = useState<Record<string, string>>({}), [chosen, setChosen] = useState("");
  const emptyAllow = Object.entries(use.policy?.networks ?? {}).find(([, r]) => r.mode === "allow" && !r.apps.length && !r.sites.length)?.[0];
  return <Frame use={use} onDiscard={() => setSites({})} blocked={emptyAllow && `Choose at least one app or website to allow on ${use.nameOf(emptyAllow)}.`}>{({ data, status, policy, busy, edit, act, call, now, nameOf, appName }) => {
  const network = status.networks.find((n) => n.id === chosen) ?? status.networks[0];
  const rules = (network && policy.networks[network.id]) || NONE;
  const editRules = (change: Partial<Rules>) => edit({ networks: { ...policy.networks, [network.id]: { ...rules, ...change } } });
  const groups = [...new Set(status.catalog.map((a) => a.group))];
  const isolate = (t: Threat) => confirm(`Isolate ${t.device.ip} for one hour? It loses the internet and every other hotel network.`)
    && act(() => call("/api/security/isolate", "POST", { ...(t.device.mac ? { mac: t.device.mac } : {}), ip: t.device.ip, minutes: 60 }));
  const ignore = (t: Threat) => confirm(`Stop checking for “${t.title}” on every network?`) && now((p) => ({ ignored: [...p.ignored, t.sid] }));

  // Head office's rules are enforced already. Say so, or staff can't tell why something is blocked.
  const asked = status.standard, one = view === "apps" && network ? asked?.[network.role === "HOTSPOT" ? "guests" : "hotel"] : null;
  const extra = one ? [...one.apps.map(appName), ...one.files.map((f) => status.fileTypes?.find((t) => t.id === f)?.name ?? f), ...one.sites] : [];
  return <>
    {view === "threats" && asked && asked.threats !== "off" && <p className="notice">Head office asks for at least “{asked.threats === "block" ? "Block" : "Report only"}”. A weaker choice here has no effect.</p>}
    {extra.length > 0 && <p className="notice">Head office also blocks these on {nameOf(network.id)}: {extra.join(", ")}.</p>}
    {view === "threats" && <section className="panel">
      <div className="panel-head">
        <div><h2 className="panel-title">Inspection</h2>
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>Checks traffic between hotel networks and the internet.</div></div>
        <span className={"status " + STATE[status.state][0]} role="status">{status.applying ? "Applying changes" : STATE[status.state][1]}</span>
      </div>
      <div className={s.body}>
        <Choice label="Harmful traffic" value={policy.threats} options={[["off", "Off"], ["watch", "Report only"], ["block", "Block"]]} onChange={(threats) => edit({ threats })} />
        <p className="muted" style={{ fontSize: 13 }}>{policy.threats === "off" ? "Malware, attacks and phishing are not checked."
          : policy.threats === "watch" ? "Threats are listed below but not stopped. Start here for a few days, then choose Block."
          : "High-confidence threats are stopped. Less certain ones are listed below."}</p>
        {(policy.threats !== "off" || Object.keys(policy.decoys ?? {}).length > 0) && <Check label="Isolate infected devices for one hour" hint="Only for high-confidence malware, or a scan of a decoy address. At most three devices an hour." checked={policy.autoIsolate} onChange={(autoIsolate) => edit({ autoIsolate })} />}
        <Choice label="How much of each connection to read" value={policy.depth} options={[["start", "First megabyte"], ["full", "Everything"]]} onChange={(depth) => edit({ depth })} />
        <p className="muted" style={{ fontSize: 13 }}>{policy.depth === "start" ? "Nearly every threat shows at the start. This keeps large downloads and video fast." : "Finds threats deep inside long downloads. It needs much more processor time, so watch the speed on busy evenings."}</p>
        <Choice label="If inspection stops working" value={policy.onFailure} options={[["continue", "Keep internet on"], ["stop", "Cut internet"]]} onChange={(onFailure) => edit({ onFailure })} />
        <dl className={s.facts}>
          <div><dt>Signatures in use</dt><dd>{status.rules.count ? status.rules.count.toLocaleString() : "None yet"}</dd></div>
          <div><dt>Set to block</dt><dd>{status.rules.count ? status.rules.blocking.toLocaleString() : "None yet"}</dd></div>
          <div><dt>Rules updated</dt><dd>{status.rules.updated ? time(status.rules.updated) : "Never"}</dd></div>
          <div><dt>Traffic inspected</dt><dd>{status.traffic?.mbps == null ? "Not measured" : status.traffic.mbps + " Mbps"}</dd></div>
        </dl>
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
        {groups.map((group) => <fieldset key={group}><legend>{group}</legend><div className={s.apps}>
          {status.catalog.filter((a) => a.group === group).map((a) => <label key={a.id} className={s.check}>
            <input type="checkbox" checked={rules.apps.includes(a.id)}
              onChange={(e) => editRules({ apps: e.target.checked ? [...rules.apps, a.id] : rules.apps.filter((v) => v !== a.id) })} />
            <span>{a.name}{a.note && <span className={s.hint}>{a.note}</span>}</span></label>)}
        </div></fieldset>)}
        <label className="field"><span>Other websites</span>
          <textarea className="input" rows={3} placeholder="example.com" value={sites[network.id] ?? rules.sites.join("\n")}
            onChange={(e) => { setSites({ ...sites, [network.id]: e.target.value }); editRules({ sites: siteNames(e.target.value) }); }} />
          <span className={s.hint}>One per line. Each name covers everything under it.</span></label>
      </div>}
    </section>}

    {view === "threats" && !!status.isolated.length && <section className="panel">
      <div className="panel-head"><h2 className="panel-title">Isolated devices</h2></div>
      <div className="table-wrap"><table className="dtable"><thead><tr><th>Device</th><th>Reason</th><th>Until</th><th aria-label="Actions" /></tr></thead>
        <tbody>{status.isolated.map((d) => <tr key={d.mac}><td className="mono">{d.ip ?? d.mac}</td><td>{d.reason}</td><td>{time(d.until)}</td>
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
