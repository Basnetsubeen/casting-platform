"use client";

import { useState } from "react";
import { usePoll } from "../console/bits";
import { Panel, Table } from "../gateway/kit";
import LineChart from "../LineChart";
import s from "../security.module.css";
import { Frame, useSecurity } from "./useSecurity";

type Traffic = { on: boolean; measured: number | null; /** Time between the last two looks. 0 until there are two, so no speed is known. */ seconds: number; error: string | null; networks: { id: string; devices: number; connections: number; down: number; up: number }[]; devices: { ip: string; network: string; down: number; up: number; connections: number; apps: string[] }[];
  history: Record<string, [number, number, number][]>; apps: { network: string; app: string; down: number; up: number }[] };
const still = { cursor: "default" } as const, STEP = 300;
export const size = (bytes: number) => { const units = ["B", "KB", "MB", "GB", "TB"]; let i = 0; while (bytes >= 1000 && i < 4) { bytes /= 1000; i++; } return (bytes >= 100 || !i ? Math.round(bytes) : bytes.toFixed(1)) + " " + units[i]; };
const speed = (mbps: number) => (mbps >= 100 ? Math.round(mbps) : mbps.toFixed(1)) + " Mbps";

/** Security → Live traffic. */
export default function LiveTraffic() {
  const use = useSecurity(), t = usePoll<Traffic>("/api/security/traffic", 15_000), [net, setNet] = useState("");
  return <Frame use={use}>{({ status, busy, now, nameOf, appName }) => {
    if (!status.policy.traffic) return <Panel title="Live traffic"><div className="empty"><p>See what each network uses, by app. Guests are only counted, never listed.</p>
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void now(() => ({ traffic: true }))}>Start measuring</button></div></Panel>;
    if (!t || !t.measured || !t.seconds) return <Panel title="Live traffic"><div className="empty">{t === null ? <p role="alert">Traffic can’t be read right now.</p> : t?.error ? <p role="alert">{t.error}</p> : "Measuring. The first readings take up to a minute."}</div></Panel>;
    const mine = <T extends { network: string }>(rows: T[]) => rows.filter((r) => !net || r.network === net), nets = t.networks.filter((n) => !net || n.id === net);
    const total = (key: "down" | "up" | "devices" | "connections") => nets.reduce((n, v) => n + v[key], 0);
    const steps = new Map<number, [number, number]>();
    // The newest step is still filling, so it would look like a drop.
    for (const [id, rows] of Object.entries(t.history)) if (!net || id === net) for (const [at, down, up] of rows) if (at + STEP * 1000 <= t.measured!) { const v = steps.get(at) ?? [0, 0]; steps.set(at, [v[0] + down, v[1] + up]); }
    const times = [...steps.keys()].sort((a, b) => a - b), rate = (i: 0 | 1) => times.map((at) => (steps.get(at)![i] * 8) / STEP / 1e6);
    const apps = [...mine(t.apps).reduce((all, a) => { const v = all.get(a.app) ?? { down: 0, up: 0 }; return all.set(a.app, { down: v.down + a.down, up: v.up + a.up }); }, new Map<string, { down: number; up: number }>())].sort((a, b) => b[1].down + b[1].up - a[1].down - a[1].up);
    const all = apps.reduce((n, [, a]) => n + a.down + a.up, 0) || 1, listed = status.networks.filter((n) => n.mayOpen && (!net || n.id === net));
    return <>
      {t.error && <p className="notice notice-error" role="alert" style={{ margin: 0 }}>{t.error} These readings are old.</p>}
      <div className={s.bar}><label className="field"><span>Network</span><select className="input" value={net} onChange={(e) => setNet(e.target.value)}><option value="">All networks</option>{status.networks.map((n) => <option key={n.id} value={n.id}>{nameOf(n.id)}</option>)}</select></label>
        <span className="cx-hint">Measured {new Date(t.measured).toLocaleTimeString()}, every 30 seconds</span>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void now((p) => ({ traffic: false, ...(p.habits ? { habits: false } : {}) }))}>Stop measuring</button></div>
      <div className="kpis">
        {([["Download", speed(total("down")), "Now"], ["Upload", speed(total("up")), "Now"], ["Devices", total("devices").toLocaleString(), "Using the internet"], ["Connections", total("connections").toLocaleString(), "Open now"]]).map(([label, value, note]) =>
          <div key={label} className="kpi"><div className="kpi-label">{label}</div><div className="kpi-value">{value}</div><div className="kpi-note">{note}</div></div>)}</div>
      <Panel title="Last 24 hours"><div className="cx-pad">{times.length < 2 ? <p className="cx-hint">The chart starts after about 15 minutes.</p> : <LineChart title="Internet use" times={times} unit="Mbps" series={[{ name: "Download", values: rate(0) }, { name: "Upload", values: rate(1) }]} />}</div></Panel>
      <Panel title="Apps, last 7 days" note="Apps that aren’t recognised are counted as other websites."><Table head={["App", "Share", "Download", "Upload"]} empty="Nothing measured yet.">{apps.slice(0, 25).map(([id, a]) => { const share = ((a.down + a.up) / all) * 100; return <tr key={id} style={still}>
        <td>{appName(id)}</td><td><div className={s.share}><i style={{ width: Math.max(1, share) + "%" }} /><span>{share < 1 ? "Under 1" : Math.round(share)}%</span></div></td><td className="cx-num">{size(a.down)}</td><td className="cx-num">{size(a.up)}</td></tr>; })}</Table></Panel>
      <Panel title="Networks now"><Table head={["Network", "Devices", "Connections", "Download", "Upload"]} empty="">{nets.map((n) => <tr key={n.id} style={still}><td><strong>{nameOf(n.id)}</strong></td><td className="cx-num">{n.devices}</td><td className="cx-num">{n.connections}</td><td className="cx-num">{speed(n.down)}</td><td className="cx-num">{speed(n.up)}</td></tr>)}</Table></Panel>
      {!!listed.length && <Panel title="Hotel devices now" note={"On " + listed.map((n) => nameOf(n.id)).join(", ") + ". Guests are never listed."}><Table head={["Device", "Network", "Apps", "Connections", "Download", "Upload"]} empty="No hotel device is using the internet.">{mine(t.devices).slice(0, 50).map((d) => <tr key={d.ip} style={still}>
        <td className="mono">{d.ip}</td><td>{nameOf(d.network)}</td><td style={{ whiteSpace: "normal" }}>{d.apps.map(appName).join(", ")}</td><td className="cx-num">{d.connections}</td><td className="cx-num">{speed(d.down)}</td><td className="cx-num">{speed(d.up)}</td></tr>)}</Table></Panel>}
    </>;
  }}</Frame>;
}
