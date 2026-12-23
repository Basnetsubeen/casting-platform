"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useCastSessions } from "../../hooks/useCastSessions";
import { dm, timeAgo, useDevices, type DeviceEvent } from "../../hooks/useDeviceManager";
import { useSystemInfo } from "../../hooks/useSystemInfo";
import { hrefOf, pagesFor } from "../../lib/products";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { Panel } from "../gateway/kit";
import { Icon } from "../icons";
import type { SessionRow } from "../wifi/shared";
import { inTrouble, Tile, Trouble, usePoll } from "./bits";
import { uptime } from "./content";

/** The first page: is the hotel working, and what needs someone now. Each role loads only what it may read. */
export default function Home() {
  const { token, can, user } = useCmsAuth();
  const see = can("devices.view"), system = can("system.view"), wifi = can("guests.manage") || can("network.manage");
  const { devices, summary, error, loaded } = useDevices(see ? token : null, 30_000);
  const { sessions, error: castError } = useCastSessions(system ? token : null);
  const { info, error: down } = useSystemInfo(system ? token : null);
  const online = usePoll<SessionRow[]>(wifi ? "/api/wifi/sessions?active=1" : null);
  const [events, setEvents] = useState<DeviceEvent[]>();
  useEffect(() => { if (token && see) dm<DeviceEvent[]>(token, "/events?limit=8").then(setEvents, () => setEvents([])); }, [token, see]);
  const bad = devices.filter(inTrouble).length, up = devices.filter((d) => d.state.status === "online").length, n = (v: number) => error ? null : loaded ? v : undefined;
  const names = new Map(devices.map((d) => [d.id, d.name]));
  return <>
    <header className="cx-head"><h1>Overview</h1><p>{see || system ? "What is working in this hotel, and what needs someone now." : `Signed in as ${user?.displayName}, ${user?.roleLabel}.`}</p></header>
    <div className="kpis">
      {see && <><Tile label="TVs and Chromecasts online" value={n(up)} of={devices.length} href="/management/devices?status=online" note={summary?.lastSweep ? "Checked " + timeAgo(summary.lastSweep) : "Not checked yet"} />
        <Tile label="Need attention" value={n(bad)} tone={bad ? "warn" : undefined} href="/management/devices?status=attention" note={bad ? "Offline, or a check fails" : "No problems found"} /></>}
      {system && <Tile label="Phones paired to TVs" value={castError ? null : sessions.length} href="/casting/paired" note="Guests who can cast now" />}
      {wifi && <Tile label="Guest devices online" value={online && online.length} href="/gateway/devices" note="Signed in to guest Wi-Fi" />}
      {system && <Tile label="Server running for" value={down ? null : info ? uptime(info.process.uptimeSeconds) : undefined} href="/management/server" note={info ? "Release " + info.release : undefined} />}
    </div>
    {see && <div className="overview-grid"><Trouble devices={devices} loaded={loaded} error={error} more="/management/devices?status=attention" />
      <Panel title="Recent activity" action={<Link className="btn btn-sm" href="/management/activity">See all</Link>}><div style={{ padding: "0 20px" }}>{!events?.length ? <div className="empty">{events ? "Nothing yet." : "Loading…"}</div> : <ul className="events">{events.map((e) => <li key={e.id} style={{ gridTemplateColumns: "72px 1fr" }}><span className="muted">{timeAgo(e.at)}</span>
        <span className={e.level === "warn" ? "ev-warn" : e.level === "error" ? "ev-error" : undefined}>{e.deviceId && names.has(e.deviceId) && <strong>{names.get(e.deviceId)}: </strong>}{e.message}</span></li>)}</ul>}</div></Panel></div>}
    <div className="cx-products">{pagesFor(can).map((p) => <section key={p.id} className="panel"><Link href={hrefOf(p, p.groups[0].pages[0])}><Icon name={p.icon} size={20} /><strong>{p.label}</strong></Link>
      <ul>{p.groups.flatMap((g) => g.pages).filter((v) => v.id && !v.to).slice(0, 5).map((v) => <li key={v.id}><Link href={hrefOf(p, v)}>{v.label}</Link></li>)}</ul></section>)}</div>
  </>;
}
