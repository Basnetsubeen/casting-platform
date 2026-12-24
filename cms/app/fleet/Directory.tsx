import { useEffect, useMemo, useState, type ReactNode } from "react";
import { BedDouble, ChevronDown, ChevronRight, Layers, PanelLeft, RefreshCw, Server } from "lucide-react";
import { byFloor } from "../lib/rooms";
import type { Client } from "./Dashboard";
import { UNIT_ICON } from "./Organisation";
import { indexTree, KINDS, placeOf, type Index, type Site, type Tree } from "./tree";
import "./directory.css";

export type Branch = { unit?: string; site?: string };
const tabs = {
  overview: "Overview",
  servers: "Servers",
  checks: "Server logs",
  rooms: "Rooms",
  devices: "Devices",
  tablets: "iPads",
  alerts: "Alerts",
  users: "Site users",
  logs: "Site logs",
} as const;
type Tab = keyof typeof tabs;
type Place = { site: string; room: string };
type SiteRoomData = {
  live: boolean;
  setup: { expected: number; waiting: number } | null;
  unplaced: number;
  rooms: { number: string; tablet: string; devices: number; faults: number }[];
};
/** Floors and rooms of one site, loaded when the site is opened. */
function SiteRooms({ site, call, place, enter, revision }: { site: string; call: Client; place?: Place; enter: (room: string) => void; revision: number }) {
  const [data, set] = useState<SiteRoomData | null>();
  const [open, expand] = useState<Set<string>>(new Set());
  useEffect(() => {
    const ac = new AbortController();
    call("/portfolio/rooms?" + new URLSearchParams({ site }), undefined, ac.signal).then(
      (r) => !ac.signal.aborted && set(r as unknown as SiteRoomData),
      () => !ac.signal.aborted && set(null),
    );
    return () => ac.abort();
  }, [call, site, revision]);
  if (!data) return <p>{data === null ? "Couldn’t load rooms." : "Loading rooms…"}</p>;
  return (
    <>
      {!data.live && <p>Not reporting. Showing the last known rooms.</p>}
      {data.setup && data.setup.expected + data.setup.waiting > 0 && (
        <p>{data.setup.expected} waiting to join, {data.setup.waiting} new and not in a room</p>
      )}
      {!data.rooms.length && <p>No rooms reported.</p>}
      <ul>
        {byFloor(data.rooms, (r) => r.number).map((f) => {
          const shown = open.has(f.label);
          const faults = f.rooms.reduce((n, r) => n + r.faults, 0);
          return (
            <li key={f.label}>
              <div className="dt-node">
                <button
                  aria-expanded={shown}
                  onClick={() => expand((s) => (shown ? new Set([...s].filter((x) => x !== f.label)) : new Set([...s, f.label])))}
                >
                  {shown ? <ChevronDown /> : <ChevronRight />}
                  <Layers />
                  <span>{f.label}</span>
                  <small>{faults ? faults + " down" : f.rooms.length}</small>
                </button>
              </div>
              {shown && (
                <ul>
                  {f.rooms.map((r) => (
                    <li key={r.number}>
                      <div className="dt-node" data-path={place?.site === site && place.room === r.number}>
                        <button aria-pressed={place?.site === site && place.room === r.number} onClick={() => enter(r.number)}>
                          <BedDouble />
                          <span>{r.number}</span>
                          <small title={r.devices + (r.devices === 1 ? " device" : " devices")}>{r.faults ? r.faults + " down" : r.devices}</small>
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {data.unplaced > 0 && <p>{data.unplaced} devices have no room.</p>}
    </>
  );
}
/** The organisation as a tree of buttons, down to each hotel's floors and rooms. */
function Branches({ index, parent, focus, select, open, toggle, only, inside }: {
  index: Index; parent: string | null; focus: Branch; select: (b: Branch) => void; open: Set<string>; toggle: (id: string) => void;
  /** While searching: the parts and hotels to show. */
  only?: Set<string>; inside: (site: Site) => ReactNode;
}) {
  const units = index.children(parent).filter((u) => !only || only.has(u.id));
  const hotels = index.hotels(parent).filter((h) => !only || only.has(h.id));
  const node = (id: string, label: string, Mark: typeof Server, shown: boolean, active: boolean, choose: () => void, extra: ReactNode, body: ReactNode, title = label) => (
    <li key={id}>
      <div className="dt-node" data-path={active}>
        <button aria-expanded={shown} aria-label={(shown ? "Collapse " : "Expand ") + label} onClick={() => toggle(id)}>{shown ? <ChevronDown /> : <ChevronRight />}</button>
        <button aria-pressed={active} title={title} onClick={() => { if (!shown) toggle(id); choose(); }}><Mark /><span>{label}</span>{extra}</button>
      </div>
      {shown && body}
    </li>
  );
  return (
    <ul>
      {units.map((u) => node(u.id, u.name, UNIT_ICON[u.kind], !!only || open.has(u.id), !focus.site && focus.unit === u.id, () => select({ unit: u.id }),
        <small title={KINDS[u.kind]}>{index.count(u.id)}</small>,
        <Branches index={index} parent={u.id} focus={focus} select={select} open={open} toggle={toggle} only={only} inside={inside} />))}
      {hotels.map((h) => node(h.id, h.name, Server, open.has(h.id), focus.site === h.id, () => select({ unit: h.unitId ?? undefined, site: h.id }), null, <div className="dt-inside">{inside(h)}</div>, h.id))}
    </ul>
  );
}

type Item = {
  id?: string;
  kind?: string;
  label?: string;
  number?: string;
  platform?: string;
  room?: string;
  status?: string | number;
  seen?: string;
  checked?: string;
  tablet?: string;
  brand?: string;
  model?: string;
  firmware?: string;
  title?: string;
  severity?: string;
  since?: string;
  acknowledged?: boolean;
  actor?: string;
  route?: string;
  method?: string;
  at?: string | number;
  username?: string;
  role?: string;
  active?: boolean;
  locked?: boolean;
  lastLogin?: string;
  host?: { release?: string; slot?: string; diskFree?: number; memoryFree?: number };
  requests?: number;
  failed?: string[];
  degraded?: string[];
  overdue?: number;
  faults?: number;
  score?: number;
  issues?: boolean;
  simulated?: boolean;
};
type Row = Site & { registered: boolean; received: string | null; item: Item };
type Page = {
  rows: Row[];
  next: boolean;
  now: number;
  coverage?: { total: number; reporting: number; truncated: number };
};
const date = (v?: string | number | null) =>
  v ? new Date(v).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";
const percent = (n?: number) => (n == null ? "—" : n + "%");
const headings = {
  servers: ["OS release", "Capacity available", "Health", "Last report"],
  checks: ["Health", "Service issues", "Devices", "Checked"],
  rooms: ["Room", "Configuration", "Open requests", "iPad"],
  devices: ["Device", "Room", "State", "Last check"],
  tablets: ["iPad", "Room", "State", "Last report"],
  alerts: ["Incident", "Severity", "State", "Opened"],
  users: ["Username", "Local role", "Account", "Last login"],
  logs: ["Action", "Operator", "HTTP status", "Time"],
};
type Resource = keyof typeof headings;
function cells(kind: Resource, row: Row, now: number) {
  const x = row.item;
  const state = !row.registered
    ? "Revoked"
    : !row.received
      ? "Waiting"
      : now - Date.parse(row.received) > 180000
        ? "Offline"
        : "";
  switch (kind) {
    case "servers":
      return [
        (x.host?.release ?? "Unknown") +
          (x.host?.slot ? ", slot " + x.host.slot : "") +
          (x.simulated ? " (test)" : ""),
        "Disk " + percent(x.host?.diskFree) + ", memory " + percent(x.host?.memoryFree),
        state || (x.issues ? "Attention" : "Online") + (x.score != null ? ", " + x.score + "/100" : ""),
        date(row.received),
      ];
    case "rooms":
      return [
        x.number,
        x.active ? "Active" : "Inactive",
        x.requests,
        x.tablet ? state || x.status : "Unassigned",
      ];
    case "checks":
      return [
        x.score + "/100" + (x.simulated ? " (test)" : ""),
        [...(x.failed ?? []).map((s) => s + " down"), ...(x.degraded ?? []).map((s) => s + " warning")].join(
          ", ",
        ) || "None reported",
        (x.faults ?? 0) + " faults, " + (x.overdue ?? 0) + " iPads overdue",
        date(x.at),
      ];
    case "users":
      return [
        x.username,
        x.role?.replaceAll("_", " "),
        !x.active ? "Disabled" : x.locked ? "Locked" : "Active",
        date(x.lastLogin),
      ];
    case "logs":
      return [(x.method ?? "") + " " + x.route, x.actor, x.status, date(x.at)];
    case "alerts":
      return [x.title, x.severity, x.acknowledged ? "Acknowledged" : "Open", date(x.since)];
    case "tablets":
      return ["Room iPad", x.number, state || x.status, date(x.tablet)];
    case "devices":
      return [
        <span>
          {x.label || [x.brand, x.model].filter(Boolean).join(" ") || x.platform || x.kind}
          <small>{x.firmware ? "Firmware " + x.firmware : x.id || x.kind}</small>
        </span>,
        x.room || "—",
        state || x.status,
        date(x.checked || x.seen),
      ];
  }
}

function Resources({
  kind,
  branch,
  call,
  open,
  revision,
  room,
}: {
  room?: string;
  kind: Resource;
  branch: Branch;
  call: Client;
  open: (h: Site) => void;
  revision: number;
}) {
  const [page, go] = useState(1),
    [q, search] = useState("");
  const [result, set] = useState<{ path: string; data: Page } | null>(),
    [failed, fail] = useState(false);
  const path = "/portfolio/resources?" + new URLSearchParams({ ...(branch.site ? { site: branch.site } : branch.unit ? { unit: branch.unit } : {}), ...(room && { room }), kind, page: String(page), q });
  useEffect(() => {
    const ac = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const data = (await call(path, undefined, ac.signal)) as unknown as Page;
        if (!ac.signal.aborted) {
          set({ path, data });
          fail(false);
        }
      } catch {
        if (!ac.signal.aborted) {
          set(null);
          fail(true);
        }
      }
    }, 180);
    return () => {
      ac.abort();
      clearTimeout(timer);
    };
  }, [call, path, revision]);
  const data = result?.path === path ? result.data : undefined;
  const coverage = data?.coverage;
  return (
    <section className="fl-panel dt-results">
      <div className="fl-flex">
        <h2>{tabs[kind]}</h2>
        <input
          type="search"
          aria-label={"Search " + tabs[kind].toLowerCase()}
          placeholder="Search here"
          maxLength={100}
          value={q}
          onChange={(e) => {
            search(e.target.value);
            go(1);
          }}
        />
      </div>
      <p>
        {kind === "checks"
          ? "Recent appliance health checks, newest first. Up to 60 samples per site."
          : kind === "logs"
            ? "Latest 100 console audit events per site, newest first."
            : kind === "users"
              ? "Local console accounts. Manage central accounts under Users."
              : kind === "alerts"
                ? "Open service incidents from the latest reports."
                : "Last reported inventory. Choose a hotel to open it."}
        {coverage && (
          <span>
            {" "}
            {coverage.reporting} of {coverage.total} registered hotels report this.
            {kind === "users" && coverage.truncated ? " Lists stop at 500 accounts per hotel." : ""}
          </span>
        )}
      </p>
      {failed ? (
        <p role="alert">Directory unavailable. Refresh to retry.</p>
      ) : !data ? (
        <p role="status">Loading…</p>
      ) : (
        <>
          <div className="dt-scroll">
            <table>
              <thead>
                <tr>
                  <th>Hotel</th>
                  {headings[kind].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r, i) => (
                  <tr key={i}>
                    <td>
                      <button className="fl-link" onClick={() => open(r)}>
                        {r.name}
                      </button>
                      <small>
                        {placeOf(r)}
                      </small>
                      {(!r.registered || !r.received || data.now - Date.parse(r.received) > 180000) && (
                        <small>Last known data</small>
                      )}
                    </td>
                    {cells(kind, r, data.now).map((c, j) => (
                      <td key={j}>{c}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!data.rows.length && <p className="fl-empty">Nothing matches here.</p>}
          <div className="fl-flex">
            <button className="fl-btn" disabled={page === 1} onClick={() => go(page - 1)}>
              Previous
            </button>
            Page {page}
            <button className="fl-btn" disabled={!data.next} onClick={() => go(page + 1)}>
              Next
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** The hotels of one place: the tree beside it, the way back up above it, and its records below. */
export function Directory({ demo, call, tree, branch, select, children, revision, refresh, details, name, sub, actions }: {
  demo?: boolean; call: Client; tree: Tree | null | undefined; branch: Branch; select: (b: Branch) => void; children: ReactNode; revision: number; refresh: () => void;
  details: string; name?: string; sub?: ReactNode; actions?: ReactNode;
}) {
  const [tab, change] = useState<Tab>("overview"), [q, search] = useState(""), [open, setOpen] = useState<Set<string>>(new Set());
  const [hidden, hide] = useState(false), [place, setPlace] = useState<{ site: string; room: string }>();
  const index = useMemo(() => tree && indexTree(tree), [tree]);
  // A narrow screen starts on the hotels, with the tree one button away.
  useEffect(() => { if (window.matchMedia("(max-width: 1240px)").matches) hide(true); }, []);
  const hotel = tree?.rows.find((r) => r.id === details);
  const focus: Branch = details ? { unit: hotel?.unitId ?? undefined, site: details } : branch;
  const trail = index?.path(focus.unit) ?? [];
  // Whatever is chosen is visible in the tree.
  const above = trail.map((u) => u.id).join();
  useEffect(() => { if (above) setOpen((s) => new Set([...s, ...above.split(",")])); }, [above]);
  const room = place && place.site === focus.site ? place.room : undefined;
  const choose = (next: Branch) => { setPlace(undefined); select(next); };
  const match = q.trim().toLowerCase();
  const only = useMemo(() => {
    if (!match || !tree || !index) return undefined;
    const found = new Set<string>(), up = (id?: string | null) => index.path(id).forEach((u) => found.add(u.id));
    for (const h of tree.rows) if ([h.name, h.id, ...index.path(h.unitId).map((u) => u.name)].some((v) => v.toLowerCase().includes(match))) { found.add(h.id); up(h.unitId); }
    for (const u of tree.units) if (u.name.toLowerCase().includes(match)) up(u.id);
    return found;
  }, [match, tree, index]);
  const active = !tree?.staff && (tab === "logs" || tab === "users") ? "overview" : tab;
  const crumbs: [string, Branch][] = [["All hotels", {}], ...trail.map((u): [string, Branch] => [u.name, { unit: u.id }])];
  if (details) crumbs.push([hotel?.name ?? name ?? details, focus]);
  if (room) crumbs.push(["Room " + room, focus]);
  const title = crumbs.pop()![0];
  const head = <header className="cx-head">
    {!demo && crumbs.length > 0 && <nav aria-label="Location"><ol className="dt-crumbs">{crumbs.map(([label, to], i) => <li key={i}><button type="button" onClick={() => choose(to)}>{label}</button></li>)}</ol></nav>}
    <div className="fl-flex dt-title"><h1>{demo && details ? name ?? details : title}</h1><div className="fl-actions">
      {!demo && <button type="button" className="fl-btn" aria-expanded={!hidden} onClick={() => hide(!hidden)}><PanelLeft size={17} aria-hidden /> {hidden ? "Show" : "Hide"} directory</button>}
      {active === "overview" ? actions : <button type="button" className="fl-btn" aria-label="Refresh" onClick={refresh}><RefreshCw size={16} /></button>}</div></div>
    {active === "overview" && sub}
    {!demo && <nav className="cx-tabs dt-tabs" aria-label="Records">{(Object.keys(tabs) as Tab[]).filter((t) => tree?.staff || (t !== "users" && t !== "logs"))
      .map((t) => <button type="button" key={t} aria-current={active === t ? "page" : undefined} onClick={() => change(t)}>{tabs[t]}</button>)}</nav>}
  </header>;
  if (demo) return <>{head}{children}</>;
  return (
    <div className="dt-layout" data-hidden={hidden}>
      {!hidden && (
        <aside className="dt-tree" aria-label="Directory">
          <input placeholder="Find a hotel, brand or region" aria-label="Find in the directory" type="search" value={q} onChange={(e) => search(e.target.value)} />
          <nav aria-label="Organisation">
            <button className="dt-all" aria-pressed={!focus.unit && !focus.site} onClick={() => { search(""); choose({}); }}>All hotels<span>{tree?.rows.length}</span></button>
            {!tree || !index ? <p>{tree === null ? "Couldn’t load the directory." : "Loading…"}</p> : only && !only.size ? <p>Nothing matches.</p> : (
              <Branches index={index} parent={null} focus={focus} select={choose} open={open} only={only}
                toggle={(id) => setOpen((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; })}
                inside={(h) => <SiteRooms site={h.id} call={call} place={place} revision={revision}
                  enter={(room) => { select({ unit: h.unitId ?? undefined, site: h.id }); setPlace({ site: h.id, room }); change("devices"); }} />} />
            )}
          </nav>
        </aside>
      )}
      <section className="dt-main">
        {head}
        {active === "overview" ? children : (
          <Resources key={active + JSON.stringify([focus, room])} room={active === "devices" || active === "rooms" || active === "tablets" ? room : undefined}
            branch={focus} call={call} kind={active} revision={revision} open={(h) => { choose({ site: h.id }); change("overview"); }} />
        )}
      </section>
    </div>
  );
}
