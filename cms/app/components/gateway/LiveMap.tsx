"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { hrefFor, type HotelEvent } from "../../lib/events";
import { lineName, lines, networksOf, type Plan, type State } from "../../lib/gateway";
import { usePoll } from "../console/bits";
import { said } from "../console/Timeline";
import { lineState } from "../security/SdWan";
import { Flow3d, toneOf, useSolid } from "../scene/View";
import { Panel } from "./kit";

type Lines = { lines: { id: string; day: [number, number | null, number | null, number, number][] }[] };
type Traffic = { on: boolean; seconds: number; networks: { id: string; devices: number; down: number; up: number }[]; history: Record<string, [number, number, number][]> };
type Heard = { neighbours: { mac: string; port: string }[] };
const STEP = 5 * 60_000, COUNT = 288, clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const mbps = (bytes: number) => (bytes * 8) / (STEP / 1000) / 1e6, speed = (v: number) => (v >= 10 ? Math.round(v).toLocaleString() : v.toFixed(1)) + " Mbps";
type Node = { id: string; name: string; state: [string, string]; facts: string[]; flow: number | null; href: string; bad?: boolean };

/** The network as it is now, or as it was at any five minutes of the last day. */
export default function LiveMap({ plan, live, stale }: { plan: Plan; live?: State; stale: boolean }) {
  const [back, setBack] = useState(0), log = usePoll<Lines>("/api/network/gateway/lines", 60_000), traffic = usePoll<Traffic>("/api/security/traffic", 15_000), heard = usePoll<Heard>("/api/network/gateway/tables", 30_000);
  // Renewed with every reading, so "now" keeps moving.
  const end = useMemo(() => Math.floor(Date.now() / STEP) * STEP, [log, traffic]), at = end - back * STEP, now = !back;
  const day = usePoll<{ events: HotelEvent[] }>(`/api/ops/timeline?from=${Math.floor(end / 3_600_000) * 3_600_000 - 25 * 3_600_000}&to=${Math.floor(end / 3_600_000) * 3_600_000 + 3_600_000}`, 60_000);
  const events = (day?.events ?? []).filter((e) => !["guests", "system"].includes(e.product)), near = events.filter((e) => e.at >= at - (now ? 60 * 60_000 : STEP) && e.at < at + STEP);
  const wans = lines(plan).map((p): Node => {
    const b = log?.lines.find((l) => l.id === p.portId)?.day.find((x) => x[0] === (now ? end - STEP : at)), flow = b ? mbps(b[3] + b[4]) : null;
    const state: Node["state"] = now ? lineState(live, stale, p.portId) : !b || b[2] === null ? ["", "Not known"] : b[2] >= 50 ? ["status-offline", "Down"] : b[2] > 2 ? ["status-degraded", `${b[2]}% lost`] : ["status-online", "Working"];
    return { id: p.portId, name: lineName(p), state, bad: state[0] === "status-offline", flow, facts: [flow === null ? "" : speed(flow), b?.[1] != null ? Math.round(b[1]) + " ms" : ""].filter(Boolean), href: "/network/lines" };
  });
  const nets = networksOf(plan).map((n): Node => {
    const t = now ? traffic?.networks.find((x) => x.id === n.id) : undefined, h = traffic?.history[n.id]?.find((x) => x[0] === at), flow = now ? (traffic?.seconds && t ? t.down + t.up : null) : h ? mbps(h[1] + h[2]) : null;
    const threats = near.filter((e) => e.kind === "threat" && e.network === n.id).length, devices = heard?.neighbours.filter((x) => x.port === n.id).length;
    return { id: n.id, name: n.name, state: threats ? ["status-offline", threats + (threats === 1 ? " threat" : " threats")] : ["", ""], bad: !!threats, flow, href: threats ? "/security/threats" : "/network/connected", facts: [flow === null ? "" : speed(flow), now && devices !== undefined ? devices + (devices === 1 ? " device" : " devices") : "", n.subnet].filter(Boolean) };
  });
  const most = Math.max(1, ...[...wans, ...nets].map((n) => n.flow ?? 0));
  const side = (list: Node[], left: boolean) => <>
    <ul className="nm-side">{list.map((n) => <li key={n.id}><Link href={n.href} data-bad={n.bad || undefined}><strong>{n.name}</strong>{n.state[1] && <span className={"status " + n.state[0]}>{n.state[1]}</span>}<small>{n.facts.join(", ") || "No reading"}</small></Link></li>)}</ul>
    {/* Each link is as wide as the traffic on it. */}
    <svg className="nm-links" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden style={{ order: left ? 1 : -1 }}>{list.map((n, i) => { const y = ((i + 0.5) / list.length) * 100; return <path key={n.id} d={left ? `M0 ${y}C55 ${y} 45 50 100 50` : `M0 50C55 50 45 ${y} 100 ${y}`} data-bad={n.bad || undefined} data-none={n.flow === null || undefined} strokeWidth={n.flow === null ? 1.5 : 1.5 + (n.flow / most) * 12} vectorEffect="non-scaling-stroke" />; })}</svg></>;
  const router = useRouter(), { solid, lost, button } = useSolid(), all = [...wans, ...nets];
  const marks = events.filter((e) => e.level === "high" || e.level === "critical");
  return <Panel title={now ? "Live map" : "The network at " + clock(at)} note={now ? solid ? "Dots on a link are its traffic." : "Links are as wide as the traffic on them." : new Date(at).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })} action={<div className="cx-buttons">{!now && <button type="button" className="btn btn-sm" onClick={() => setBack(0)}>Back to now</button>}{!!all.length && button}</div>}>
    {solid && !!all.length ? <Flow3d centre="This device" lost={lost} open={(id) => router.push(all.find((n) => n.id === id)!.href)}
      stops={all.map((n, i) => ({ id: n.id, name: n.name, side: i < wans.length ? "in" : "out", note: [n.state[1], ...n.facts].filter(Boolean).slice(0, 2).join(", "), tone: n.state[1] ? toneOf(n.state[0]) : undefined, flow: n.flow }))} /> :
    <div className="nm"><div className="nm-half">{side(wans, true)}</div><Link className="nm-hub" href="/network/interfaces"><strong>This device</strong><span>{live?.simulation ? "Simulated gateway" : "Gateway, security, TV and casting"}</span></Link><div className="nm-half" data-right>{side(nets, false)}</div></div>}
    <div className="nm-time"><label htmlFor="nm-at">Look back</label><div><input id="nm-at" type="range" min={0} max={COUNT - 2} value={COUNT - 2 - back} aria-valuetext={now ? "Now" : clock(at)} onChange={(e) => setBack(COUNT - 2 - Number(e.target.value))} />
      <span className="nm-marks" aria-hidden>{marks.map((e, i) => <i key={i} style={{ left: 100 - ((end - e.at) / ((COUNT - 2) * STEP)) * 100 + "%" }} />)}</span><p aria-hidden><span>24 hours ago</span><span>12 hours ago</span><span>Now</span></p></div></div>
    <div className="nm-near"><h3>{now ? "In the last hour" : "Around that time"}</h3>{near.length ? <ul>{near.slice(0, 6).map((e) => <li key={e.id}><time>{clock(e.at)}</time><Link href={hrefFor(e)}>{said(e)}</Link></li>)}</ul> : <p className="cx-hint">{day === null ? "Events can’t be read right now." : "Nothing happened on the network."}</p>}</div>
  </Panel>;
}
