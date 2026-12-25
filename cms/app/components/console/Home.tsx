"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { useCastSessions } from "../../hooks/useCastSessions";
import { timeAgo, useDevices } from "../../hooks/useDeviceManager";
import { useSystemInfo } from "../../hooks/useSystemInfo";
import { hrefOf, pagesFor } from "../../lib/products";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { Panel } from "../gateway/kit";
import { Icon } from "../icons";
import type { SessionRow } from "../wifi/shared";
import { TrendPanel, useDay, type View } from "../charts";
import { facts } from "../rooms/Board";
import { inTrouble, Tile, Trouble, usePoll } from "./bits";
import { Events } from "./Timeline";
import type { HotelEvent } from "../../lib/events";
import RoomWall, { type WallRoom } from "./RoomWall";
import { uptime } from "./content";

const VIEWS: View[] = [
  { id: "guests", label: "Guest devices", lines: [["Signed in to Wi-Fi", "guests"]] },
  { id: "casting", label: "Casting", lines: [["TVs casting", "casting"], ["Phones paired", "phones"]] },
  { id: "speed", label: "Internet use", unit: "Mbps", lines: [["Download", "down"], ["Upload", "up"]] },
  { id: "online", label: "TVs and Chromecasts online", unit: "%", lines: [["TVs", ["tvsUp", "tvs"]], ["Chromecasts", ["castsUp", "casts"]]] },
];
const quietRoom = { occupied: false, leaves: null, privacy: false, tablet: null, tvs: [], casting: 0, requests: 0, orders: 0, late: false, unread: 0, wakeUp: null };

/** The first page: is the hotel working, and what needs someone now. Each role loads only what it may read. */
export default function Home() {
  const { token, can, user } = useCmsAuth();
  const see = can("devices.view"), system = can("system.view"), wifi = can("guests.manage") || can("network.manage");
  const { devices, summary, error, loaded } = useDevices(see ? token : null, 30_000);
  const { sessions, error: castError } = useCastSessions(system ? token : null);
  const { info, error: down } = useSystemInfo(system ? token : null);
  const decides = pagesFor(can).some((p) => p.id === "review"), review = usePoll<{ waiting: number; missing: string[] }>(decides ? "/api/ops/review?brief=1" : null);
  const online = usePoll<SessionRow[]>(wifi ? "/api/wifi/sessions?active=1" : null);
  const start = useMemo(() => Math.floor(Date.now() / 3_600_000) * 3_600_000, []), log = usePoll<{ events: HotelEvent[]; missing: string[] }>(system ? `/api/ops/timeline?from=${start - 24 * 3_600_000}&to=${start + 24 * 3_600_000}` : null, 30_000);
  const bad = devices.filter(inTrouble).length, up = devices.filter((d) => d.state.status === "online").length, n = (v: number) => error ? null : loaded ? v : undefined;
  const router = useRouter(), day = useDay(system)?.series;
  const wall = useMemo(() => {
    const rooms = new Map<string, typeof devices>();
    for (const d of devices) if (d.roomNumber) rooms.set(d.roomNumber, [...(rooms.get(d.roomNumber) ?? []), d]);
    return [...rooms].map(([room, own]): WallRoom => {
      const { tone, lines } = facts({ room, ...quietRoom }, own), app = own.find((d) => d.state.nowPlaying)?.state.nowPlaying;
      return { id: room, room, state: tone ?? (app ? "on" : own.every((d) => d.state.status === "unknown") ? "none" : "ok"), text: tone ? lines[0].replace("Chromecast ", "Cast ").replace("has a problem", "problem") : app ? app.title : own.every((d) => d.state.status === "unknown") ? "Not checked" : lines[0] ?? "Working" };
    });
  }, [devices]);
  return <>
    <header className="cx-head"><h1>Overview</h1><p>{see || system ? "What is working in this hotel, and what needs someone now." : `Signed in as ${user?.displayName}, ${user?.roleLabel}.`}</p></header>
    <div className="kpis">
      {decides && <Tile label="Waiting for you" value={review && review.waiting} tone={review?.waiting ? "warn" : undefined} href="/review" note={review?.missing.length ? "Not included: " + review.missing.join(", ") : review?.waiting ? "Blocked or held until you decide" : "Nothing is held"} />}
      {see && <><Tile label="TVs and Chromecasts online" value={n(up)} of={devices.length} href="/rooms/devices?status=online" note={summary?.lastSweep ? "Checked " + timeAgo(summary.lastSweep) : "Not checked yet"} day={day && day.tvsUp.map((v, i) => v === null || day.castsUp[i] === null ? v : v + day.castsUp[i])} />
        <Tile label="Need attention" value={n(bad)} tone={bad ? "warn" : undefined} href="/rooms/devices?status=attention" note={bad ? "Offline, or a check fails" : "No problems found"} /></>}
      {system && <Tile label="Phones paired to TVs" value={castError ? null : sessions.length} href="/casting/paired" note="Guests who can cast now" day={day?.phones} />}
      {wifi && <Tile label="Guest devices online" value={online && online.length} href="/gateway/devices" note="Signed in to guest Wi-Fi" day={day?.guests} />}
      {system && <Tile label="Server running for" value={down ? null : info ? uptime(info.process.uptimeSeconds) : undefined} href="/system/server" note={info ? "Release " + info.release : undefined} />}
    </div>
    {system && <TrendPanel title="The hotel over time" views={VIEWS} />}
    {see && !!wall.length && <Panel title="Every room" note={`${wall.filter((r) => r.state === "on").length} casting, ${wall.filter((r) => r.state === "warn" || r.state === "bad").length} need attention. A TV that is switched off is normal.`} action={<Link className="btn btn-sm" href="/rooms/board">Room board</Link>}><div className="wall-scroll"><RoomWall rooms={wall} open={(room) => router.push("/rooms/board?room=" + encodeURIComponent(room))} empty="" /></div></Panel>}
    {see && <div className="overview-grid"><Trouble devices={devices} loaded={loaded} error={error} more="/rooms/devices?status=attention" />
      {system && <Panel title="What happened today" note={log?.missing.length ? "Not included: " + log.missing.join(", ") + "." : undefined} action={<Link className="btn btn-sm" href="/system/timeline">See all</Link>}>{log?.events.length ? <Events events={log.events.slice(0, 8)} /> : <div className="empty">{log === null ? "This can’t be read right now." : log ? "Nothing yet." : "Loading…"}</div>}</Panel>}</div>}
    {!see && !system && !wifi && <div className="cx-products">{pagesFor(can).map((p) => <section key={p.id} className="panel"><Link href={hrefOf(p, p.groups[0].pages[0])}><Icon name={p.icon} size={20} /><strong>{p.label}</strong></Link>
      <ul>{p.groups.flatMap((g) => g.pages).filter((v) => v.id).slice(0, 5).map((v) => <li key={v.id}><Link href={hrefOf(p, v)}>{v.label}</Link></li>)}</ul></section>)}</div>}
  </>;
}
