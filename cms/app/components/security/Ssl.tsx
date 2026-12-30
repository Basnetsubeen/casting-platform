"use client";

import { useState } from "react";
import { Panel, Table } from "../gateway/kit";
import s from "../security.module.css";
import { Check, Choice, Frame, siteNames, time, useSecurity } from "./useSecurity";

const still = { cursor: "default" } as const;
const STATE = { off: ["", "Off"], starting: ["status-degraded", "Starting"], running: ["status-online", "Opening connections"], down: ["status-offline", "Stopped"] } as const;
const WHY: Record<string, string> = { refused: "The device refused the hotel certificate", bad_certificate: "The website’s own certificate is wrong", unreachable: "The website didn’t answer" };

function saveFile(name: string, text: string, type = "application/x-x509-ca-cert") {
  const url = URL.createObjectURL(new Blob([text], { type })), a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}

/** Security → SSL inspection. */
export default function Ssl() {
  const use = useSecurity(), [sites, setSites] = useState<string | null>(null);
  return <Frame use={use} onDiscard={() => setSites(null)}>{({ status, policy, busy, edit, now, act, call, nameOf }) => {
    const { tls } = policy, live = status.tls, change = (v: Partial<typeof tls>) => edit({ tls: { ...tls, ...v } });
    const flip = (list: string[], id: string, on: boolean) => on ? [...list, id] : list.filter((v) => v !== id);
    const may = status.networks.filter((n) => n.mayOpen), closed = status.networks.filter((n) => !n.mayOpen);
    const sum = (action: string) => Object.values(live.counts).reduce((n, c) => n + (c[action] ?? 0), 0);
    const save = () => act(async () => saveFile("hotel-certificate.crt", (await call<{ pem: string }>("/api/security/certificate")).pem));
    const own = status.certificate?.signedBy;
    const ask = () => act(async () => saveFile("hotel-request.csr", (await call<{ csr: string }>("/api/security/certificate/request", "POST")).csr, "application/pkcs10"));
    const upload = async (input: HTMLInputElement) => { const file = input.files?.[0]; if (!file) return; const pem = await file.text(); input.value = ""; await act(() => call("/api/security/certificate", "PUT", { pem })); };
    return <>
      <div className="kpis">
        <div className="kpi"><div className="kpi-label">Opened and read</div><div className="kpi-value">{sum("inspected").toLocaleString()}</div><div className="kpi-note">Connections in 7 days</div></div>
        <div className="kpi"><div className="kpi-label">Left closed</div><div className="kpi-value">{sum("bypassed").toLocaleString()}</div><div className="kpi-note">Private or listed websites</div></div>
        <div className="kpi" data-tone={sum("refused") ? "warn" : undefined}><div className="kpi-label">Refused by the device</div><div className="kpi-value">{sum("refused").toLocaleString()}</div><div className="kpi-note">Usually a missing certificate</div></div>
        <div className="kpi" data-tone={sum("bad_certificate") ? "warn" : undefined}><div className="kpi-label">False certificates</div><div className="kpi-value">{sum("bad_certificate").toLocaleString()}</div><div className="kpi-note">Websites that couldn’t prove who they are</div></div>
      </div>
      <section className="panel">
        <div className="panel-head"><div><h2 className="panel-title">Networks to open</h2><div className="cx-hint">Reads inside encrypted connections, so threats, apps and downloads are found there too.</div></div>
          <span className={"status " + STATE[live.state][0]} role="status">{STATE[live.state][1]}</span></div>
        <div className={s.body}>
          {!may.length ? <p className="muted">Only staff and private networks can be opened, and none is set up. Add one under Network, Networks and VLANs.</p> :
            <fieldset><legend>Open connections on</legend><div className={s.apps}>{may.map((n) => <Check key={n.id} label={nameOf(n.id)} hint={n.subnet} checked={tls.networks.includes(n.id)} onChange={(on) => change({ networks: flip(tls.networks, n.id, on) })} />)}</div></fieldset>}
          {!!closed.length && <p className="cx-hint">Never opened: {closed.map((n) => nameOf(n.id)).join(", ")}. Guests’ phones and TVs don’t trust the hotel certificate, and what guests read is private.</p>}
          <Choice label="When a website’s certificate is wrong" value={tls.badCertificates} options={[["block", "Block the page"], ["pass", "Leave it closed"]]} onChange={(badCertificates) => change({ badCertificates })} />
        </div>
      </section>
      <Panel title="Hotel certificate" note={own ? `Devices that already trust ${own} need nothing more. Others show a warning on every website.` : "Install it on every device in these networks before you turn inspection on. Without it, those devices show a warning on every website."}
        action={status.certificate && !own && <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void save()}>Download certificate</button>}>
        {!status.certificate ? <div className="empty"><p>No certificate yet.</p><button type="button" className="btn" disabled={busy} onClick={() => void act(() => call("/api/security/certificate", "POST"))}>Make the certificate</button></div> : <div className={s.body}>
          <dl className={s.facts}><div><dt>Name</dt><dd>{status.certificate.name}</dd></div><div><dt>Valid until</dt><dd>{new Date(status.certificate.until).toLocaleDateString([], { dateStyle: "medium" })}</dd></div>{own && <div><dt>Signed by</dt><dd>{own}</dd></div>}</dl>
          <div><div className="cx-hint">Fingerprint (SHA-256)</div><code className={s.print}>{status.certificate.fingerprint}</code></div>
          {!own && <details className="cx-details"><summary>How to install it</summary><ul className={s.steps}>
            <li><strong>Windows with a domain:</strong> Group Policy, Computer Configuration, Public Key Policies, Trusted Root Certification Authorities.</li>
            <li><strong>Windows:</strong> open the file, choose Install Certificate, Local Machine, then Trusted Root Certification Authorities.</li>
            <li><strong>Mac:</strong> open the file, add it to the System keychain, then set it to Always Trust.</li>
            <li><strong>iPad and iPhone:</strong> send it with device management. By hand, install the profile, then turn it on in General, About, Certificate Trust Settings.</li>
            <li><strong>Firefox:</strong> turn on security.enterprise_roots.enabled, or import the file in its own settings.</li></ul></details>}
          <div><button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => confirm("Make a new certificate here? Every device must install it again, and shows warnings until then.") && void act(() => call("/api/security/certificate", "POST"))}>Replace certificate</button></div>
        </div>}
      </Panel>
      <Panel title="Your company’s own certificate authority" note="If your computers already trust a certificate authority of yours, let it sign this gateway’s certificate. Then there is nothing to install on them."><div className={s.body}>
        <ol className={s.steps}>
          <li>Download the signing request. Its key never leaves this gateway.</li>
          <li>Have your certificate server sign it as a subordinate certificate authority. On Windows Server, choose the Subordinate Certification Authority template and download the result as Base-64.</li>
          <li>Upload the signed certificate. It is checked before anything changes, and open connections on these networks restart once.</li></ol>
        {status.certificateAsked && <p className="cx-hint" role="status">A request waits for its signed certificate. Nothing changes until you upload it.</p>}
        <div className="cx-actions"><button type="button" className="btn btn-sm" disabled={busy} onClick={() => void ask()}>Download request</button>
          <label className="btn btn-sm" aria-disabled={busy}>Upload signed certificate<input type="file" accept=".pem,.crt,.cer" className="visually-hidden" disabled={busy} onChange={(e) => void upload(e.target)} /></label></div>
      </div></Panel>
      <Panel title="Websites that stay closed" note="These are never opened. Only the website’s name is seen."><div className={s.body}>
        <div className={s.wide}>{live.groups.map((g) => <Check key={g.id} label={g.name} hint={g.note + ". " + g.domains.length + " names."} checked={tls.groups.includes(g.id)} onChange={(on) => change({ groups: flip(tls.groups, g.id, on) })} />)}</div>
        <label className="field"><span>Your own list</span><textarea className="input" rows={4} placeholder="example.com" value={sites ?? tls.sites.join("\n")} onChange={(e) => { setSites(e.target.value); change({ sites: siteNames(e.target.value) }); }} />
          <span className={s.hint}>One per line. Each name covers everything under it.</span></label></div></Panel>
      <Panel title="Websites with problems" note="Failed connections on opened networks in the last 7 days. Close a website when an app stops working.">
        <Table head={["Website", "Problem", "Network", "Times", "Last", ""]} empty={status.policy.tls.networks.length ? "None." : "SSL inspection is off."}>{live.problems.slice(0, 50).map((p) => { const listed = status.policy.tls.sites.includes(p.host); return <tr key={p.host + p.network + p.action} style={still}>
          <td className="mono">{p.host}</td><td style={{ whiteSpace: "normal" }}>{WHY[p.action] ?? "Left closed after a certificate problem"}</td><td>{nameOf(p.network)}</td><td className="cx-num">{p.count}</td><td>{time(p.last)}</td>
          <td><button type="button" className="btn btn-sm" disabled={busy || listed} aria-label={"Keep " + p.host + " closed"} onClick={() => { setSites(null); void now((v) => ({ tls: { ...v.tls, sites: [...v.tls.sites, p.host] } })); }}>{listed ? "Closed" : "Keep closed"}</button></td></tr>; })}</Table>
      </Panel>
    </>;
  }}</Frame>;
}
