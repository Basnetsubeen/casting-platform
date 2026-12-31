"use client";

import { MediaTrends } from "./MediaTrends";
import {castAudience} from "../../lib/media-trends";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Score, useRating } from "../security/Rating";
import { useState } from "react";
import { useCastSessions } from "../../hooks/useCastSessions";
import { useDevices, type Device } from "../../hooks/useDeviceManager";
import { bytes, lines, lineName, networksOf, ROLES } from "../../lib/gateway";
import { channelState } from "../../lib/support";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { onWall, WALL, type Live } from "../casting/LiveWall";
import { Flow3d, toneOf, useSolid } from "../scene/View";
import type { Stop } from "../scene/flow";
import RoomWall from "./RoomWall";
import { saying, type CastRules, type Usage } from "../casting/Rules";
import { Ranked, TrendPanel, useDay, WeekMap, type View } from "../charts";
import ManagementOverview from "../ManagementOverview";
import { Panel, Table } from "../gateway/kit";
import { useGateway, useLive } from "../gateway/GatewayProvider";
import { lineState } from "../security/SdWan";
import type { ClassOut } from "../tv/types";
import type { SessionRow } from "../wifi/shared";
import type { Area, GuestNetwork, SignInPage } from "../wifi/shared";
import { Tile, Trouble, usePoll } from "./bits";

type P = { token: string };
const still = { cursor: "default" };
/** The live picture of one product. Nothing is drawn when 3D is off: the page has the same readings below. */
function FlowPanel({ title, note, centre, stops, to }: { title: string; note: string; centre: string; stops: Stop[]; to: (id: string) => string }) {
  const router = useRouter(), { solid, lost, button } = useSolid();
  return stops.length && button ? <Panel title={title} note={note} action={button}>{solid && <Flow3d stops={stops} centre={centre} lost={lost} open={(id) => router.push(to(id))} />}</Panel> : null;
}
const tvOnWall = (d: Device) => { const s = d.state.status; return { id: d.id, room: d.roomNumber!, detail: d.name, state: s === "online" ? "ok" as const : s === "degraded" ? "warn" as const : s === "offline" ? "bad" as const : "none" as const, text: s === "online" ? "Answers" : s === "degraded" ? "Fails a check" : s === "offline" ? "No answer" : "Not checked" }; };

/** Each view is one tab of the large chart. */
const CASTING: View[] = [
  { id: "casting", label: "TVs casting", lines: [["TVs casting", "casting"]] },
  { id: "phones", label: "Phones paired", lines: [["Phones paired", "phones"]] },
  { id: "online", label: "Chromecasts online", unit: "%", lines: [["Online", ["castsUp", "casts"]]] },
];
const hours = (s: number) => (s < 3600 ? Math.round(s / 60) + " min" : (s / 3600 < 10 ? Math.round(s / 360) / 10 : Math.round(s / 3600)).toLocaleString() + " h");
function Apps() {
  const [days, setDays] = useState(7), [by, setBy] = useState<"time" | "opens">("time"), history = usePoll<Usage>("/api/dm/casting/usage?days=" + Math.max(15,days), 60_000), usage = history?.slice(-days) ?? history;
  const total = new Map<string, [number, number]>();
  for (const d of usage ?? []) for (const [name, [n, s]] of Object.entries(d.apps)) { const t = total.get(name) ?? [0, 0]; total.set(name, [t[0] + n, t[1] + s]); }
  const rows = [...total].map(([name, [n, s]]) => by === "opens" ? { name, value: n, note: hours(s) } : { name, value: Math.round(s / 360) / 10, note: n.toLocaleString() + (n === 1 ? " open" : " opens") });
  return <><Panel title="Apps guests cast" note="Measured on the Chromecasts. Counted for the whole hotel, never for a room." action={<div className="cx-buttons"><select className="input" style={{ width: "auto" }} aria-label="Sort by" value={by} onChange={(e) => setBy(e.target.value as "time")}><option value="time">By time</option><option value="opens">By opens</option></select>
    <select className="input" style={{ width: "auto" }} aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))}>{[1, 7, 30, 90, 365].map((d) => <option key={d} value={d}>{d === 1 ? "Today" : `Last ${d} days`}</option>)}</select></div>}>
    {usage === null ? <div className="empty" role="alert">Can’t be read right now.</div> : <Ranked rows={rows} unit={by === "opens" ? ["open", "opens"] : ["hour", "hours"]} empty={usage ? "No app was cast in this period." : "Loading…"} />}</Panel>
  {history&&<MediaTrends kind="app" samples={castAudience(history)}/>}</>;
}
export function CastingOverview({ token }: P) {
  const { can } = useCmsAuth();
  const see = can("devices.view"), system = can("system.view");
  const { devices, error, loaded } = useDevices(see ? token : null);
  const { sessions, error: failed } = useCastSessions(system ? token : null);
  const live = usePoll<Live>(see ? "/api/dm/casting/live" : null, 5000), rules = usePoll<CastRules>(see ? "/api/dm/casting/rules" : null, 300_000), day = useDay(system)?.series;
  const router = useRouter();
  const cast = devices.filter((d) => d.platform === "chromecast" || d.castBuiltIn), n = (v: number) => error ? null : loaded ? v : undefined;
  const online = cast.filter((d) => d.state.status === "online").length, bad = cast.filter((d) => d.state.status === "offline" || d.state.status === "degraded").length;
  return <>
    <div className="kpis">
      {see && <><Tile label="Casting now" value={live && live.devices.filter((d) => d.live && d.app && !d.checkoutPending && !d.checkoutOverdue).length} href="/casting/live" note={live ? live.devices.filter((d) => d.live).length + " Chromecasts connected" : undefined} day={day?.casting} />
        <Tile label="Chromecasts online" value={n(online)} of={cast.length} href="/casting/chromecasts?status=online" note={cast.length ? "Includes TVs with Cast built in" : "None added yet"} day={day?.castsUp} />
        <Tile label="Needs attention" value={n(bad)} tone={bad ? "warn" : undefined} href="/casting/chromecasts?status=attention" note={bad ? "Offline, or a check fails" : "No problems found"} /></>}
      {system && <Tile label="Phones paired" value={failed ? null : sessions.length} href="/casting/paired" note={new Set(sessions.map((s) => s.roomNumber)).size + " rooms"} day={day?.phones} />}
    </div>
    {!!live?.devices.length && <Panel title="Rooms now" note="Only the app is known, never what a guest watches." action={<Link className="btn btn-sm" href="/casting/live">Open live</Link>}><RoomWall names={WALL} rooms={live.devices.map(onWall)} empty="" open={(id) => router.push("/casting/live?device=" + encodeURIComponent(id))} /></Panel>}
    {system && <TrendPanel title="Casting over time" views={CASTING} />}
    {see && <div className="cx-half"><Apps />{system ? <WeekMap metric="casting" title="When guests cast" unit="TVs" /> : <Trouble devices={cast} loaded={loaded} error={error} more="/casting/chromecasts?status=attention" />}</div>}
    {see && rules && <Panel title="Casting rules" action={<Link className="btn btn-sm" href="/casting/rules">{can("devices.manage") ? "Change rules" : "Open rules"}</Link>}><Table head={["Rooms", "Rules"]} empty="">{[{ id: "", name: "Every room", rule: rules.everyone }, ...rules.groups].map((g) => <tr key={g.id} style={still}><td><strong>{g.name}</strong></td><td style={{ whiteSpace: "normal" }}>{saying(g.rule)}</td></tr>)}</Table></Panel>}
    {see && system && <Trouble devices={cast} loaded={loaded} error={error} more="/casting/chromecasts?status=attention" />}
  </>;
}

const TV: View[] = [
  { id: "online", label: "TVs online", unit: "%", lines: [["Online", ["tvsUp", "tvs"]]] },
  { id: "signal", label: "Channels without a signal", lines: [["Without a signal", "channelsDown"]] },
];
const OPENED: Record<string, string> = { iptv: "Live TV and radio", wifi: "Wi-Fi", "guest-services": "Guest services", page: "Hotel pages", cast: "Casting", menus: "Menus", services: "Services", events: "Events", gallery: "Photos", weather: "Weather", videos: "Videos", music: "Music", documents: "Documents" };
function Opened() {
  const data = usePoll<{ series: { features: Record<string, number> }[] }>("/api/ops/casting-insights?days=30", 300_000), sum: Record<string, number> = {};
  for (const d of data?.series ?? []) for (const [k, v] of Object.entries(d.features)) if (OPENED[k]) sum[k] = (sum[k] ?? 0) + v;
  return <Panel title="What guests open on the TV" note="Last 30 days.">{data === null ? <div className="empty" role="alert">Can’t be read right now.</div> : <Ranked rows={Object.entries(sum).map(([k, value]) => ({ name: OPENED[k], value }))} unit={["time", "times"]} empty={data ? "Nothing opened yet." : "Loading…"} />}</Panel>;
}

type Lineup = { probeStale: boolean; channels: ({ kind: "TV" | "RADIO" } & Parameters<typeof channelState>[0])[] };
export function TvOverview({ token }: P) {
  const { can } = useCmsAuth();
  const see = can("devices.view"), content = can("content.manage"), system = can("system.view"), day = useDay(system)?.series;
  const { devices, error, loaded } = useDevices(see ? token : null);
  const lineup = usePoll<Lineup>(content ? "/api/admin/iptv/channels" : null), classes = usePoll<ClassOut[]>(content ? "/api/tv/classes" : null);
  const router = useRouter();
  const tvs = devices.filter((d) => d.kind !== "cast-dongle"), n = (v: number) => error ? null : loaded ? v : undefined;
  const live = lineup?.channels.filter((c) => c.isActive) ?? [], working = live.filter((c) => channelState(c) === "healthy").length, dead = live.filter((c) => channelState(c) === "unhealthy").length;
  const bad = tvs.filter((d) => d.state.status === "offline" || d.state.status === "degraded").length, drafts = classes?.filter((c) => c.hasDraft).length ?? 0;
  return <>
    <div className="kpis">
      {see && <><Tile label="TVs online" value={n(tvs.filter((d) => d.state.status === "online").length)} of={tvs.length} href="/iptv/tvs?status=online" note={tvs.length ? "TVs and set-top boxes" : "None added yet"} day={day?.tvsUp} />
        <Tile label="Needs attention" value={n(bad)} tone={bad ? "warn" : undefined} href="/iptv/tvs?status=attention" note={bad ? "Offline, or a check fails" : "No problems found"} /></>}
      {content && <><Tile label="Channels with a signal" value={lineup && (lineup.probeStale && live.length ? "Not known" : working)} of={lineup?.probeStale && live.length ? undefined : live.length} tone={!lineup?.probeStale && dead ? "bad" : undefined} href="/iptv/channels"
        note={lineup?.probeStale && live.length ? "The last check is out of date" : dead ? dead + " without a signal" : live.length ? "TV and radio" : "No channels yet"} />
        <Tile label="Classes" value={classes && classes.length} href="/iptv/classes" note={drafts ? drafts + " with unpublished changes" : "All published"} tone={drafts ? "warn" : undefined} /></>}
    </div>
    {!error && tvs.some((d) => d.roomNumber) && <Panel title="TVs in the rooms" action={<Link className="btn btn-sm" href="/iptv/tvs">All TVs</Link>}><RoomWall names={{ ok: "Answers", warn: "Fails a check", bad: "No answer", none: "Not checked" }} rooms={tvs.filter((d) => d.roomNumber).map(tvOnWall)} empty="" open={(id) => router.push("/iptv/tvs?device=" + encodeURIComponent(id))} /></Panel>}
    {system && <TrendPanel title="TVs and channels over time" views={TV} />}
    <div className={see && system ? "cx-half" : undefined}>{system && <Opened />}{see && <Trouble devices={tvs} loaded={loaded} error={error} more="/iptv/tvs?status=attention" />}</div>
    {content && <Panel title="What each class reaches" action={<Link className="btn btn-sm" href="/iptv/assignments">Room assignments</Link>}><Table head={["Class", "Rooms", "State"]} empty={classes === null ? "Can’t be read right now." : classes ? "No classes yet." : "Loading…"}>
      {(classes ?? []).map((c) => <tr key={c.id} style={still}><td><strong>{c.name}</strong>{c.isDefault && <small className="cx-hint">Used by rooms without a class of their own</small>}</td><td>{c.rooms}</td><td><span className={"status " + (c.published ? c.hasDraft ? "status-degraded" : "status-online" : "")}>{c.published ? c.hasDraft ? "Published, with newer changes" : "Published" : "Not published"}</span></td></tr>)}</Table></Panel>}
  </>;
}

type Room = { roomNumber: string; tablet: { lastSeen: string | null } | null; requests: { id: string; title: string; note?: string | null; createdAt: string }[] };
const ROOMS: View[] = [
  { id: "occupied", label: "Rooms occupied", lines: [["Occupied", "occupied"]] },
  { id: "requests", label: "Open requests", lines: [["Waiting for staff", "requests"]] },
  { id: "tablets", label: "iPads online", unit: "%", lines: [["Online", ["tabletsUp", "tablets"]]] },
];
export function RoomsOverview({ token }: P) {
  const { can } = useCmsAuth();
  const guests = can("guests.manage"), see = can("devices.view"), system = can("system.view"), day = useDay(system)?.series;
  const rooms = usePoll<Room[]>(guests ? "/api/ops/tablets" : null, 15_000), calls = usePoll<{ upcoming: unknown[]; missed: unknown[] }>(guests ? "/api/ops/wake-ups" : null);
  const { devices, error, loaded } = useDevices(see ? token : null);
  const router = useRouter(), fresh = (r: Room) => !!r.tablet?.lastSeen && Date.now() - Date.parse(r.tablet.lastSeen) < 120_000;
  const pads = (rooms ?? []).filter((r) => r.tablet?.lastSeen), on = pads.filter(fresh).length;
  const open = (rooms ?? []).flatMap((r) => r.requests.map((q) => ({ ...q, room: r.roomNumber }))).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return <>
    <div className="kpis">
      {guests && <><Tile label="Rooms" value={rooms && rooms.length} href="/rooms/guests" note="Set up on this server" />
        <Tile label="iPads online" value={rooms && on} of={pads.length} href="/rooms/tablets" tone={on < pads.length ? "warn" : undefined} note={pads.length ? "Seen in the last two minutes" : "None paired yet"} day={day?.tabletsUp} />
        <Tile label="Open guest requests" value={rooms && open.length} href="/rooms/tablets" tone={open.length ? "warn" : undefined} note={open.length ? "Oldest from room " + open[0].room : "Nothing waiting"} day={day?.requests} />
        <Tile label="Missed wake-up calls" value={calls && calls.missed.length} href="/rooms/wake-ups" tone={calls?.missed.length ? "bad" : undefined} note={(calls?.upcoming.length ?? 0) + " still to come"} /></>}
    </div>
    {!!rooms?.length && <Panel title="Requests and iPads by room" action={system && <Link className="btn btn-sm" href="/rooms/board">Room board</Link>}><RoomWall names={{ ok: "iPad online", warn: "Request waiting, or iPad offline", none: "No iPad" }} empty="" open={(room) => router.push(system ? "/rooms/board?room=" + encodeURIComponent(room) : "/rooms/tablets")}
      rooms={rooms.map((r) => ({ id: r.roomNumber, room: r.roomNumber, state: r.requests.length || (r.tablet?.lastSeen && !fresh(r)) ? "warn" : r.tablet?.lastSeen ? "ok" : "none", text: r.requests.length ? r.requests[0].title : !r.tablet?.lastSeen ? "No iPad" : fresh(r) ? "iPad online" : "iPad offline" }))} /></Panel>}
    {system && <TrendPanel title="Rooms over time" views={ROOMS} />}
    {guests && <Panel title="Guest requests"><Table head={["Room", "Request", "Asked"]} empty={rooms === null ? "Can’t be read right now." : rooms ? "No requests waiting." : "Loading…"}>
      {open.slice(0, 10).map((q) => <tr key={q.id} style={still}><td><strong>{q.room}</strong></td><td>{q.title}{q.note && <blockquote style={{ margin: "4px 0 0", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{q.note}</blockquote>}</td><td>{new Date(q.createdAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</td></tr>)}</Table></Panel>}
    {see && <Trouble devices={devices.filter((d) => d.roomNumber)} loaded={loaded} error={error} more="/rooms/devices?status=attention" />}
  </>;
}

const GATEWAY: View[] = [
  { id: "guests", label: "Guest devices", lines: [["Signed in", "guests"]] },
  { id: "speed", label: "Internet use", unit: "Mbps", lines: [["Download", "down"], ["Upload", "up"]] },
];
const speed = (v?: number | null) => (v == null ? "—" : (v >= 10 ? Math.round(v).toLocaleString() : v.toFixed(1)) + " Mbps");
/** Mbps used now. Null when none of them has a reading. */
const use = (rows: SessionRow[]) => { const known = rows.filter((s) => s.now); return known.length || !rows.length ? known.reduce((n, s) => n + s.now!.downKbps + s.now!.upKbps, 0) / 1000 : null; };
export function GatewayOverview(_: P) {
  const { can } = useCmsAuth();
  const net = can("network.manage"), system = can("system.view"), trend = useDay(system), day = trend?.series;
  const online = usePoll<SessionRow[]>("/api/wifi/sessions?active=1", 15_000);
  const nets = usePoll<GuestNetwork[]>(net ? "/api/wifi/networks" : null), areas = usePoll<Area[]>("/api/wifi/areas"), pages = usePoll<SignInPage[]>("/api/wifi/portals");
  const report = usePoll<{ areas: { id: string | null; name: string; online: number; signIns: number }[]; attention: number }>("/api/wifi/areas/report?days=1", 30_000);
  const down = (online ?? []).reduce((n, s) => n + s.bytesDown, 0), up = (online ?? []).reduce((n, s) => n + s.bytesUp, 0);
  const now = (id: string | null) => report?.areas.find((r) => r.id === id), alone = nets?.filter((n) => !areas?.some((a) => a.bindings.some((b) => b.network === n.id)));
  return <>
    <div className="kpis">
      <Tile label="Guest devices online" value={online && online.length} href="/gateway/devices" note="Signed in now" day={day?.guests} />
      {system && day?.down.some((v) => v !== null) && <Tile label="Internet use" value={speed(day.down.findLast((v) => v !== null))} href={net ? "/network/lines" : "/gateway/usage"} note={"Busiest today: " + speed(trend?.top?.down?.value)} day={day.down} />}
      <Tile label="Data used by them" value={online && bytes(down + up)} href="/gateway/usage" note={bytes(down) + " down, " + bytes(up) + " up"} />
      <Tile label="Service areas" value={areas && areas.length} href="/gateway/areas" tone={alone?.length ? "warn" : undefined} note={alone?.length ? alone.length + (alone.length === 1 ? " network has no area" : " networks have no area") : "Every network has one"} />
      {can("guests.manage") && <Tile label="Room charges to check" value={report && report.attention} href="/gateway/charges" tone={report?.attention ? "warn" : undefined} note={report?.attention ? "Not confirmed on the bill" : "Every charge is on its bill"} />}
    </div>
    {areas && online && <FlowPanel title="Guests online now" note="Dots are what guest devices use now, by service area." centre="Guest gateway" to={(id) => id === "internet" ? "/gateway/usage" : "/gateway/areas"} stops={[
      { id: "internet", side: "in", name: "Internet", note: use(online) === null ? "" : speed(use(online)), flow: use(online) },
      ...areas.map((a): Stop => { const mine = online.filter((s) => s.area === a.name), n = now(a.id)?.online; return { id: a.id, side: "out", name: a.name, note: [n === undefined ? "" : n + " online", use(mine) === null ? "" : speed(use(mine))].filter(Boolean).join(", "), flow: use(mine) }; })]} />}
    {system && <TrendPanel title="Guest Wi-Fi over time" views={GATEWAY} />}
    {system && <WeekMap metric="guests" title="When guests are online" unit="devices" />}
    <Panel title="Service areas" action={net && <Link className="btn btn-sm" href="/gateway/areas">Edit areas</Link>}><Table head={["Area", "Networks", "Sign-in page", "Online now", "Sign-ins, 24 hours"]} empty={areas === null ? "Can’t be read right now." : areas ? "No areas yet. Every guest network shows the hotel page." : "Loading…"}>
      {(areas ?? []).map((a) => <tr key={a.id} style={still}><td><strong>{a.name}</strong></td><td>{a.bindings.map((b) => <span key={b.subnet} className="cx-line-item">{nets?.find((n) => n.id === b.network)?.name ?? b.network ?? "Part of a network"}<small className="cx-hint mono">{b.subnet}</small></span>)}</td>
        <td>{a.portalId ? pages?.find((p) => p.id === a.portalId)?.name ?? "—" : "Hotel page"}</td><td className="cx-num">{now(a.id)?.online ?? "—"}</td><td className="cx-num">{now(a.id)?.signIns ?? "—"}</td></tr>)}</Table></Panel>
  </>;
}

type Threats = { status: { state: "off" | "starting" | "running" | "down"; policy: { threats: "off" | "watch" | "block" }; isolated: unknown[]; rules: { count: number; updated: number | null; error: string | null } }; events: { threats: { count: number; blocked: boolean; title: string; last: number; network: string }[] } };
type Attacks = { blocked: unknown[]; day: Record<string, number>; sample: { firewall: "drop" | "changed" | "unknown" }; weakKey: boolean };
const THREATS: View[] = [{ id: "threats", label: "Threats", lines: [["Found", "threats"], ["Blocked", "blocked"]] }];
/** Each line says what is true now. A reading that is missing is shown as not known, never as safe. */
export function SecurityOverview(_: P) {
  const threats = usePoll<Threats>("/api/security"), attacks = usePoll<Attacks>("/api/ops/protection");
  const { state } = useGateway(), system = useCmsAuth().can("system.view"), trend = useDay(system)?.series;
  const live = useLive(), d = state?.config;
  const found = threats?.events.threats.reduce((n, t) => n + t.count, 0) ?? 0, s = threats?.status;
  const day = attacks ? Object.values(attacks.day).reduce((n, v) => n + v, 0) : null;
  const wans = d ? lines(d) : [], rating = useRating(), traffic = usePoll<{ seconds: number; networks: { id: string; devices: number; down: number; up: number }[] }>("/api/security/traffic", 15_000);
  const stops: Stop[] = d ? [...wans.map((p): Stop => { const [tone, text] = lineState(live.current, live.stale, p.portId); return { id: p.portId, side: "in", name: lineName(p), note: text, tone: toneOf(tone), flow: null }; }),
    ...networksOf(d).map((n): Stop => { const t = traffic?.seconds ? traffic.networks.find((x) => x.id === n.id) : undefined, mine = threats?.events.threats.filter((x) => x.network === n.id) ?? [], hit = mine.reduce((c, x) => c + x.count, 0), stopped = mine.filter((x) => x.blocked).reduce((c, x) => c + x.count, 0);
      return { id: n.id, side: "out", name: n.name, note: [hit ? hit + (hit === 1 ? " threat" : " threats") : "", t ? speed(t.down + t.up) : ""].filter(Boolean).join(", "), tone: !threats || s?.state !== "running" ? "none" : hit > stopped ? "bad" : hit ? "warn" : "ok", flow: t ? t.down + t.up : null, stopped }; })] : [];
  return <>
    <Panel title="Security rating" action={<Link className="btn btn-sm" href="/security/rating">See every check</Link>}>{rating ? <Score r={rating} short /> : <div className="empty">{rating === null ? "The rating can’t be read right now." : "Checking every part…"}</div>}</Panel>
    <div className="kpis">
      <Tile label="Threats found, 7 days" value={threats && (threats.status.state === "off" ? "Off" : found)} tone={found ? "warn" : undefined} href="/security/threats" note={s?.state === "off" ? "Turn on threat protection" : found ? "Open the list to see each one" : "None"} day={trend?.threats} />
      <Tile label="Attacks on this server, 24 hours" value={attacks === null ? null : attacks && day} tone={day ? "warn" : undefined} href="/security/attacks" note={(attacks?.blocked.length ?? 0) + " devices blocked now"} />
      <Tile label="Isolated devices" value={threats && threats.status.isolated.length} tone={s?.isolated.length ? "warn" : undefined} href="/security/threats" note="Cut off from every network" />
      <Tile label="Policies" value={d && d.rules.filter((r) => !r.off).length} href="/security/policies" note={d ? networksOf(d).length + " networks" : undefined} />
    </div>
    <FlowPanel title="What is stopped, and where" note="Red dots are threats blocked in the last 7 days. They end at the device. Blue dots are traffic now." centre="Security" stops={stops} to={(id) => wans.some((p) => p.portId === id) ? "/security/sd-wan" : "/security/threats"} />
    {system && <TrendPanel title="Threats over time" views={THREATS} note="New threats in each five minutes." />}
    {!!threats?.events.threats.length && <Panel title="Most seen threats, 7 days" action={<Link className="btn btn-sm" href="/security/threats">See all</Link>}><Ranked rows={[...threats.events.threats.reduce((m, t) => { const x = m.get(t.title) ?? { name: t.title, value: 0, blocked: 0 }; x.value += t.count; if (t.blocked) x.blocked += t.count; return m.set(t.title, x); }, new Map<string, { name: string; value: number; blocked: number }>()).values()].map((t) => ({ name: t.name, value: t.value, note: t.blocked === t.value ? "Blocked" : t.blocked ? "Part blocked" : "Allowed" }))} unit={["time", "times"]} empty="" /></Panel>}
    {!!wans.length && <Panel title="Internet lines" action={<Link className="btn btn-sm" href="/security/sd-wan">SD-WAN</Link>}><Table head={["Line", "State"]} empty="">{wans.map((p) => { const [tone, text] = lineState(live.current, live.stale, p.portId); return <tr key={p.portId} style={still}><td><strong>{lineName(p)}</strong><small className="cx-hint">{ROLES[p.role]}</small></td><td><span className={"status " + tone}>{text}</span></td></tr>; })}</Table></Panel>}
  </>;
}

export function SystemOverview({ token, go }: P & { go: (section: string) => void }) {
  if (!useCmsAuth().can("system.view")) return <section className="panel"><div className="empty">Choose a page from the menu.</div></section>;
  return <ManagementOverview token={token} go={go} />;
}
