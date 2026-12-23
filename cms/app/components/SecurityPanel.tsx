"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import s from "./security.module.css";

type Rules = { mode: "block" | "allow"; apps: string[]; sites: string[] };
type Policy = { threats: "off" | "watch" | "block"; onFailure: "continue" | "stop"; autoIsolate: boolean; networks: Record<string, Rules>; ignored: number[] };
type Threat = { id: number; last: number; count: number; sid: number; title: string; category: string; severity: string; blocked: boolean; outgoing: boolean; network: string; device: { ip: string; mac: string | null }; remote: string };
type Status = {
  state: "off" | "starting" | "running" | "down"; applying: boolean; error: string | null; policy: Policy;
  networks: { id: string; role: string; subnet: string; name?: string }[];
  catalog: { id: string; name: string; group: string; note?: string }[];
  traffic: { mbps: number | null; loaded: number } | null;
  rules: { count: number; updated: number | null; error: string | null };
  isolated: { mac: string; ip: string | null; until: number; by: "staff" | "automatic"; reason: string }[];
};
type Data = { status: Status; events: { threats: Threat[]; apps: { network: string; app: string; count: number }[] } };

const STATE = {
  off: ["", "Off"], starting: ["status-degraded", "Starting"], running: ["status-online", "Inspecting internet traffic"], down: ["status-offline", "Stopped"],
} as const;
const ROLE: Record<string, string> = { HOTSPOT: "Guest Wi-Fi", CORPORATE: "Staff network", LAN: "Local network", IPTV: "TV network", PMS: "Property system" };
const NONE: Rules = { mode: "block", apps: [], sites: [] };
const THREATS = { off: "Off", watch: "Report only", block: "Block" } as const;
const time = (at: number) => new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
/** Staff paste whole addresses. Keep the website name, which covers everything under it. */
const siteNames = (text: string) => [...new Set(text.split(/[\s,]+/).map((v) => v.toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/:?#].*$/, "").replace(/^(\*\.|www\.)+/, "")).filter(Boolean))];

/** Security → Threat protection, and Security → Apps and websites. Both edit the one policy the inspection service runs. */
export default function SecurityPanel({ token, view }: { token: string; view: "threats" | "apps" }) {
  const [data, setData] = useState<Data | null>(null);
  const [draft, setDraft] = useState<Policy | null>(null);
  const [sites, setSites] = useState<Record<string, string>>({});
  const [chosen, setChosen] = useState("");
  const [error, setError] = useState("");
  const [failed, setFailed] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<Data>(token, "/api/security")
    .then((d) => { setData(d); setError(""); })
    .catch((e: Error) => setError(e.message)), [token]);
  const status = data?.status, working = !!status && (status.applying || status.state === "starting");
  useEffect(() => {
    void load();
    const timer = setInterval(load, working ? 3_000 : 30_000);
    return () => clearInterval(timer);
  }, [load, working]);

  async function act(work: () => Promise<unknown>) {
    setBusy(true);
    setFailed("");
    try { await work(); await load(); return true; }
    catch (e) { setFailed((e as Error).message); return false; }
    finally { setBusy(false); }
  }
  if (!status) return <section className="panel"><div className="panel-head"><h2 className="panel-title">Security</h2></div>
    <div className={s.body}>{error ? <p className="notice notice-error" role="alert">{error}</p> : <p className="muted">Loading…</p>}</div></section>;

  const policy = draft ?? status.policy;
  const edit = (change: Partial<Policy>) => setDraft({ ...policy, ...change });
  const network = status.networks.find((n) => n.id === chosen) ?? status.networks[0];
  const nameOf = (id: string) => { const n = status.networks.find((v) => v.id === id); return n ? n.name ?? (n.id.startsWith("vlan") ? ({ HOTSPOT: "Guest network ", LAN: "Private network " }[n.role] ?? "TV network ") + n.id.slice(4) : ROLE[n.role] ?? n.role) : id; };
  const rules = (network && policy.networks[network.id]) || NONE;
  const editRules = (change: Partial<Rules>) => edit({ networks: { ...policy.networks, [network.id]: { ...rules, ...change } } });
  const groups = [...new Set(status.catalog.map((a) => a.group))];
  const appName = (id: string) => id === "site" ? "Listed websites" : id === "other" ? "Anything not allowed" : status.catalog.find((a) => a.id === id)?.name ?? id;
  const emptyAllow = Object.entries(policy.networks).find(([, r]) => r.mode === "allow" && !r.apps.length && !r.sites.length)?.[0];

  const put = (next: Policy) => api(token, "/api/security/policy", { method: "PUT", body: {
    ...next, networks: Object.fromEntries(Object.entries(next.networks).filter(([, r]) => r.mode === "allow" || r.apps.length || r.sites.length)),
  } });
  const save = async () => { if (await act(() => put(policy))) { setDraft(null); setSites({}); } };
  const isolate = (t: Threat) => confirm(`Isolate ${t.device.ip} for one hour? It loses the internet and every other hotel network.`)
    && act(() => api(token, "/api/security/isolate", { method: "POST", body: { ...(t.device.mac ? { mac: t.device.mac } : {}), ip: t.device.ip, minutes: 60 } }));
  // From the saved policy, so a half-finished edit isn't applied by accident.
  const ignore = (t: Threat) => confirm(`Stop checking for “${t.title}” on every network?`) && act(() => put({ ...status.policy, ignored: [...status.policy.ignored, t.sid] }));

  return <div className={s.root}>
    {[...new Set([error, status.error])].filter(Boolean).map((text) => <p key={text} className="notice notice-error" role="alert" style={{ margin: 0 }}>{text}</p>)}
    {view === "threats" && <section className="panel">
      <div className="panel-head">
        <div><h2 className="panel-title">Inspection</h2>
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>Checks traffic between hotel networks and the internet.</div></div>
        <span className={"status " + STATE[status.state][0]} role="status">{status.applying ? "Applying changes" : STATE[status.state][1]}</span>
      </div>
      <div className={s.body}>
        <fieldset><legend>Harmful traffic</legend>
          <div className="segmented">{(Object.keys(THREATS) as Policy["threats"][]).map((v) =>
            <button key={v} type="button" className="btn btn-sm" aria-pressed={policy.threats === v} onClick={() => edit({ threats: v })}>{THREATS[v]}</button>)}</div>
        </fieldset>
        <p className="muted" style={{ fontSize: 13 }}>{policy.threats === "off" ? "Malware, attacks and phishing are not checked."
          : policy.threats === "watch" ? "Threats are listed below but not stopped. Start here for a few days, then choose Block."
          : "High-confidence threats are stopped. Less certain ones are listed below."}</p>
        {policy.threats !== "off" && <label className={s.check}>
          <input type="checkbox" checked={policy.autoIsolate} onChange={(e) => edit({ autoIsolate: e.target.checked })} />
          <span>Isolate infected devices for one hour<span className={s.hint}>Only for high-confidence malware. At most three devices an hour.</span></span></label>}
        <fieldset><legend>If inspection stops working</legend>
          <div className="segmented">
            <button type="button" className="btn btn-sm" aria-pressed={policy.onFailure === "continue"} onClick={() => edit({ onFailure: "continue" })}>Keep internet on</button>
            <button type="button" className="btn btn-sm" aria-pressed={policy.onFailure === "stop"} onClick={() => edit({ onFailure: "stop" })}>Cut internet</button>
          </div></fieldset>
        <dl className={s.facts}>
          <div><dt>Threat rules</dt><dd>{status.rules.count ? status.rules.count.toLocaleString() : "None yet"}</dd></div>
          <div><dt>Rules updated</dt><dd>{status.rules.updated ? time(status.rules.updated) : "Never"}</dd></div>
          <div><dt>Traffic inspected</dt><dd>{status.traffic?.mbps == null ? "Not measured" : status.traffic.mbps + " Mbps"}</dd></div>
        </dl>
        {status.rules.error && <p className="notice notice-error" role="alert">{status.rules.error}</p>}
        <div className={s.actions}>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => act(() => api(token, "/api/security/rules/update", { method: "POST" }))}>Update rules now</button>
          {!!status.policy.ignored.length && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => act(() => put({ ...status.policy, ignored: [] }))}>
            Check {status.policy.ignored.length} ignored {status.policy.ignored.length === 1 ? "threat" : "threats"} again</button>}
        </div>
      </div>
    </section>}

    {view === "apps" && <section className="panel">
      <div className="panel-head"><div><h2 className="panel-title">Rules for each network</h2>
        <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>Changes affect new connections. Apps already open may keep working until they reconnect.</div></div></div>
      {!network ? <div className="empty">No network with internet access is set up. Add one under Management → Networks and VLANs.</div> : <div className={s.body}>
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

    {draft && <div className={s.save}>
      <span>{emptyAllow ? `Choose at least one app or website to allow on ${nameOf(emptyAllow)}.` : "You have unsaved changes."}</span>
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { setDraft(null); setSites({}); }}>Discard</button>
      <button type="button" className="btn btn-primary btn-sm" disabled={busy || !!emptyAllow} onClick={save}>{busy ? "Saving…" : "Save"}</button>
    </div>}

    {failed && <div className={s.save} role="alert"><span>{failed}</span>
      <button type="button" className="btn btn-sm" onClick={() => setFailed("")}>Dismiss</button></div>}

    {view === "threats" && !!status.isolated.length && <section className="panel">
      <div className="panel-head"><h2 className="panel-title">Isolated devices</h2></div>
      <div className="table-wrap"><table className="dtable"><thead><tr><th>Device</th><th>Reason</th><th>Until</th><th aria-label="Actions" /></tr></thead>
        <tbody>{status.isolated.map((d) => <tr key={d.mac}><td className="mono">{d.ip ?? d.mac}</td><td>{d.reason}</td><td>{time(d.until)}</td>
          <td><button type="button" className="btn btn-sm" disabled={busy} aria-label={"Release " + (d.ip ?? d.mac)} onClick={() => act(() => api(token, "/api/security/isolate/" + encodeURIComponent(d.mac), { method: "DELETE" }))}>Release</button></td></tr>)}</tbody></table></div>
    </section>}

    {view === "threats" && <section className="panel">
      <div className="panel-head"><div><h2 className="panel-title">Threats in the last 7 days</h2></div></div>
      {!data.events.threats.length ? <div className="empty">{status.policy.threats === "off" ? "Threat checks are off." : "None found."}</div> :
        <div className="table-wrap"><table className="dtable"><thead><tr><th>Last seen</th><th>Threat</th><th>Device</th><th>Result</th><th>Times</th><th aria-label="Actions" /></tr></thead>
          <tbody>{data.events.threats.slice(0, 100).map((t) => <tr key={t.id}>
            <td>{time(t.last)}</td><td style={{ whiteSpace: "normal" }}>{t.title}<span className={s.hint}>{t.severity} · {t.category}</span></td>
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
  </div>;
}
