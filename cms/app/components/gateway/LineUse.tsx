"use client";

import { localDateTime as day } from "../../lib/local-time";
import { Activity, ArrowDownUp, Gauge, Signal, Timer } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { lineName, lines } from "../../lib/gateway";
import { networkReport } from "../../lib/network-report";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import { Columns } from "../charts";
import LineChart from "../LineChart";
import Report from "../Report";
import { useGateway } from "./GatewayProvider";
import { Panel, Pick, Table, Tick, WithPlan } from "./kit";

/** [start, delay in ms, checks lost in %, bytes in, bytes out]. Null means not checked. */
type Bucket = [number, number | null, number | null, number, number];
type Test = { at: number; down: number | null; up: number | null; error?: string };
type Data = { nightly: boolean; testing: string | null; bucket: number; lines: { id: string; day: Bucket[]; months: Record<string, [number, number]>; tests: Test[] }[] };
const PATH = "/api/network/gateway/lines";
const metrics = [ArrowDownUp, Gauge, Timer, Signal];
const still = { cursor: "default" } as const;
const size = (bytes: number) => (bytes >= 1e12 ? (bytes / 1e12).toFixed(2) + " TB" : bytes >= 1e10 ? Math.round(bytes / 1e9) + " GB" : bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + " GB" : Math.round(bytes / 1e6) + " MB");
const speed = (mbps: number | null) => (mbps === null ? "—" : (mbps >= 100 ? Math.round(mbps).toLocaleString() : mbps.toFixed(1)) + " Mbps");

/** Network → Line use and speed. */
export default function LineUse() {
  return <WithPlan>{() => <Lines />}</WithPlan>;
}
function Lines() {
  const { token } = useCmsAuth(), { plan, state } = useGateway();
  const [turn, again] = useState(0), [picked, pick] = useState(""), [busy, setBusy] = useState(false), [bad, setBad] = useState(""), [fast, setFast] = useState(false);
  const data = usePoll<Data>(PATH + "?n=" + turn, fast ? 2000 : 30_000);
  useEffect(() => { if (data) setFast(!!data.testing); }, [data]);
  if (!data) return <Panel title="Internet lines"><div className="empty">{data === null ? <p role="alert">Line readings can’t be read right now.</p> : "Loading…"}</div></Panel>;
  const line = data.lines.find((l) => l.id === picked) ?? data.lines[0], named = lines(plan!), name = (id: string) => { const p = named.find((v) => v.portId === id); return p ? lineName(p) : id; };
  if (!line) return <Panel title="Internet lines"><div className="empty"><p>No internet port yet.</p><Link className="btn" href="/network/interfaces">Open interfaces and IPs</Link></div></Panel>;
  const send = async (body: object) => {
    setBusy(true); setBad("");
    try { await api(token!, PATH, { method: "POST", body }); again((n) => n + 1); } catch (e) { setBad((e as Error).message); }
    setBusy(false);
  };
  const rows = line.day.slice(0, -1), checked = rows.filter((b) => b[2] !== null), last = line.tests.at(-1), months = Object.entries(line.months).sort((a, b) => b[0].localeCompare(a[0])), now = months[0]?.[1];
  const average = (i: 1 | 2) => { const v = checked.map((b) => b[i]).filter((x) => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; }, delay = average(1), lost = average(2);
  return <>
    {bad && <p className="notice notice-error" role="alert">{bad}</p>}
    {data.lines.length > 1 && <div style={{ maxWidth: 340 }}><Pick label="Internet line" value={line.id} options={data.lines.map((l) => [l.id, name(l.id)] as [string, string])} onChange={pick} /></div>}
    <div className="kpis">{([["This month", now ? size(now[0] + now[1]) : "—", now ? `${size(now[0])} down, ${size(now[1])} up` : "Nothing measured yet"], ["Speed", last?.down != null ? speed(last.down) : "—", last ? last.error ? "The last test failed" : `Down, ${speed(last.up)} up` : "Not tested yet"],
      ["Delay", delay === null ? "—" : Math.round(delay) + " ms", delay === null ? "Not checked on this line" : "Average, last 24 hours"], ["Checks lost", lost === null ? "—" : (lost < 0.1 && lost > 0 ? "Under 0.1" : lost.toFixed(1)) + "%", lost === null ? "Not checked on this line" : "Last 24 hours"]]).map(([label, value, note], i) => {
      const Metric = metrics[i];
      return <div key={label} className="kpi"><div className="kpi-label"><Metric size={17} aria-hidden />{label}</div><div className="kpi-value">{value}</div><div className="kpi-note">{note}</div></div>; })}</div>
    <Panel title="Internet use, last 24 hours" action={<div className="cx-buttons"><Report title={"Internet use: " + name(line.id)} sub={"Prepared " + day(Date.now())} disabled={!rows.length && !months.length}>{() => <>
        <div className="mr-charts">
          {rows.length > 1 && <LineChart title="Internet use, last 24 hours" times={rows.map((b) => b[0])} unit="Mbps" series={[{ name: "Download", values: rows.map((b) => (b[3] * 8) / (data.bucket / 1000) / 1e6) }, { name: "Upload", values: rows.map((b) => (b[4] * 8) / (data.bucket / 1000) / 1e6) }]} />}
          {checked.length > 1 && <LineChart title="Delay, last 24 hours" times={rows.map((b) => b[0])} unit="ms" series={[{ name: "Delay", values: rows.map((b) => b[1]) }]} />}
          {checked.length > 1 && <LineChart title="Checks lost, last 24 hours" times={rows.map((b) => b[0])} unit="%" series={[{ name: "Checks lost", values: rows.map((b) => b[2]) }]} />}
          {line.tests.length > 1 && <LineChart title="Speed tests" times={line.tests.map((t) => t.at)} unit="Mbps" series={[{ name: "Download", values: line.tests.map((t) => t.down) }, { name: "Upload", values: line.tests.map((t) => t.up) }]} />}
          <Columns title="Downloaded and uploaded each month" unit="GB" rows={months.toReversed().map(([m, [down, up]]) => ({ name: m, value: (down + up) / 1e9 }))} />
        </div>
        <Table head={["Month", "Download", "Upload", "Total"]} empty="Nothing measured yet.">{months.map(([m, [down, up]]) => <tr key={m} style={still}><td>{m}</td><td className="cx-num">{size(down)}</td><td className="cx-num">{size(up)}</td><td className="cx-num">{size(down + up)}</td></tr>)}</Table></>}</Report>
      <button className="btn btn-sm" type="button" disabled={!rows.length}
      onClick={()=>networkReport("wan-usage",[["Line","Bucket start UTC","Delay ms","Loss %","Download bytes","Upload bytes"],
        ...rows.map(([at,delay,loss,down,up])=>[name(line.id),new Date(at).toISOString(),delay,loss,down,up])])}>Download bandwidth CSV</button></div>}><div className="cx-pad">{rows.length < 2 ? <div className="cx-await"><Activity size={26} aria-hidden /><div><strong>Waiting for traffic readings</strong><p className="cx-hint">{state?.simulation ? "The simulator has no traffic samples for this line." : "The chart starts after about 15 minutes."}</p></div></div>
      : <LineChart title="Internet use" times={rows.map((b) => b[0])} unit="Mbps" series={[{ name: "Download", values: rows.map((b) => (b[3] * 8) / (data.bucket / 1000) / 1e6) }, { name: "Upload", values: rows.map((b) => (b[4] * 8) / (data.bucket / 1000) / 1e6) }]} />}</div></Panel>
    {checked.length > 1 && <Panel title="Delay and lost checks, last 24 hours" note="Measured to the address this line is checked against."><div className="cx-pad">
      <LineChart title="Delay" times={rows.map((b) => b[0])} unit="ms" series={[{ name: "Delay", values: rows.map((b) => b[1]) }]} />
      <LineChart title="Checks lost" times={rows.map((b) => b[0])} unit="%" max={Math.min(100, Math.max(1, ...rows.map((b) => b[2] ?? 0)))} series={[{ name: "Checks lost", values: rows.map((b) => b[2]) }]} /></div></Panel>}
    <Panel title="Speed tests" note={state?.simulation ? "This simulator saves the schedule. Speed tests run only on a gateway." : "A test fills the line for about 15 seconds, so guests may notice it."} action={<button type="button" className="btn btn-primary btn-sm" disabled={busy || !!data.testing || state?.simulation} onClick={() => void send({ test: line.id })}>{data.testing === line.id ? "Testing…" : "Test now"}</button>}>
      <div className="cx-pad"><Tick label="Test every line each night" checked={data.nightly} hint="Between 2 and 5 in the morning, at a different minute in each hotel. A test uses up to 3 GB on a very fast line." onChange={(nightly) => void send({ nightly })} /></div>
      <Table head={["When", "Download", "Upload", "Result"]} empty="No tests yet.">{line.tests.toReversed().map((t) => <tr key={t.at} style={still}><td>{day(t.at)}</td><td className="cx-num">{speed(t.down)}</td><td className="cx-num">{speed(t.up)}</td><td style={{ whiteSpace: "normal" }}><span className={"status " + (t.error ? "status-offline" : "status-online")}>{t.error ?? "Finished"}</span></td></tr>)}</Table></Panel>
    <Panel title="Use by month" note="Everything that crossed this port, to compare with the provider’s bill."><Table head={["Month", "Download", "Upload", "Total"]} empty="Nothing measured yet.">{months.map(([m, [down, up]]) => <tr key={m} style={still}><td>{new Date(m + "-15T12:00").toLocaleDateString([], { month: "long", year: "numeric" })}</td>
      <td className="cx-num">{size(down)}</td><td className="cx-num">{size(up)}</td><td className="cx-num">{size(down + up)}</td></tr>)}</Table></Panel>
  </>;
}
