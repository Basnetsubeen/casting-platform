import { Security } from "./Security";
import { Gateways } from "./Gateways";
import { Directory, type Branch } from "./Directory";
import { GuestHistory } from "./GuestHistory";
import { FleetCasting } from "./Casting";
import { GuestJourneys } from "./GuestJourneys";
import { FleetQuality } from "../components/Quality";
import { SiteAccess, MyVpn } from "./SiteAccess";
import { Automation } from "./Automation";
import { FleetHealth, HotelHealth, Score, serviceFilterName, type HealthTotals, type HealthReport } from "./Health";
import { RecoveryBadge, RecoveryDetail, RecoveryFilters, recoveryLabels, type Recovery, type RecoveryCounts, type RecoveryStatus } from "./Recovery";
import { AlertsDetail, type HotelAlert } from "./Alerts";
import { BrandFilter, brandParams, brandTitle, type Brand } from "./BrandFilter";
import { Bulk, type BatchResponse } from "./Bulk";
import { Controls, type Configuration, type Task } from "./Controls";
import { StaffRights } from "./Site";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Activity,
  ArrowLeft,
  BedDouble,
  Building2,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Globe2,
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
export function Badge({ status }: { status: string }) {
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
                              {bad && live(hotel) ? " · " + bad + (bad === 1 ? " fault" : " faults") : ""}{" "}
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

/** The hub's products and their pages, in the same order as the hotel console. */
const MENU: [product: string, pages: string[]][] = [
  ["Hotels", ["Hotels"]],
  ["Casting", ["Casting"]],
  ["Guest gateway", ["Guest Wi-Fi", "Guest experience"]],
  ["Security", ["Security", "Gateways"]],
  ["Operations", ["Service quality", "Automation", "Bulk publish"]],
  ["Management", ["Site access", "My VPN", "Users", "Audit log"]],
];
const HASH: Record<string, string> = { "Guest experience": "#journeys", Security: "#security", Gateways: "#gateways", "My VPN": "#vpn", "Site access": "#access",
  "Service quality": "#quality", Casting: "#casting", "Guest Wi-Fi": "#wifi", Automation: "#automation" };
const VIEWER = ["Hotels", "Guest experience", "Casting", "Service quality"], ENGINEER = [...VIEWER, "Gateways", "Security", "My VPN"];

type Operation = { action: "register" | "rotate" | "revoke" | "brand"; id?: string; region?: string; siteGroup?: string; brand?: string | null };
function Enrollment({
  call,
  op,
  close,
  done,
}: {
  call: Client;
  op: Operation;
  close: () => void;
  done: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [result, set] = useState<Key>(),
    [busy, lock] = useState(false),
    [error, fail] = useState("");
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const add = op.action === "register";
  const title = op.action === "brand" ? "Save placement" : add ? "Register hotel" : op.action === "rotate" ? "Rotate reporting key" : "Revoke reporting key";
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
      {result ? (
        <>
          <p>Save this key in the appliance’s secret store. It is shown only once.</p>
          <pre>
            {"FLEET_URL=" + location.origin + "\nFLEET_HOTEL_ID=" + result.id + "\nFLEET_REPORT_KEY=" + result.key}
          </pre>
          <button className="fl-btn fl-primary" onClick={close}>
            Done
          </button>
        </>
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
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
          ) : op.action === "brand" ? <p>Moving <b>{op.id}</b> changes who can see it. Check the branch before saving.</p> : (
            <p>The reporting key for <b>{op.id}</b> will stop working immediately. Monitoring will pause until a new key is installed.</p>
          )}
          {(add || op.action === "brand") && <>
            <label>Region
              <input name="region" list="dt-regions" maxLength={64} required defaultValue={op.region??""} placeholder="Select or enter region" />
              <datalist id="dt-regions">{["APAC","EMEA","Europe","America"].map(v=><option key={v} value={v}/>)}</datalist>
            </label>
            <label>Group or organisation
              <input name="siteGroup" list="dt-groups" maxLength={80} required defaultValue={op.siteGroup??""} placeholder="Select or enter group"/>
              <datalist id="dt-groups">{["Accor","Marriott","IHG","Independent","Local","Generic","Hospitals","Schools"].map(v=><option key={v} value={v}/>)}</datalist>
            </label>
            <label>Brand
              <datalist id="dt-brands">{["Sofitel","Mantra"].map(v=><option key={v} value={v}/>)}</datalist>
              <input list="dt-brands" name="brand" maxLength={80} placeholder="Unassigned" defaultValue={op.brand ?? ""} />
            </label>
          </>}
          {error && <p role="alert">{error}</p>}
          <button className="fl-btn fl-primary" disabled={busy}>
            {busy ? "Saving…" : title}
          </button>
        </form>
      )}
    </dialog>
  );
}

export function Dashboard({ call, admin, engineer, account, users, audit, demo }: Props) {
  const [drill, drillDown] = useState<Drill>({ section: "Rooms", filter: "" });
  const [area, setArea] = useState("Hotels");
  useEffect(() => {
    const route = () => {
      if (!demo && location.hash === "#journeys") setArea("Guest experience");
      else if (!demo && location.hash === "#history") setArea("Guest history");
      else if (!demo && location.hash === "#quality") setArea("Service quality");
      else if (!demo && location.hash === "#casting") setArea("Casting");
      else if (engineer && location.hash === "#security") setArea("Security");
      else if (engineer && location.hash === "#gateways") setArea("Gateways");
      else if (engineer && location.hash === "#vpn") setArea("My VPN");
      else if (admin) setArea(location.hash === "#access" ? "Site access" : location.hash === "#wifi" ? "Guest Wi-Fi" : location.hash === "#automation" ? "Automation" : "Hotels");
      else setArea("Hotels");
    };
    route();
    window.addEventListener("hashchange",route);
    return () => window.removeEventListener("hashchange",route);
  },[admin,demo,engineer]);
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
  const sameBranch = loaded.get("region")===(branch.region??null) && loaded.get("group")===(branch.group??null)
    && loaded.get("brand")===(branch.brand??brandParams(brand).brand??null);
  const list = !id && sameBranch && data?.path.startsWith("?") ? (data.value as List) : undefined;
  const hotel = id && data?.path === path ? (data.value as Detail) : undefined;
  const summary = list?.summary;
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
  const allowed = admin ? null : demo ? ["Hotels", "Bulk publish"] : engineer ? ENGINEER : VIEWER;
  const menu = MENU.map(([name, pages]) => [name, allowed ? pages.filter((p) => allowed.includes(p)) : pages] as const).filter(([, pages]) => pages.length);
  const onPage = area === "Guest history" ? "Guest experience" : area;
  const here = menu.find(([, pages]) => pages.includes(onPage))?.[1];
  const goTo = (page: string) => {
    window.history.replaceState(window.history.state, "", location.pathname + (HASH[page] ?? ""));
    if (page === "Hotels") home(); else setArea(page);
  };
  return (
    <div className="fleet">
      <header className="fl-top">
        <div className="fl-wrap fl-flex">
          <button className="fl-brand" onClick={home}>
            <Globe2 size={26} /> Hotel fleet
          </button>
          <nav>
            {menu.map(([name, pages]) => (
              <button key={name} aria-pressed={pages === here} onClick={() => goTo(pages[0])}>{name}</button>
            ))}
          </nav>
          {demo ? <span>Interactive demo</span> : account}
        </div>
        {!!here && here.length > 1 && <nav className="fl-pages" aria-label="Pages"><div className="fl-wrap">
          {here.map((t) => <button key={t} aria-current={t === onPage ? "page" : undefined} onClick={() => goTo(t)}>{t}</button>)}
        </div></nav>}
      </header>
      <main className="fl-wrap">
        {admin && <Automation active={area === "Automation"} open={() => {location.hash="automation";}}
          showHotel={id=>{home();show(id);}} />}
        {area === "Guest history" && !demo ? <GuestHistory admin={!!admin} /> : area === "Guest experience" && !demo ? <GuestJourneys open={(site,room)=>{
          home(); show(site);
          if(room) drillDown({section:"Devices",filter:"",room});
        }}/> : area === "Security" && engineer ? <Security call={call} showHotel={id=>{home();show(id);}}/> : area === "Gateways" && engineer ? <Gateways call={call} showHotel={id=>{home();show(id);}}/> : area === "My VPN" && engineer ? <MyVpn call={call}/> : area === "Site access" && admin ? <SiteAccess call={call}/> : area === "Casting" && !demo ? <FleetCasting showHotel={id=>{home();show(id);}}/> : area === "Service quality" && !demo ? <FleetQuality showHotel={id=>{home();show(id);}}/> : area === "Automation" ? null : area === "Bulk publish" || (area === "Guest Wi-Fi" && admin) ? (
          <Bulk key={area} call={call} wireless={area === "Guest Wi-Fi"} />
        ) : area !== "Hotels" ? (
          <div className="fl-panel fl-admin">
            <h1>{area}</h1>
            {area === "Users" ? (
              <>
                <p>
                  Administrators manage all sites. Assign IT managers and viewers to specific regions, groups, brands or sites.
                </p>
                {users}
              </>
            ) : (
              audit
            )}
          </div>
        ) : (
          <Directory demo={demo} call={call} branch={branch} details={id} select={pick} refresh={update} revision={revision}>
          <>
            {id && (
              <button className="fl-link fl-back" onClick={() => show("")}>
                <ArrowLeft size={16} /> Back to hotels
              </button>
            )}
            <div className="fl-flex fl-title">
              <div>
                <div className="fl-region">{id ? (hotel ? [hotel.region,hotel.siteGroup,hotel.brand||"Unassigned"].filter(Boolean).join(" · ") : id) : brand ? "Brand · " + brandTitle(brand) : list?.restricted ? "Assigned hotels · Read only" : "Central operations"}</div>
                <h1>{id ? hotel?.name || id : "Fleet overview"}</h1>
                {hotel && (
                  <div className="fl-sub">
                    <Badge status={hotel.status} /> {id} · Last report {date(hotel.captured)}
                  </div>
                )}
              </div>
              <div className="fl-actions">
                <span className="fl-note" role="status">
                  {loading
                    ? "Refreshing…"
                    : error
                      ? "Refresh failed"
                      : data
                        ? "Updated " + data.at.toLocaleTimeString()
                        : ""}
                </span>
                <button className="fl-btn" aria-label="Refresh" onClick={update}>
                  <RefreshCw size={16} />
                </button>
                {admin && !id && (
                  <button className="fl-btn fl-primary" onClick={() => manage({ action: "register", region:branch.region, siteGroup:branch.group, brand:branch.brand })}>
                    <Plus size={17} /> Register hotel
                  </button>
                )}
                {admin && hotel && (
                  <>
                    <button className="fl-btn" onClick={() => manage({ action: "brand", id, region:hotel.region, siteGroup:hotel.siteGroup, brand: hotel.brand })}>
                      Edit placement
                    </button>
                    <button className="fl-btn" onClick={() => manage({ action: "rotate", id })}>
                      Rotate key
                    </button>
                    {hotel.status !== "revoked" && (
                      <button className="fl-btn" onClick={() => manage({ action: "revoke", id })}>
                        Revoke key
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
            {error && (
              <p className="fl-warning" role="alert">
                {error}{" "}
                <button className="fl-link" onClick={update}>
                  Retry
                </button>
              </p>
            )}
            {!error && summary && summary.scored!==undefined &&
              <FleetHealth summary={summary as HealthTotals} filter={filter} choose={key=>{search("");setFilter(key);}}/>}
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
                  <small>{hotel ? fmt(hotel.inactive) + " inactive" : brand || branch.region ? "Across selected hotels" : "Across all hotels"}</small>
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
                    {fmt(current.faults)} {current.faults === 1 ? "fault" : "faults"} · {fmt(current.unknown)}{" "}
                    unknown
                  </small>
                </button>
              </div>
            )}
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
                <RecoveryFilters counts={summary} current={filter} select={(key) => {
                  search("");
                  setFilter(key);
                }} />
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
                    {branch.brand===undefined&&<BrandFilter brands={list.brands} value={brand} change={v => { setBrand(v); go(1); }} />}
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
                          {["Hotel", "Region", "Status", ...(summary.scored===undefined?[]:["Health"]), "Rooms", "iPads", "Devices", ...(summary.verified === undefined ? [] : ["Backup & restore"]), "Last report", ""].map(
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
                              <button className="fl-name">{h.name}</button>
                              <small>{h.id} · {h.brand ?? "Unassigned"}</small>
                            </td>
                            <td>{h.region}<small>{h.siteGroup}</small></td>
                            <td>
                              <Badge status={h.status} />
                              {h.managerDown && live(h) && <small>Manager unreachable</small>}
                            </td>
                            {summary.scored!==undefined && <td><Score value={h.healthScore}/>{h.healthSimulated && live(h) && <small>Simulated</small>}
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
              </>
            )}
            {!error && admin && hotel?.staffRights &&
              <StaffRights id={id} value={hotel.staffRights} call={call} saved={update} />}
            {!error && hotel?.inventory?.alerts && <AlertsDetail alerts={hotel.inventory.alerts} live={live(hotel)} />}
            {!error && hotel && "recoveryStatus" in hotel &&
              <RecoveryDetail status={hotel.recoveryStatus} report={hotel.inventory?.recovery} live={live(hotel)} />}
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
      </main>
      {op && <Enrollment call={call} op={op} done={()=>{if(op.action==="brand"){setBranch({});setBrand("")}update()}} close={() => manage(undefined)} />}
    </div>
  );
}
