import OperationsAssistant from "../components/OperationsAssistant";
import { GatewayAccess } from "./GatewayAccess";
import FleetTerminal from "./FleetTerminal";
import { RoutingBatches } from "./RoutingBatches";
import { TransferReview, reviewMessage } from "./TransferReview";
import { ActiveSessions } from "./ActiveSessions";
import { SignInSecurity } from "./SignInSecurity";
import { Security } from "./Security";
import { Gateways } from "./Gateways";
import { Directory, type Branch } from "./Directory";
import { FleetShell, HASH } from "./FleetShell";
import { Find } from "./Find";
import RoomWall from "../components/console/RoomWall";
import type { Place } from "../components/scene/View";
import { roomsNow } from "../lib/rooms";
import { HotelCauses, Now } from "./Now";
import MonthlyReport from "../components/MonthlyReport";
import { FLEET, Spark, TrendPanel, type View } from "../components/charts";
import { usePoll } from "../components/console/bits";
import { Organisation } from "./Organisation";
import { Devices } from "./Devices";
import { AlertRules } from "./AlertRules";
import { AdminCentre } from "./AdminCentre";
import { Standards } from "./Standards";
import { Updates } from "./Updates";
import { indexTree, placeOf, type Tree } from "./tree";
import { GuestHistory } from "./GuestHistory";
import { FleetCasting } from "./Casting";
import { FleetUptime } from "./Uptime";
import { GuestJourneys } from "./GuestJourneys";
import { FleetQuality } from "../components/Quality";
import { SiteAccess, MyVpn } from "./SiteAccess";
import { Improvements } from "./Improvements";
import { Automation } from "./Automation";
import { FleetHealth, HotelHealth, Score, serviceFilterName, type HealthTotals, type HealthReport } from "./Health";
import { HotelCopies, LateCopies } from "./Copies";
import { RecoveryBadge, RecoveryDetail, RecoveryFilters, recoveryLabels, type Recovery, type RecoveryCounts, type RecoveryStatus } from "./Recovery";
import { AlertsDetail, type HotelAlert } from "./Alerts";
import { BrandFilter, brandParams, type Brand } from "./BrandFilter";
import { Bulk, type BatchResponse } from "./Bulk";
import { Controls, type Configuration, type Task } from "./Controls";
import { StaffRights } from "./Site";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Activity,
  ArrowLeft,
  BedDouble,
  Building2,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Monitor,
  Plus,
  RefreshCw,
  Search,
  Tablet,
  X,
} from "lucide-react";

type Status = "healthy" | "attention" | "offline" | "waiting" | "revoked";
type Room = { number: string; active: boolean; status: string; tablet: string | null; requests: number };
type Device = {
  room: string | null;
  id?: string;
  kind: string;
  platform?: string;
  brand?: string;
  model?: string;
  firmware?: string;
  label?: string;
  status: string;
  checked: string | null;
  seen?: string | null;
};
type Counts = {
  rooms: number;
  tablets: number;
  devices: number;
  faults: number;
  overdue: number;
  unknown: number;
  requests: number;
};
type Hotel = Counts & {
  healthScore?: number | null;
  healthSimulated?: boolean;
  forecastKeys?: string[];
  healthReport?: HealthReport | null;
  id: string;
  name: string;
  region: string;
  siteGroup?: string;
  brand: string | null;
  captured: string | null;
  received: string | null;
  status: Status;
  managerDown: boolean;
  recoveryStatus?: RecoveryStatus | null;
  inactive: number;
};
export type Detail = Hotel & {
  staffRights?: string[];
  inventory: { recovery?: Recovery; alerts?: HotelAlert[]; rooms: Room[]; devices: Device[]; controls: Device[]; configuration?: Configuration } | null;
};
export type List = {
  restricted?: boolean;
  brands: Brand[];
  total: number;
  size: number;
  rows: Hotel[];
  summary: Counts & RecoveryCounts & Partial<HealthTotals> & {
    hotels: number;
    online: number;
    offline: number;
    attention: number;
    waiting: number;
    revoked: number;
  };
};
type Key = { id: string; key: string | null };
export type Client = (
  path: string,
  body?: object,
  signal?: AbortSignal,
) => Promise<List | Detail | Key | Task[] | BatchResponse>;

/** Undefined while loading, null when it could not be read. */
function useTree(call: Client, revision: number, skip?: boolean) {
  const [tree, set] = useState<Tree | null>();
  useEffect(() => {
    if (skip) return;
    const ac = new AbortController();
    call("/portfolio/tree", undefined, ac.signal).then(
      (r) => !ac.signal.aborted && set(r as unknown as Tree),
      () => !ac.signal.aborted && set(null),
    );
    return () => ac.abort();
  }, [call, revision, skip]);
  return tree;
}

type Props = {
  call: Client;
  admin?: boolean;
  engineer?: boolean;
  account?: ReactNode;
  audit?: ReactNode;
  users?: ReactNode;
  demo?: boolean;
};
const fmt = (n: number) => n.toLocaleString("en-US");
const date = (t?: string | null) => (t ? new Date(t).toLocaleString() : "No report");
const labels: Record<string, string> = {
  ...recoveryLabels,
  forecast:"Early warnings", lowScore:"Score below 80", unscored:"No health score",
  healthy: "Reporting",
  attention: "Needs attention",
  offline: "Offline",
  waiting: "Awaiting report",
  revoked: "Revoked",
  tablets: "Overdue iPads",
  devices: "Device faults",
  requests: "Open requests",
  all: "All hotels",
  rooms: "Hotels with rooms",
  unknown: "Unknown",
  overdue: "Overdue",
  unassigned: "Unassigned",
};
const live = (hotel: Hotel) => ["healthy", "attention"].includes(hotel.status);
const fault = (d: Device) => ["offline", "degraded", "unavailable"].includes(d.status);
const age = (t: string | null) => {
  if (!t) return "—";
  const secs = Math.max(0, Math.floor((Date.now() - Date.parse(t)) / 1000));
  return secs < 60
    ? "Just now"
    : secs < 3600
      ? Math.floor(secs / 60) + " min ago"
      : secs < 86400
        ? Math.floor(secs / 3600) + " hr ago"
        : Math.floor(secs / 86400) + " d ago";
};
export function Badge({ status: value }: { status: string }) {
  const status = value || "unknown";
  return (
    <span className={"fl-badge " + status}>
      {labels[status] || status.charAt(0).toUpperCase() + status.slice(1)}
    </span>
  );
}
function SearchBox({ value, set, placeholder }: { value: string; set: (v: string) => void; placeholder: string }) {
  return (
    <label className="fl-search">
      <Search size={17} />
      <input
        type="search"
        aria-label={placeholder}
        maxLength={100}
        placeholder={placeholder}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );
}
function Pager({ page, total, set }: { page: number; total: number; set: (v: number) => void }) {
  return (
    <footer className="fl-flex fl-pager">
      <span>
        {total
          ? fmt((page - 1) * 25 + 1) + "–" + fmt(Math.min(page * 25, total)) + " of " + fmt(total)
          : "No results"}
      </span>
      <div>
        <button className="fl-btn" disabled={page <= 1} aria-label="Previous page" onClick={() => set(page - 1)}>
          <ChevronLeft size={16} />
        </button>
        <button
          className="fl-btn"
          disabled={page * 25 >= total}
          aria-label="Next page"
          onClick={() => set(page + 1)}
        >
          <ChevronRight size={16} />
        </button>
      </div>
    </footer>
  );
}

type Drill = { section: string; filter: string; room?:string };
const KINDS: Record<string, string> = { "cast-dongle": "Chromecast", tv: "TV", "set-top-box": "Set-top box" };
export const deviceName = (d: Device) => d.label || KINDS[d.kind] || d.kind.toUpperCase();
export function Inventory({
  hotel,
  actions,
  drill,
  staff,
}: {
  hotel: Detail;
  drill: Drill;
  /** Hotel staff see the room and type. Device IDs are for central operations. */
  staff?: boolean;
  actions?: (d: Device) => ReactNode;
}) {
  const [section, select] = useState(drill.section);
  useEffect(() => {
    select(drill.section);
    setRoom(drill.room??"");
    search("");
    setFilter(drill.filter);
    go(1);
  }, [drill]);
  const [q, search] = useState("");
  const [filter, setFilter] = useState(drill.filter);
  const [room, setRoom] = useState("");
  const [page, go] = useState(1);
  if (!hotel.inventory) return <p className="fl-panel fl-empty">Waiting for the first hotel report.</p>;
  const inv = hotel.inventory;
  if (![inv.devices, inv.controls, inv.rooms].every(Array.isArray))
    return <p className="fl-panel fl-empty" role="status">The latest report has an incomplete inventory. Check the hotel connection and refresh after its next report.</p>;
  const all = [...inv.devices, ...inv.controls];
  const rooms = section === "Rooms",
    devices = section === "Devices";
  const needle = q.trim().toLowerCase();
  const grouped = new Map<string, Device[]>();
  for (const d of all)
    if (d.room) {
      if (!grouped.has(d.room)) grouped.set(d.room, []);
      grouped.get(d.room)!.push(d);
    }
  const options = devices
    ? ["faults", "offline", "degraded", "unknown", "online", "unavailable", "unassigned"]
    : rooms
      ? ["requests", "inactive", "faults", "overdue", "unassigned"]
      : ["overdue", "online", "unassigned"];
  const roomRows = inv.rooms.filter(
    (r) =>
      (rooms || !!r.tablet || filter === "unassigned") &&
      r.number.toLowerCase().includes(needle) &&
      (!filter ||
        r.status === filter ||
        (filter === "requests" && r.requests) ||
        (filter === "inactive" && !r.active) ||
        (filter === "faults" && grouped.get(r.number)?.some(fault))),
  );
  const endpoints = all.filter(
    (d) =>
      (!room || d.room === room) &&
      [d.room, d.id, d.platform, d.kind, d.label, d.brand, d.model, d.firmware].join(" ").toLowerCase().includes(needle) &&
      (!filter ||
        filter === d.status ||
        (filter === "faults" && fault(d)) ||
        (filter === "unassigned" && !d.room)),
  );
  const total = devices ? endpoints.length : roomRows.length;
  const current = Math.min(page, Math.max(1, Math.ceil(total / 25))),
    start = (current - 1) * 25;
  const change = (s: string, r = "") => {
    select(s);
    setRoom(r);
    search("");
    setFilter("");
    go(1);
  };
  return (
    <>
      {!live(hotel) && (
        <p className="fl-warning">
          Historical inventory from {date(hotel.captured)}. Current room and device status is unknown.
        </p>
      )}
      {hotel.managerDown && (
        <p className="fl-warning">Device manager unreachable. Previously reported devices are marked unknown.</p>
      )}
      <div className="fl-panel">
        <nav className="fl-tabs">
          {["Rooms", "iPads", "Devices"].map((s, i) => (
            <button
              key={s}
              className="fl-tab"
              aria-label={s}
              aria-pressed={s === section}
              onClick={() => change(s)}
            >
              {s} <span>{fmt([hotel.rooms, hotel.tablets, hotel.devices][i])}</span>
            </button>
          ))}
        </nav>
        <div className="fl-tools">
          {room && (
            <button className="fl-btn" onClick={() => change(section)}>
              Room {room} <X size={15} />
            </button>
          )}
          <SearchBox
            value={q}
            placeholder={devices ? "Find room, type or device ID" : "Find room number"}
            set={(v) => {
              search(v);
              go(1);
            }}
          />
          <select
            aria-label="Inventory status"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              go(1);
            }}
          >
            <option value="">All statuses</option>
            {options.map((k) => (
              <option key={k} value={k}>
                {k === "faults" ? "Device faults" : labels[k] || k}
              </option>
            ))}
          </select>
        </div>
        <div className="fl-scroll">
          <table>
            <thead>
              <tr>
                {(devices
                  ? [
                      "Device / control",
                      "Room",
                      "Source",
                      "Status",
                      "Last check",
                      "Last seen",
                      ...(actions ? ["Remote actions"] : []),
                    ]
                  : ["Room", "In service", "iPad", "Last check-in", "Requests", "Devices"]
                ).map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {devices
                ? endpoints.slice(start, start + 25).map((d) => (
                    <tr key={d.id || JSON.stringify([d.room, d.kind, d.label])}>
                      <td>
                        <b>{deviceName(d)}</b>
                        {!staff && <small>{d.id || d.kind}</small>}
                      </td>
                      <td>{d.room || "Unassigned"}</td>
                      <td>
                        {[d.brand, d.model].filter(Boolean).join(" ") || d.platform || "Room controller"}
                        {d.firmware && <small>Firmware {d.firmware}</small>}
                      </td>
                      <td>
                        <Badge status={live(hotel) ? d.status : "unknown"} />
                      </td>
                      <td>{date(d.checked)}</td>
                      <td>{d.id ? date(d.seen) : "—"}</td>
                      {actions && <td>{actions(d)}</td>}
                    </tr>
                  ))
                : roomRows.slice(start, start + 25).map((r) => {
                    const items = grouped.get(r.number) ?? [],
                      bad = items.filter(fault).length;
                    return (
                      <tr key={r.number}>
                        <td>
                          <b>Room {r.number}</b>
                        </td>
                        <td>{r.active ? "Yes" : "No"}</td>
                        <td>
                          <Badge status={live(hotel) || !r.tablet ? r.status : "unknown"} />
                        </td>
                        <td>{date(r.tablet)}</td>
                        <td>{r.requests}</td>
                        <td>
                          {items.length ? (
                            <button
                              className="fl-link"
                              aria-label={"View devices for room " + r.number}
                              onClick={() => change("Devices", r.number)}
                            >
                              {items.length} {items.length === 1 ? "device" : "devices"}
                              {bad && live(hotel) ? ", " + bad + (bad === 1 ? " fault" : " faults") : ""}{" "}
                              <ChevronRight size={15} />
                            </button>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    );
                  })}
            </tbody>
          </table>
        </div>
        <Pager page={current} total={total} set={go} />
      </div>
      <p className="fl-note">
        {devices
          ? "Devices include managed hardware and separate room control endpoints. Controls rely on recent tablet observations. A TV can have both entries."
          : "iPads are identified by their assigned room. Use Unassigned to find rooms without one. Overdue means the iPad was silent for over 100 seconds at the time of the report."}
      </p>
    </>
  );
}

const VIEWS: View[] = [
  { id: "score", label: "Health", lines: [["Average health score", "score"]] },
  { id: "online", label: "Devices online", unit: "%", lines: [["TVs", ["tvsUp", "tvs"]], ["Chromecasts", ["castsUp", "casts"]]] },
  { id: "casting", label: "Casting", lines: [["TVs casting", "casting"], ["Phones paired", "phones"]] },
  { id: "guests", label: "Guest devices", lines: [["Signed in", "guests"]] },
  { id: "use", label: "Internet use", unit: "Mbps", lines: [["Download", "down"], ["Upload", "up"]] },
  { id: "delay", label: "Response time", unit: "ms", lines: [["Average", "delay"]] },
  { id: "threats", label: "Threats", lines: [["Found", "threats"], ["Blocked", "blocked"]] },
];
const VIEWER = ["Hotels", "Monthly report", "Devices", "Guest experience", "Casting", "Service quality", "Availability"], ENGINEER = [...VIEWER, "Improvement lab", "Gateways", "Security", "My VPN"];

type Operation = { action: "register" | "rotate" | "revoke" | "move"; id?: string; name?: string; unitId?: string | null };
function Enrollment({
  call,
  op,
  tree,
  arrange,
  selectHotel,
  close,
  done,
}: {
  call: Client;
  op: Operation;
  tree: Tree | null | undefined;
  arrange: () => void;
  selectHotel:(id:string)=>void;
  close: () => void;
  done: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [destination, choose] = useState(op.unitId ?? "");
  const [reviewed, record] = useState(false);
  const [result, set] = useState<Key>(),
    [busy, lock] = useState(false),
    [error, fail] = useState("");
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const add = op.action === "register", places = tree ? indexTree(tree).places : [];
  const title = op.action === "move" ? "Move hotel" : add ? "Register hotel" : op.action === "rotate" ? "Rotate reporting key" : "Revoke reporting key";
  return (
    <dialog
      className="fl-dialog"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header className="fl-flex">
        <h2>{result ? "Reporting key" : title}</h2>
        <button className="fl-btn" disabled={busy} onClick={close} aria-label="Close">
          <X size={16} />
        </button>
      </header>
      {reviewed ? <p role="status">{reviewMessage}</p> : result ? (
        <>
          <p>For Aurora, open the hotel and choose <b>Connect gateway</b>. You’ll need the MAC address of port 1.</p>
          <details><summary>Manual setup · show reporting key once</summary>
          <p>Save this key securely. Gateway pairing replaces it.</p>
          <pre>
            {"FLEET_URL=" + location.origin + "\nFLEET_HOTEL_ID=" + result.id + "\nFLEET_REPORT_KEY=" + result.key}
          </pre></details>
          <button className="fl-btn fl-primary" onClick={()=>{close();selectHotel(result.id)}}>
            Open hotel
          </button>
        </>
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (op.action === "move") return;
            lock(true);
            fail("");
            const data = Object.fromEntries(new FormData(e.currentTarget));
            try {
              const r = (await call(
                add ? "" : "/" + op.id + "/" + op.action,
                data,
                AbortSignal.timeout(15000),
              )) as Key;
              done();
              if (r.key) set(r);
              else close();
            } catch (ex) {
              fail((ex as Error).message);
            } finally {
              lock(false);
            }
          }}
        >
          {add ? (
            <>
              <label>
                Hotel name
                <input name="name" maxLength={100} required />
              </label>
              <label>
                Hotel ID
                <input
                  name="id"
                  placeholder="sydney-01"
                  pattern={"[a-z0-9][a-z0-9\\-]{1,62}"}
                  maxLength={63}
                  required
                />
              </label>
            </>
          ) : op.action === "move" ? <p>Moving <b>{op.name ?? op.id}</b> changes who can see it.</p> : (
            <p>The reporting key for <b>{op.id}</b> will stop working immediately. Monitoring will pause until a new key is installed. Active support grants will end and pending SSH and reset approvals will expire.</p>
          )}
          {(add || op.action === "move") && <label>Where it belongs
            <select disabled={busy} name="unitId" required value={destination} onChange={(e) => choose(e.target.value)}>
              <option value="" disabled>{tree ? (places.length ? "Choose a place" : "Nothing to choose yet") : "Loading…"}</option>
              {places.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <button type="button" className="fl-link" onClick={arrange}>Add a region, client or brand</button>
          </label>}
          {error && <p role="alert">{error}</p>}
          {op.action === "move" ? <TransferReview key={destination} path="/portfolio/move" call={call}
            body={{ hotels: [op.id], unitId: destination }} busy={busy} lock={lock}
            disabled={!destination || destination === op.unitId} label="Move hotel"
            done={(pending) => { if (pending) record(true); else { done(); close(); } }} />
            : <button className="fl-btn fl-primary" disabled={busy}>{busy ? "Saving…" : title}</button>}
        </form>
      )}
    </dialog>
  );
}

export function Dashboard({ call, admin, engineer, account, users, audit, demo }: Props) {
  const [drill, drillDown] = useState<Drill>({ section: "Rooms", filter: "" });
  const [area, setArea] = useState("Hotels");
  const may = useCallback((page: string) => page==="Admin centre" ? !!admin && !demo : page==="Active sessions" ? !demo : !!admin || (demo ? ["Hotels", "Bulk publish"] : engineer ? ENGINEER : VIEWER).includes(page), [admin, demo, engineer]);
  useEffect(() => {
    const route = () => {
      const page = Object.keys(HASH).find((p) => HASH[p] === location.hash);
      setArea(page && may(page === "Guest history" ? "Guest experience" : page) ? page : "Hotels");
    };
    route();
    window.addEventListener("hashchange",route);
    return () => window.removeEventListener("hashchange",route);
  },[may]);
  const [q, search] = useState(""),
    [filter, choose] = useState("all"),
    [brand, setBrand] = useState(""),
    [page, go] = useState(1);
  const [branch, setBranch] = useState<Branch>({});
  const [id, select] = useState("");
  const [op, manage] = useState<Operation>();
  const [revision, refresh] = useState(0);
  const [data, setData] = useState<{ path: string; value: List | Detail; at: Date }>();
  const [error, fail] = useState(""),
    [loading, load] = useState(false);
  const path = id ? "/" + id : "?" + new URLSearchParams({ q, ...(filter.startsWith("service:") ? {service:filter.slice(8)} : {filter}), page: String(page), ...branch, ...brandParams(brand) });
  const update = () => refresh((r) => r + 1);
  const tree = useTree(call, revision, demo);
  useEffect(() => {
    if (area !== "Hotels") return;
    let disposed = false,
      timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    async function read() {
      load(true);
      const timeout = setTimeout(() => controller.abort(), 15000);
      try {
        const value = (await call(path, undefined, controller.signal)) as List | Detail;
        if (!disposed) {
          setData({ path, value, at: new Date() });
          fail("");
        }
      } catch {
        if (!disposed) {
          setData(undefined);
          fail(id ? "Hotel unavailable. Check your access or return to the hotel list." :
            "Could not refresh. Check the fleet service and your connection.");
        }
      } finally {
        clearTimeout(timeout);
        if (!disposed) {
          load(false);
          timer = setTimeout(update, 30000);
        }
      }
    }
    timer = setTimeout(read, 180);
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [id, path, call, revision, area]);
  const loaded = new URLSearchParams(data?.path);
  const sameBranch = loaded.get("unit")===(branch.unit??null) && loaded.get("brand")===(brandParams(brand).brand??null);
  const list = !id && sameBranch && data?.path.startsWith("?") ? (data.value as List) : undefined;
  const hotel = id && data?.path === path ? (data.value as Detail) : undefined;
  const summary = list?.summary;
  // The part of the fleet chosen in the directory, for charts and the monthly report.
  const assistantScope = area!=="Hotels" ? {} : id ? {site:id} : {
    ...branch, ...(brand ? {brand:brand.slice(1)||null} : {}),
  };
  const scope = id ? "&site=" + encodeURIComponent(id) : [["unit", branch.unit], ["brand", brandParams(brand).brand]].map(([k, v]) => v ? `&${k}=${encodeURIComponent(v)}` : "").join("");
  const days = usePoll<Record<string, (number | null)[]>>(!demo && list?.rows.length ? "/api/fleet/trends/hotels?ids=" + list.rows.map((h) => h.id).join(",") : null, 300_000);
  const show = (roomId: string) => {
    drillDown({ section: "Rooms", filter: "" });
    select(roomId);
    window.scrollTo(0, 0);
  };
  const setFilter = (value: string) => {
    choose(value);
    go(1);
  };
  const home = () => {
    if (location.hash) window.history.replaceState(window.history.state,"",location.pathname);
    setArea("Hotels");
    show("");
    search("");
    setBrand("");
    setBranch({});
    setFilter("all");
  };
  const drillInto = (section: string, filter: string) => {
    if (!hotel) {
      search("");
      setFilter(filter);
      document.querySelector(".fl-alerts")?.scrollIntoView({ block: "start" });
    } else {
      drillDown({ section, filter: filter === "requests" ? filter : "" });
      requestAnimationFrame(() => document.querySelector(".fl-tabs")?.scrollIntoView({ block: "center" }));
    }
  };
  const current = summary || hotel;
  function pick(next:Branch){
    const {site,...parent}=next;
    setBranch(parent);setBrand("");search("");setFilter("all");show(site??"");
  }
  return (
    <FleetShell page={area} allowed={may} home={home} find={demo ? undefined : <Find tree={tree} allowed={may} home={home} show={(id) => { home(); show(id); }} />} account={demo ? <span>Interactive demo</span> : <>
      <OperationsAssistant key={JSON.stringify(assistantScope)} fleet scope={assistantScope} hotel={hotel?.name}/>{account}</>}>
        {admin && !demo && <FleetTerminal tree={tree} current={hotel?.id} />}
        {admin && <Automation active={area === "Automation"} open={() => {location.hash="automation";}}
          showHotel={id=>{home();show(id);}} />}
        {area === "Admin centre" && admin && !demo ? <AdminCentre tree={tree} showHotel={id=>{home();show(id);}}/> : area === "Improvement lab" && engineer && !demo ? <Improvements admin={!!admin}/> : area === "Organisation" && admin ? <Organisation call={call} tree={tree} changed={update} showHotel={id=>{home();show(id);}} /> : area === "Devices" && !demo ? <Devices admin={!!admin} tree={tree} showHotel={id=>{home();show(id);}} showRoom={(id,room)=>{home();show(id);drillDown({section:"Devices",filter:"",room});}} /> : area === "Standards" && admin ? <Standards tree={tree} showHotel={id=>{home();show(id);}} /> : area === "System updates" && admin ? <Updates tree={tree} showHotel={id=>{home();show(id);}} /> : area === "Alert rules" && admin ? <AlertRules tree={tree} /> : area === "Guest history" && !demo ? <GuestHistory admin={!!admin} /> : area === "Guest experience" && !demo ? <GuestJourneys troubleshoot={!!admin || !!engineer} open={(site,room)=>{
          home(); show(site);
          if(room) drillDown({section:"Devices",filter:"",room});
        }}/> : area==="Active sessions" && !demo ? <ActiveSessions/> : area === "Sign-in & SSO" && admin && !demo ? <SignInSecurity/> : area === "Security" && engineer ? <Security call={call} showHotel={id=>{home();show(id);}}/> : area === "Gateways" && engineer ? <Gateways call={call} showHotel={id=>{home();show(id);}}/> : area === "My VPN" && engineer ? <MyVpn call={call}/> : area === "Site access" && admin ? <SiteAccess call={call}/> : area === "Monthly report" && !demo ? <><header className="cx-head"><h1>Monthly report</h1><p>How the hotels did in one month, next to the month before. Choose a region, brand or hotel under Hotels to report on that part only.</p></header>
          <MonthlyReport key={scope} path="/api/fleet/month" keep={3} name={!scope ? "All hotels" : tree?.units.find((u) => u.id === branch.unit)?.name ?? brand} query={scope + "&zone=" + encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)} showHotel={show} />
          {scope && <p className="mr-tools"><button type="button" className="fl-btn" onClick={() => pick({})}>Report on all hotels</button></p>}</> : area === "Casting" && !demo ? <FleetCasting showHotel={id=>{home();show(id);}}/> : area === "Availability" && !demo ? <FleetUptime showHotel={id=>{home();show(id);}}/> : area === "Service quality" && !demo ? <FleetQuality showHotel={id=>{home();show(id);}}/> : area === "Automation" ? null : area === "Bulk publish" || (area === "Guest Wi-Fi" && admin) ? (
          <>{admin && !demo && area==="Bulk publish" && <RoutingBatches call={call}/>}
          <Bulk key={area} call={call} wireless={area === "Guest Wi-Fi"} /></>
        ) : area !== "Hotels" ? (
          <>
            <header className="cx-head"><h1>{area}</h1>
              <p>{area === "Users" ? "Administrators manage every hotel. Limit IT managers and viewers to any part of the organisation." : "Every change made on the hub, newest first."}</p></header>
            {area === "Users" ? users : audit}
          </>
        ) : (
          <Directory demo={demo} call={call} tree={tree} branch={branch} details={id} name={hotel?.name} select={pick} refresh={update} revision={revision}
            sub={hotel ? <div className="fl-sub"><Badge status={hotel.status} /><span>ID {id}</span><span>{demo ? placeOf(hotel) + ". " : ""}Last report {date(hotel.captured)}</span></div>
              : list?.restricted ? <p>You see the hotels assigned to you, and can’t change them.</p> : null}
            actions={<>
              <span className="fl-note" role="status">{loading ? "Refreshing…" : error ? "Refresh failed" : data ? "Updated " + data.at.toLocaleTimeString() : ""}</span>
              <button className="fl-btn" aria-label="Refresh" onClick={update}><RefreshCw size={16} /></button>
              {demo && id && <button className="fl-btn" onClick={() => show("")}><ArrowLeft size={16} /> All hotels</button>}
              {!demo && <a className="fl-btn" href="#report">Monthly report</a>}
              {admin && !id && <button className="fl-btn fl-primary" onClick={() => manage({ action: "register", unitId: branch.unit })}><Plus size={17} /> Register hotel</button>}
              {admin && hotel && <>
                <button className="fl-btn" onClick={() => manage({ action: "move", id, name: hotel.name, unitId: tree?.rows.find((r) => r.id === id)?.unitId })}>Move hotel</button>
                <button className="fl-btn" onClick={() => manage({ action: "rotate", id })}>Rotate key</button>
                {hotel.status !== "revoked" && <button className="fl-btn" onClick={() => manage({ action: "revoke", id })}>Revoke key</button>}
              </>}
            </>}>
          <>
            {error && (
              <p className="fl-warning" role="alert">
                {error}{" "}
                <button className="fl-link" onClick={update}>
                  Retry
                </button>
              </p>
            )}
            {!error && engineer && !demo && hotel && hotel.status!=="revoked" && <GatewayAccess key={"access " + hotel.id} id={hotel.id} admin={!!admin} waiting={hotel.status==="waiting"} call={call}/>}
            {!error && hotel && <HotelCauses value={hotel.healthReport?.causes} live={live(hotel)} />}
            {!error && hotel && <HotelHealth score={hotel.healthScore} report={hotel.healthReport}/>}
            {!error && current && (
              <div className="fl-metrics">
                {summary ? (
                  <button
                    type="button"
                    title="Show all hotels"
                    disabled={!!hotel && !hotel.inventory}
                    onClick={() => drillInto("", "all")}
                  >
                    <Building2 />
                    <span>Hotels</span>
                    <strong>{fmt(summary.hotels)}</strong>
                    <small>{fmt(summary.online)} reporting</small>
                  </button>
                ) : (
                  <button
                    type="button"
                    title="Show rooms with requests"
                    disabled={!!hotel && !hotel.inventory}
                    onClick={() => drillInto("Rooms", "requests")}
                  >
                    <Activity />
                    <span>Service requests</span>
                    <strong>{fmt(current.requests)}</strong>
                    <small>Open at last report</small>
                  </button>
                )}
                <button
                  type="button"
                  title="Browse rooms"
                  disabled={!!hotel && !hotel.inventory}
                  onClick={() => drillInto("Rooms", "rooms")}
                >
                  <BedDouble />
                  <span>Rooms</span>
                  <strong>{fmt(current.rooms)}</strong>
                  <small>{hotel ? fmt(hotel.inactive) + " inactive" : brand || branch.unit ? "Across selected hotels" : "Across all hotels"}</small>
                </button>
                <button
                  type="button"
                  title={hotel ? "Browse enrolled iPads" : "Show hotels with overdue iPads"}
                  disabled={!!hotel && !hotel.inventory}
                  onClick={() => drillInto("iPads", "tablets")}
                >
                  <Tablet />
                  <span>Enrolled iPads</span>
                  <strong>{fmt(current.tablets)}</strong>
                  <small>{fmt(current.overdue)} overdue</small>
                </button>
                <button
                  type="button"
                  title={hotel ? "Browse device endpoints" : "Show hotels with device faults"}
                  disabled={!!hotel && !hotel.inventory}
                  onClick={() => drillInto("Devices", "devices")}
                >
                  <Monitor />
                  <span>Device endpoints</span>
                  <strong>{fmt(current.devices)}</strong>
                  <small>
                    {fmt(current.faults)} {current.faults === 1 ? "fault" : "faults"}, {fmt(current.unknown)} unknown
                  </small>
                </button>
              </div>
            )}
            {!error && hotel?.inventory && [hotel.inventory.rooms, hotel.inventory.devices, hotel.inventory.controls].every(Array.isArray) && hotel.inventory.rooms.some((r) => r.active) && <section className="fl-panel">
              <div className="fl-tools"><h2>Rooms now</h2><p className="fl-note">The worst thing in each room. Choose a room for its devices.</p></div>
              <RoomWall names={{ ok: "Works", warn: "Needs a look", bad: "Not answering", none: "Not known" }} rooms={roomsNow(hotel.inventory, live(hotel))} place={(hotel.inventory as { place?: Place } | null)?.place ?? null} empty=""
                open={(room) => { drillDown({ section: "Devices", filter: "", room }); requestAnimationFrame(() => document.querySelector(".fl-tabs")?.scrollIntoView({ block: "center" })); }} /></section>}
            {!error && summary && !demo && <Now key={scope} scope={scope} show={show} />}
            {!error && current && !demo && <TrendPanel key={"trend " + id} title={hotel ? "This hotel over time" : "The fleet over time"} path={FLEET} views={hotel ? VIEWS : VIEWS.slice(0, 5)} ranges={["24h", "7d", "30d", "60d"]}
              query={scope} />}
            {!error && summary && list && (
              <>
                <div className="fl-alerts">
                  <CircleAlert size={18} />
                  {(["offline", "attention", "waiting", "revoked"] as const).map((k) => (
                    <button
                      key={k}
                      aria-pressed={filter === k}
                      onClick={() => setFilter(filter === k ? "all" : k)}
                    >
                      <b>{fmt(summary[k])}</b> {labels[k]}
                    </button>
                  ))}
                </div>
                <section className="fl-panel">
                  <div className="fl-tools">
                    <h2>Hotels</h2>
                    <SearchBox
                      placeholder="Search name, ID or region"
                      value={q}
                      set={(s) => {
                        search(s);
                        go(1);
                      }}
                    />
                    <BrandFilter brands={list.brands} value={brand} change={v => { setBrand(v); go(1); }} />
                    <select aria-label="Hotel status" value={filter} onChange={(e) => setFilter(e.target.value)}>
                      {[
                        "all",
                        "rooms",
                        "healthy",
                        "attention",
                        "offline",
                        "waiting",
                        "revoked",
                        "tablets",
                        "devices",
                        "requests",
                        ...(summary.verified === undefined ? [] : Object.keys(recoveryLabels)),
                        ...(summary.scored===undefined ? [] : ["forecast","lowScore","unscored"]),
                        ...(filter.startsWith("service:") ? [filter] : []),
                      ].map((k) => (
                        <option value={k} key={k}>
                          {k.startsWith("service:") ? serviceFilterName(k) : k === "healthy" ? "Reporting normally" : labels[k]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="fl-scroll">
                    <table>
                      <thead>
                        <tr>
                          {["Hotel", "Status", ...(summary.scored===undefined?[]:["Health"]), "Rooms", "iPads", "Devices", ...(summary.verified === undefined ? [] : ["Backup & restore"]), "Last report", ""].map(
                            (t) => (
                              <th key={t}>{t}</th>
                            ),
                          )}
                        </tr>
                      </thead>
                      <tbody>
                        {data?.path === path && list.rows.map((h) => (
                          <tr key={h.id} className="fl-row" onClick={() => show(h.id)}>
                            <td>
                              <button className="fl-name" title={h.id}>{h.name}</button>
                              <small title={h.id}>{placeOf(h)}</small>
                            </td>
                            <td>
                              <Badge status={h.status} />
                              {h.managerDown && live(h) && <small>Manager unreachable</small>}
                            </td>
                            {summary.scored!==undefined && <td className="fl-day">{live(h) ? <Score value={h.healthScore}/> : "—"}{!demo && <Spark values={days?.[h.id]} max={100} />}{h.healthSimulated && live(h) && <small>Simulated</small>}
                              {!!h.forecastKeys?.length && <small className="fl-fault">Early warning</small>}
                            </td>}
                            <td>{h.captured ? fmt(h.rooms) : "—"}</td>
                            <td>
                              {h.captured ? fmt(h.tablets) : "—"}
                              {live(h) && h.overdue > 0 && <small className="fl-fault">{h.overdue} overdue</small>}
                            </td>
                            <td>
                              {h.captured ? fmt(h.devices) : "—"}
                              {live(h) && h.faults > 0 && (
                                <small className="fl-fault">
                                  {h.faults} {h.faults === 1 ? "fault" : "faults"}
                                </small>
                              )}
                            </td>
                            {summary.verified !== undefined && <td>
                              {live(h) ? <RecoveryBadge status={h.recoveryStatus} /> : "—"}
                            </td>}
                            <td title={date(h.captured)}>{age(h.captured)}</td>
                            <td>
                              <ChevronRight size={17} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {data?.path === path && !list.rows.length && (
                    <p className="fl-empty">
                      {summary.hotels || brand ? "No matching hotels." : "No hotels registered."}
                      {(summary.hotels > 0 || brand) && (
                        <button className="fl-link" onClick={home}>
                          Reset search
                        </button>
                      )}
                    </p>
                  )}
                  <Pager
                    page={page}
                    total={list.total}
                    set={(n) => {
                      go(n);
                      window.scrollTo(0, 0);
                    }}
                  />
                </section>
                <p className="fl-note">
                  Totals include last known inventory. Faults and overdue counts cover reporting hotels only. A
                  hotel is offline after three minutes without a report.
                </p>
                {summary.scored !== undefined && <FleetHealth summary={summary as HealthTotals} filter={filter} choose={key => drillInto("", key)} />}
                <RecoveryFilters counts={summary} current={filter} select={(key) => drillInto("", key)} />
                {admin && !demo && <LateCopies show={show} />}
              </>
            )}
            {!error && admin && hotel?.staffRights &&
              <StaffRights id={id} value={hotel.staffRights} call={call} saved={update} />}
            {!error && hotel?.inventory?.alerts && <AlertsDetail alerts={hotel.inventory.alerts} live={live(hotel)} />}
            {!error && hotel && "recoveryStatus" in hotel &&
              <RecoveryDetail status={hotel.recoveryStatus} report={hotel.inventory?.recovery} live={live(hotel)} />}
            {!error && admin && !demo && hotel && <HotelCopies key={"copies " + hotel.id} id={hotel.id} />}
            {!error &&
              hotel &&
              (admin || demo ? (
                <Controls
                  key={id}
                  id={id}
                  name={hotel.name}
                  managerDown={hotel.managerDown}
                  enabled={live(hotel)}
                  config={hotel.inventory?.configuration}
                  call={call}
                  refresh={update}
                >
                  {(actions) => <Inventory drill={drill} hotel={hotel} actions={actions} />}
                </Controls>
              ) : (
                <Inventory key={id} drill={drill} hotel={hotel} />
              ))}
          </>
          </Directory>
        )}
      {op && <Enrollment call={call} selectHotel={show} op={op} tree={tree} done={update} arrange={() => { manage(undefined); location.hash = HASH.Organisation; }} close={() => manage(undefined)} />}
    </FleetShell>
  );
}
