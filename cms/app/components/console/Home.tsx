"use client";

import { ArrowRight, BellRing, RadioTower, ScanLine, Tv, Wifi } from "lucide-react";
import PropertyScene from "./PropertyScene";
import Link from "next/link";
import { useMemo, useState } from "react";
import { timeAgo, useDevices, type Device } from "../../hooks/useDeviceManager";
import { gather, type HotelEvent } from "../../lib/events";
import { headline, LEVEL, stateAt, SURE, type Cause } from "../../lib/live";
import { hrefOf, pagesFor } from "../../lib/products";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { useDay } from "../charts";
import { Panel } from "../gateway/kit";
import { Icon } from "../icons";
import type { SessionRow } from "../wifi/shared";
import { Tile, usePoll } from "./bits";
import Building, { type Window } from "./Building";
import Day from "./Day";
import { Mark, useLive, useLook } from "./Live";
import { Events } from "./Timeline";

const cast = (d: Device) => d.platform === "chromecast";
/** What a room's window shows. A TV that is switched off is normal, so only its Chromecast can be missing. */
function look(room: string, own: Device[]): Window {
  const c = own.filter(cast), app = own.find((d) => d.state.nowPlaying)?.state.nowPlaying, bad = c.find((d) => d.state.status === "offline"), weak = own.find((d) => d.state.status === "degraded");
  if (bad) return { room, state: "bad", text: "The Chromecast doesn’t answer" };
  if (weak) return { room, state: "warn", text: weak.state.checks.find((x) => x.ok === false)?.label ?? "Fails a check" };
  if (app) return { room, state: "cast", text: "Casting " + app.title };
  if (own.every((d) => d.state.status === "unknown")) return { room, state: "none", text: "Not checked" };
  return { room, state: "ok", text: own.some((d) => !cast(d) && d.state.status === "offline") ? "Ready, TV off" : "Ready" };
}

function CauseRow({ cause, first, light, open }: { cause: Cause; first: boolean; light: (rooms: string[] | null) => void; open: () => void }) {
  const [word, state] = LEVEL[cause.level], on = () => light(cause.rooms.length ? cause.rooms : null);
  return <li><button type="button" className="hm-cause" data-first={first || undefined} data-state={state} onClick={open} onPointerEnter={on} onPointerLeave={() => light(null)} onFocus={on} onBlur={() => light(null)}>
    <Mark state={state} /><span className="hm-what"><small className="op-severity">{word} · {cause.product === "tv" ? "TV" : cause.product}</small><strong>{cause.title}</strong>{first && <><span>{cause.why[0]}</span>{cause.steps[0] && <span className="hm-do">{cause.steps[0].text}</span>}</>}<small>{SURE[cause.sure]}{cause.since ? ", " + timeAgo(new Date(cause.since).toISOString()) : ""}</small></span>
    {cause.explains > 1 ? <span className="hm-n"><b>{cause.explains}</b> problems</span> : <ArrowRight size={17} aria-hidden />}</button></li>;
}

/** The first page: what is wrong and why, the building, and how the day went. Each role loads only what it may read. */
export default function Home() {
  const { token, can, user } = useCmsAuth(), { found } = useLive(), [, setLook] = useLook();
  const see = can("devices.view"), system = can("system.view"), wifi = can("guests.manage") || can("network.manage"), decides = pagesFor(can).some((p) => p.id === "review");
  const { devices, error, loaded } = useDevices(see ? token : null, 15_000), trends = useDay(system);
  const review = usePoll<{ waiting: number; missing: string[] }>(decides ? "/api/ops/review?brief=1" : null), online = usePoll<SessionRow[]>(wifi ? "/api/wifi/sessions?active=1" : null);
  const start = useMemo(() => Math.floor(Date.now() / 3_600_000) * 3_600_000, []), log = usePoll<{ events: HotelEvent[]; missing: string[]; cut: boolean }>(system ? `/api/ops/timeline?from=${start - 24 * 3_600_000}&to=${start + 24 * 3_600_000}` : null, 30_000);
  const [lit, setLit] = useState<Set<string> | null>(null), [at, setAt] = useState<number | null>(null), [small, setSmall] = useState(false);

  const rooms = useMemo(() => { const m = new Map<string, Device[]>(); for (const d of devices) if (d.roomNumber) m.set(d.roomNumber, [...(m.get(d.roomNumber) ?? []), d]); return [...m]; }, [devices]);
  const upNow = useMemo(() => [...devices.map((d) => ({ id: d.id, up: d.state.status === "unknown" ? null : d.state.status !== "offline" })), ...(found?.equipment ?? []).map((e) => ({ id: e.id, up: e.status === "online" ? true : e.status === "offline" ? false : null }))], [devices, found?.equipment]);
  // Before the oldest event that was kept, nothing is known.
  const blind = at !== null && !!log && (log.missing.length > 0 || (log.cut && at < (log.events.at(-1)?.at ?? Infinity)));
  const then = at === null || !log ? null : blind ? new Map<string, boolean | null>(upNow.map((d) => [d.id, null])) : stateAt(upNow, log.events, at);
  const windows = rooms.map(([room, own]): Window => { if (!then) return look(room, own); const c = own.filter(cast).map((d) => then.get(d.id)); return c.includes(false) ? { room, state: "bad", text: "The Chromecast didn’t answer" } : !c.length || c.some((v) => v == null) ? { room, state: "none", text: "Not known" } : { room, state: "ok", text: "The Chromecast answered" }; });
  const casts = devices.filter(cast), n = (v: number) => (error ? null : loaded ? v : undefined), up = casts.filter((d) => d.state.status === "online" || d.state.status === "degraded").length;
  const main = found?.cases.filter((c) => c.level !== "low") ?? [], minor = found?.cases.filter((c) => c.level === "low") ?? [], shown = small || !main.length ? [...main, ...minor] : main;

  if (!see && !system && !wifi) return <><header className="cx-head"><h1>Overview</h1><p>Signed in as {user?.displayName}, {user?.roleLabel}.</p></header>
    <div className="cx-products">{pagesFor(can).map((p) => <section key={p.id} className="panel"><Link href={hrefOf(p, p.groups[0].pages[0])}><Icon name={p.icon} size={20} /><strong>{p.label}</strong></Link>
      <ul>{p.groups.flatMap((g) => g.pages).filter((v) => v.id).slice(0, 5).map((v) => <li key={v.id}><Link href={hrefOf(p, v)}>{v.label}</Link></li>)}</ul></section>)}</div></>;
  return <div className="hm">
    <header className="hm-head op-overview"><PropertyScene />
      <div className="op-overview-copy">
      <div className="op-label">Property overview</div><h1>{found ? headline(found) : found === null ? "The hotel’s readings can’t be read right now" : see || system ? "Checking the hotel…" : "Overview"}</h1>
      {found && <p>{found.problems > found.cases.length && found.cases.length > 0 && <>Grouped from {found.problems} alerts. </>}Checked at {new Date(found.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.{found.quiet ? ` ${found.quiet} ${found.quiet === 1 ? "TV is" : "TVs are"} switched off, which is normal.` : ""}{found.missing.length ? ` Not included: ${found.missing.join(", ")}.` : ""}</p>}</div></header>
    <div className="kpis">
      {see && <><Tile icon={<ScanLine size={18} aria-hidden />} label="Cast devices online" value={n(up)} of={casts.length} href="/casting/chromecasts" tone={loaded && up < casts.length * 0.95 ? "warn" : undefined} /><Tile icon={<RadioTower size={18} aria-hidden />} label="Casting now" value={n(casts.filter((d) => d.state.nowPlaying).length)} href="/casting/live" /><Tile icon={<Tv size={18} aria-hidden />} label="TVs on" value={n(devices.filter((d) => !cast(d) && d.state.status === "online").length)} of={devices.length - casts.length} href="/iptv/tvs" /></>}
      {wifi && <Tile icon={<Wifi size={18} aria-hidden />} label="Guest devices online" value={online && online.length} href="/gateway/devices" />}
      {decides && <Tile icon={<BellRing size={18} aria-hidden />} label="Waiting for you" value={review && review.waiting} tone={review?.waiting ? "warn" : undefined} href="/review" note={review?.missing.length ? "Not included: " + review.missing.join(", ") : undefined} />}
    </div>
    <div className="hm-main op-workspace" data-solo={!see || undefined}>
      <section className="hm-causes panel" aria-label="Causes"><header><h2>Incident queue</h2>{found && <span className="op-total">{found.cases.length}</span>}</header>
        {!found ? <div className="empty">{found === null ? "This can’t be read right now." : "Loading…"}</div> : !found.cases.length ? <div className="empty">{found.missing.length ? "No incidents reported by the available services." : "No open incidents."}</div>
          : <ol>{shown.map((c, i) => <CauseRow key={c.id} cause={c} first={i === 0} light={(r) => setLit(r && new Set(r))} open={() => setLook({ kind: "cause", id: c.id })} />)}</ol>}
        {!!minor.length && !!main.length && <button type="button" className="hm-more" aria-expanded={small} onClick={() => setSmall(!small)}>{small ? "Hide" : "Show"} {minor.length} low-priority {minor.length === 1 ? "issue" : "issues"}</button>}</section>
      {see && (error ? <p className="notice notice-error" role="alert">{error}</p> : !loaded ? <div className="bd empty">Loading…</div> : !rooms.length ? <Panel title="The building"><div className="empty">No room has a TV or Chromecast yet. <Link href="/rooms/setup">Set up devices</Link></div></Panel>
        : <Building rooms={windows} found={found} lit={then ? null : lit} past={then && at !== null ? new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : null} at={then ? at : null} gear={then ?? undefined} open={(room) => setLook({ kind: "room", id: room })} />)}
    </div>
    {system && <Day trends={trends} events={log?.events ?? []} at={at} setAt={setAt} />}
    {system && <Panel title="Recent activity" note={log?.missing.length ? "Not included: " + log.missing.join(", ") + "." : undefined} action={<Link className="btn btn-sm" href="/system/timeline">See all</Link>}>{log?.events.length ? <Events events={gather(log.events).slice(0, 10)} /> : <div className="empty">{log === null ? "This can’t be read right now." : log ? "Nothing yet." : "Loading…"}</div>}</Panel>}
  </div>;
}
