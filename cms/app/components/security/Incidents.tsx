"use client";

import Link from "next/link";
import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import Drawer from "../Drawer";
import Said from "../Said";
import { usePoll } from "../console/bits";
import { Open, Panel, Table } from "../gateway/kit";
import { time, type Data, type Threat } from "./useSecurity";

type Incident = { id: string; device: Threat["device"]; network: string; from: number; to: number; events: number; score: number; level: "low" | "medium" | "high"; stages: string[]; techniques: string[]; advice: "infected" | "snooping" | "attacked"; blocked: boolean; state: "open" | "closed"; note?: string; by?: string; closedAt?: number; threats: number[] };

const LEVEL = { high: ["Urgent", "status-offline"], medium: ["Look today", "status-degraded"], low: ["For information", ""] } as const;
/** The stages in order, shortened. Those before the first are named by their absence. */
const STAGES = ["Reconnaissance", "Resource development", "Initial access", "Execution", "Persistence", "Privilege escalation", "Defense evasion", "Credential access", "Discovery", "Lateral movement", "Collection", "Command and control", "Exfiltration", "Impact"];
const PLAIN: Record<string, string> = { Reconnaissance: "Looked from outside", "Resource development": "Prepared", "Initial access": "Tried to get in", Execution: "Ran something", Persistence: "Tried to stay", "Privilege escalation": "Tried to gain control", "Defense evasion": "Tried to hide", "Credential access": "Went after passwords", Discovery: "Looked around the network", "Lateral movement": "Tried other devices", Collection: "Gathered data", "Command and control": "Contacted its controller", Exfiltration: "Sent data out", Impact: "Did damage" };
const TITLE = { infected: "This device may be infected", snooping: "This device is looking around", attacked: "Someone tried to attack this device" };
const STEPS = {
  infected: ["Isolate the device, so it can’t reach the internet or other devices.", "Find it. The room or network is shown here, and its address is under Network, Connected devices.", "If the hotel owns it, scan or reinstall it before it goes back. Change passwords used on it.", "If a guest owns it, ask the front desk to tell them. Their phone or laptop needs a virus scan."],
  snooping: ["Ask who uses the device. Printer and speaker apps sometimes try every address.", "If nobody knows it, isolate it and find where it is plugged in.", "Check that the network it is on can’t reach staff systems, under Firewall policies."],
  attacked: ["Check that the device has its latest updates.", "If it is reached through a port forward, limit who may use it under NAT and port forwarding.", "If the same attempts continue, block the country they come from under Countries and search."],
};

/** Security, Incidents: events from one device joined into one story. */
export default function Incidents() {
  const { act, busy, version, said } = useAct();
  const list = usePoll<Incident[]>("/api/security/incidents?v=" + version, 20_000), security = usePoll<Data>("/api/security?v=" + version, 30_000);
  const [picked, setPicked] = useState<string>(), [why, setWhy] = useState(""), [closed, setClosed] = useState(false);
  const one = list?.find((i) => i.id === picked), shown = (list ?? []).filter((i) => closed || i.state === "open"), events = one && security ? security.events.threats.filter((t) => one.threats.includes(t.id)).sort((a, b) => b.last - a.last) : [];
  const nets = security?.status.networks, network = (id: string) => nets?.find((n) => n.id === id)?.name ?? ({ HOTSPOT: "Guest Wi-Fi", CORPORATE: "Staff network", IPTV: "TV network" } as Record<string, string>)[nets?.find((n) => n.id === id)?.role ?? ""] ?? id;
  const isolated = (i: Incident) => security?.status.isolated.some((d) => d.mac === i.device.mac);
  const count = (level: Incident["level"]) => (list ?? []).filter((i) => i.state === "open" && i.level === level).length;

  return <>
    <Said said={said} />
    <Panel title="Incidents in the last 7 days" note={!list ? undefined : count("high") + count("medium") ? `${count("high")} urgent, ${count("medium")} to look at today.` : "Nothing needs you now."}
      action={<label className="cx-tick"><input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} /> Show closed</label>}>
      <Table head={["Urgency", "Device", "What happened", "Events", "Last seen"]} empty={list === undefined ? "Loading…" : list === null ? "The security service isn’t answering." : security?.status.policy.threats === "off" ? <>Threat checks are off. <Link href="/security/threats">Turn them on</Link> to see incidents.</> : "No incidents."}>
        {shown.map((i) => <tr key={i.id} className={i.state === "closed" ? "cx-off" : undefined} onClick={() => { setPicked(i.id); setWhy(""); }}>
          <td><span className={"status " + (i.state === "closed" ? "" : LEVEL[i.level][1])}>{i.state === "closed" ? "Closed" : LEVEL[i.level][0]}</span><small className="cx-hint">{i.score} of 100</small></td>
          <td><Open onClick={() => { setPicked(i.id); setWhy(""); }}>{i.device.ip}</Open><small className="cx-hint">{network(i.network)}</small></td>
          <td style={{ whiteSpace: "normal" }}>{TITLE[i.advice]}<small className="cx-hint">{i.stages.map((s) => PLAIN[s]).join(", then ").replace(/^./, (c) => c.toUpperCase()).replace(/, then (.)/g, (_, c) => ", then " + c.toLowerCase())}. {i.blocked ? "All of it was stopped." : "Not all of it was stopped."}</small></td>
          <td className="cx-num">{i.events.toLocaleString()}</td><td>{time(i.to)}</td></tr>)}
      </Table>
    </Panel>
    {one && <Drawer title={TITLE[one.advice]} onClose={() => setPicked(undefined)}>
      <p><span className={"status " + (one.state === "closed" ? "" : LEVEL[one.level][1])}>{one.state === "closed" ? "Closed" : LEVEL[one.level][0]}</span> <span className="muted">Score {one.score} of 100. {one.device.ip} on {network(one.network)}, from {time(one.from)} to {time(one.to)}.</span></p>
      {one.state === "closed" && <p className="notice">Closed by {one.by} on {time(one.closedAt!)}{one.note ? `: ${one.note}` : "."} It opens again if the device does something new.</p>}
      <h3 className="in-head">How far it got</h3>
      <ol className="in-stages">{STAGES.filter((s) => one.stages.includes(s)).map((s) => <li key={s}><strong>{PLAIN[s]}</strong><small>{s}</small></li>)}</ol>
      {one.techniques.length > 0 && <p className="cx-hint">MITRE ATT&CK techniques: {one.techniques.join(", ")}</p>}
      <h3 className="in-head">What to do</h3>
      <ol className="in-steps">{STEPS[one.advice].map((s) => <li key={s}>{s}</li>)}</ol>
      <div className="cx-actions">
        <button type="button" className="btn btn-primary" disabled={busy || !!isolated(one)} onClick={() => confirm(`Isolate ${one.device.ip} until someone lets it back in? It loses the internet and every hotel network.`) && void act("POST", "/api/security/isolate", { ...(one.device.mac ? { mac: one.device.mac } : {}), ip: one.device.ip, minutes: null }, "Cut off. It stays under Review until someone lets it back in.")}>{isolated(one) ? "Isolated" : "Isolate for one hour"}</button>
        {one.state === "closed" && <button type="button" className="btn" disabled={busy} onClick={() => void act("PUT", "/api/security/incidents/" + one.id, { closed: false }, "Opened again.")}>Open again</button>}
      </div>
      {one.state === "open" && <form className="in-close" onSubmit={(e) => { e.preventDefault(); void act("PUT", "/api/security/incidents/" + one.id, { closed: true, note: why }, "Closed."); }}>
        <label className="field"><span>What was it?</span><input className="input" value={why} maxLength={500} placeholder="Reinstalled the front desk computer" onChange={(e) => setWhy(e.target.value)} /></label><button className="btn" disabled={busy}>Close this incident</button></form>}
      <h3 className="in-head">Events</h3>
      <Table head={["Last seen", "Event", "Result"]} empty="Loading…">{events.map((t) => <tr key={t.id} style={{ cursor: "default" }}><td>{time(t.last)}</td><td style={{ whiteSpace: "normal" }}>{t.title}<small className="cx-hint">{t.outgoing ? "To " : "From "}{t.host ?? t.remote}, {t.count === 1 ? "once" : t.count.toLocaleString() + " times"}</small></td><td><span className={"status " + (t.blocked ? "status-online" : "status-degraded")}>{t.blocked ? "Blocked" : "Not blocked"}</span></td></tr>)}</Table>
    </Drawer>}
  </>;
}
