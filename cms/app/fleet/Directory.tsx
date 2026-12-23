import { useEffect, useState, type ReactNode } from "react";
import {
  Network,
  Activity,
  BedDouble,
  Building2,
  ChevronDown,
  ChevronRight,
  Globe2,
  Layers,
  Server,
  Monitor,
  Tablet,
  Users,
  ScrollText,
  Bell,
  LayoutDashboard,
  RefreshCw,
  PanelLeft,
} from "lucide-react";
import { byFloor } from "../lib/rooms";
import type { Client } from "./Dashboard";
import "./directory.css";

export type Site = { id: string; name: string; region: string; siteGroup: string; brand: string | null };
export type Branch = { region?: string; group?: string; brand?: string; site?: string };
type Tree = { rows: Site[]; staff: boolean };
const tabs = {
  overview: ["Overview", LayoutDashboard],
  servers: ["Servers", Server],
  checks: ["Server logs", Activity],
  rooms: ["Rooms", BedDouble],
  devices: ["Devices", Monitor],
  tablets: ["iPads", Tablet],
  alerts: ["Alerts", Bell],
  users: ["Site users", Users],
  logs: ["Site logs", ScrollText],
} as const;
type Tab = keyof typeof tabs;
const locationOf = (h: Site) => ({ region: h.region, group: h.siteGroup, brand: h.brand ?? "", site: h.id });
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
        <p>{data.setup.expected} waiting to join · {data.setup.waiting} new, not in a room</p>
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
function Branches({
  rows,
  branch,
  select,
  searching,
  inside,
  parent = {},
  level = 0,
}: {
  rows: Site[];
  branch: Branch;
  select: (b: Branch) => void;
  searching: boolean;
  inside: (site: Site) => ReactNode;
  parent?: Branch;
  level?: number;
}) {
  const [open, expand] = useState<Set<string>>(new Set());
  const field = (["region", "group", "brand", "site"] as const)[level];
  const Icon = [Globe2, Layers, Building2, Server][level];
  const groups = new Map<string, Site[]>();
  for (const h of rows) {
    const name = locationOf(h)[field];
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(h);
  }
  return (
    <ul>
      {Array.from(groups, ([key, sites]) => {
        const leaf = level === 3;
        const next = { ...parent, [field]: key };
        const label = leaf ? sites[0].name : key || "Unassigned";
        const active = Object.entries(next).every(([k, v]) => branch[k as keyof Branch] === v);
        const shown = (searching && !leaf) || open.has(key);
        function toggle() {
          const s = new Set(open);
          if (shown) s.delete(key);
          else s.add(key);
          expand(s);
        }
        return (
          <li key={key}>
            <div className="dt-node" data-path={active}>
              {(leaf || !searching) && (
                <button
                  aria-expanded={shown}
                  aria-label={(shown ? "Collapse " : "Expand ") + label}
                  onClick={toggle}
                >
                  {shown ? <ChevronDown /> : <ChevronRight />}
                </button>
              )}
              <button
                aria-pressed={active && Object.keys(branch).length === level + 1}
                title={leaf ? sites[0].id : label}
                onClick={() => {
                  if (!shown) toggle();
                  select(next);
                }}
              >
                <Icon />
                <span>{label}</span>
                {!leaf && <small>{sites.length}</small>}
              </button>
            </div>
            {!leaf && shown && (
              <Branches
                rows={sites}
                level={level + 1}
                branch={branch}
                parent={next}
                select={select}
                searching={searching}
                inside={inside}
              />
            )}
            {leaf && shown && <div className="dt-inside">{inside(sites[0])}</div>}
          </li>
        );
      })}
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
          (x.host?.slot ? " · " + x.host.slot : "") +
          (x.simulated ? " · Test" : ""),
        "Disk " + percent(x.host?.diskFree) + " · RAM " + percent(x.host?.memoryFree),
        state || (x.issues ? "Attention" : "Online") + (x.score != null ? " · " + x.score + "/100" : ""),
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
        x.score + "/100" + (x.simulated ? " · Test" : ""),
        [...(x.failed ?? []).map((s) => s + " down"), ...(x.degraded ?? []).map((s) => s + " warning")].join(
          ", ",
        ) || "None reported",
        (x.faults ?? 0) + " faults · " + (x.overdue ?? 0) + " iPads overdue",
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
  const path = "/portfolio/resources?" + new URLSearchParams({ ...branch, ...(room && { room }), kind, page: String(page), q });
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
        <h2>{tabs[kind][0]}</h2>
        <input
          type="search"
          aria-label={"Search " + tabs[kind][0]}
          placeholder="Search this branch"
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
                : "Last reported inventory. Select a site to open its operations view."}
        {coverage && (
          <span>
            {" "}
            · {coverage.reporting} of {coverage.total} enrolled sites reporting this data
            {kind === "users" && coverage.truncated ? " · Lists limited to 500 accounts per site" : ""}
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
                  <th>Site</th>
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
                        {r.region} · {r.siteGroup} · {r.brand || "Unassigned"}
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
          {!data.rows.length && <p className="fl-empty">No matching records for this branch.</p>}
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

export function Directory({
  demo,
  call,
  branch,
  select,
  children,
  revision,
  refresh,
  details,
}: {
  demo?: boolean;
  call: Client;
  branch: Branch;
  select: (b: Branch) => void;
  children: ReactNode;
  revision: number;
  refresh: () => void;
  details: string;
}) {
  const [tab, change] = useState<Tab>("overview"),
    [q, search] = useState(""),
    [tree, set] = useState<Tree | null>(),
    [hidden, hide] = useState(false),
    [place, setPlace] = useState<Place>();
  useEffect(() => {
    const ac = new AbortController();
    if (demo) return;
    call("/portfolio/tree", undefined, ac.signal)
      .then((r) => {
        if (!ac.signal.aborted) set(r as unknown as Tree);
      })
      .catch(() => {
        if (!ac.signal.aborted) set(null);
      });
    return () => ac.abort();
  }, [revision, call, demo]);
  if (demo) return <>{children}</>;
  const match = q.trim().toLowerCase();
  const rows =
    tree?.rows.filter((h) =>
      [h.region, h.siteGroup, h.brand, h.name, h.id].some((v) => v?.toLowerCase().includes(match)),
    ) ?? [];
  const hotel = tree?.rows.find((r) => r.id === details);
  const focus = hotel ? locationOf(hotel) : details ? { ...branch, site: details } : branch;
  const room = place && place.site === focus.site ? place.room : undefined;
  function choose(next: Branch) {
    setPlace(undefined);
    select(next);
  }
  const labels = [
    focus.region,
    focus.group,
    focus.brand === "" ? "Unassigned" : focus.brand,
    hotel?.name ?? (focus.site && tree?.rows.find((r) => r.id === focus.site)?.name),
    room && "Room " + room,
  ].filter(Boolean);
  const active = !tree?.staff && (tab === "logs" || tab === "users") ? "overview" : tab;
  return (
    <div className="dt-layout" data-hidden={hidden}>
      {!hidden && (
        <aside className="dt-tree">
          <h2>
            <Network size={18} /> Site directory
          </h2>
          <input
            placeholder="Find site or brand"
            aria-label="Search site tree"
            type="search"
            value={q}
            onChange={(e) => search(e.target.value)}
          />
          <nav aria-label="Organisation tree">
            <button
              className="dt-all"
              aria-pressed={!labels.length}
              onClick={() => {
                search("");
                choose({});
              }}
            >
              All sites<span>{tree?.rows.length}</span>
            </button>
            {!tree ? (
              <p>{tree === null ? "Couldn’t load sites." : "Loading sites…"}</p>
            ) : !rows.length ? (
              <p>No matching sites</p>
            ) : (
              <Branches
                rows={rows}
                branch={focus}
                select={choose}
                searching={!!match}
                inside={(h) => (
                  <SiteRooms
                    site={h.id}
                    call={call}
                    place={place}
                    revision={revision}
                    enter={(room) => {
                      select(locationOf(h));
                      setPlace({ site: h.id, room });
                      change("devices");
                    }}
                  />
                )}
              />
            )}
          </nav>
        </aside>
      )}
      <section className="dt-main">
        <div className="dt-head">
          <button
            className="fl-btn"
            aria-label="Toggle site directory"
            aria-expanded={!hidden}
            onClick={() => hide(!hidden)}
          >
            <PanelLeft size={17} />
          </button>
          <strong>{labels.length ? labels.join("  /  ") : "All sites"}</strong>
          {active !== "overview" && (
            <button className="fl-btn" aria-label="Refresh directory" onClick={refresh}>
              <RefreshCw size={16} />
            </button>
          )}
        </div>
        <nav className="dt-tabs" aria-label="Site records">
          {(Object.keys(tabs) as Tab[])
            .filter((t) => tree?.staff || (t !== "users" && t !== "logs"))
            .map((t) => {
              const [label, Icon] = tabs[t];
              return (
                <button key={t} aria-pressed={active === t} onClick={() => change(t)}>
                  <Icon size={16} />
                  {label}
                </button>
              );
            })}
        </nav>
        {active === "overview" ? (
          children
        ) : (
          <Resources
            key={active + JSON.stringify([focus, room])}
            room={active === "devices" || active === "rooms" || active === "tablets" ? room : undefined}
            branch={focus}
            call={call}
            kind={active}
            revision={revision}
            open={(h) => {
              choose(locationOf(h));
              change("overview");
            }}
          />
        )}
      </section>
    </div>
  );
}
