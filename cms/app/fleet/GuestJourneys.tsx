import { useEffect, useState } from "react";
import {
  ChartNoAxesCombined,
  ArrowLeft,
  ArrowUpRight,
  ChevronRight,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import css from "./journeys.module.css";

export const labels = {
  wifi: "Wi-Fi",
  cast: "Casting",
  launch: "Receiver app",
  iptv: "IPTV",
  room: "Room controls",
};
const milestones = {
  wifi: "Gateway accepted access",
  cast: "Discovery authorised",
  launch: "App launch reported",
  iptv: "Player started",
  room: "Device state matched",
};
const nextSteps = {
  wifi: "Check the portal and access list",
  cast: "Check pairing and proxy health",
  launch: "Check receiver reporting",
  iptv: "Check the stream and player",
  room: "Check controller state",
};
const deadlines = {
  wifi: "No gateway acceptance in 2 min. Check the access list.",
  cast: "Discovery unconfirmed after 5 min. Check room mapping and the proxy.",
  launch: "No app report in 5 min. The guest may have stopped after pairing.",
  iptv: "No playback receipt in 90 s. Check player and feed health.",
  room: "No matching state in 1 min. Check controller connectivity.",
};
const outcomes = { failed: "Failed", recovered: "Auto-recovered", unconfirmed: "Unconfirmed", timedOut: "Timed out", slow: "Slow" };
type Service = keyof typeof labels;
type Result = keyof typeof outcomes;
type Counts = {
  confirmed: number;
  failed: number;
  pending: number;
  unconfirmed: number;
  timedOut?: number;
  slow: number;
  recovered: number;
  retried: number;
  restored: number;
  p95: number | null;
};
type Hotel = Counts & {
  id: string;
  name: string;
  region: string;
  brand: string | null;
  at: number | null;
  simulated?: boolean;
};
type Summary = {
  total: number;
  reporting: number;
  simulated: number;
  confirmed: number;
  failed: number;
  recovered: number;
  unconfirmed: number;
  slow: number;
  rows: Hotel[];
};
type Detail = {
  id: string;
  name: string;
  sample: null | {
    at: number;
    simulated?: boolean;
    retryEnabled: boolean;
    paths: (Counts & { id: Service })[];
    events: { at: number; path: Service; room: string | null; result: Result }[];
  };
};
type Open = (id: string, room?: string) => void;
const time = (at: number) => new Date(at).toLocaleTimeString();
const num = (n: number) => n.toLocaleString();
const rate = (r: Counts) =>
  r.failed + r.confirmed ? ((100 * r.confirmed) / (r.failed + r.confirmed)).toFixed(1) + "%" : "—";
const elapsed = (n: number | null) =>
  n === null ? "—" : n < 1000 ? n + " ms" : (n / 1000).toFixed(1) + " s";
const options = (entries: Record<string, string>) =>
  Object.entries(entries).map(([k, v]) => (
    <option key={k} value={k}>
      {v}
    </option>
  ));

export function useJourneyData<T>(key: string) {
  const { backendUrl, token } = useCmsAuth();
  const [revision, refresh] = useState(0);
  const [data, setData] = useState<{ key: string; value: T; at: number }>();
  const [error, fail] = useState(false);
  useEffect(() => {
    if (!token) return;
    let stopped = false,
      timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    async function read() {
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const r = await fetch(backendUrl + "/api/fleet/" + key, {
          cache: "no-store",
          headers: { Authorization: "Bearer " + token },
          signal: controller.signal,
        });
        if (!r.ok) throw Error();
        const value = await r.json();
        if (!stopped) {
          setData({ key, value, at: Date.now() });
          fail(false);
        }
      } catch {
        if (!stopped) {
          setData(undefined);
          fail(true);
        }
      } finally {
        clearTimeout(timeout);
        if (!stopped) timer = setTimeout(() => refresh((x) => x + 1), 30000);
      }
    }
    timer = setTimeout(read, 180);
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [token, backendUrl, key, revision]);
  return { data, error, fail, refresh };
}

export function GuestJourneys({ open, troubleshoot }: { open: Open; troubleshoot?: boolean }) {
  const [q, search] = useState(""),
    [service, choose] = useState("all"),
    [source, scope] = useState("all"),
    [filter, limit] = useState("all");
  const [id, select] = useState(""),
    [page, go] = useState(1),
    [room, findRoom] = useState("");
  const key =
    "journeys" +
    (id
      ? "/" + encodeURIComponent(id)
      : "?" + new URLSearchParams({ q, service, source, filter, page: String(page) }));
  const { data, error, fail, refresh } = useJourneyData<Summary | Detail>(key);
  const list = !id && data?.key === key ? (data.value as Summary) : undefined;
  const hotel = id && data?.key === key ? (data.value as Detail) : undefined;
  const sample = hotel?.sample;
  const selectedPaths = sample?.paths.filter((p) => service === "all" || p.id === service);
  const filtered = sample?.events.filter(
    (e) =>
      (service === "all" || e.path === service) &&
      (filter === "all" || filter === "missing" || filter === e.result || (filter === "unconfirmed" && e.result === "timedOut")) &&
      (!room.trim() || e.room?.toLowerCase().includes(room.trim().toLowerCase())),
  );
  // Coalesce simultaneous observations without combining distinct rooms or outcomes.
  const grouped = new Map<string, NonNullable<typeof filtered>[number] & { count: number }>();
  for (const event of filtered ?? []) {
    const key = JSON.stringify([Math.floor(event.at / 1000), event.path, event.room, event.result]);
    const previous = grouped.get(key);
    if (previous) previous.count++;
    else grouped.set(key, { ...event, count: 1 });
  }
  const rows = [...grouped.values()];
  const change = (fn: (v: string) => void) => (v: string) => {
    fn(v);
    go(1);
    fail(false);
  };
  const visit = (v: string) => {
    select(v);
    findRoom("");
    fail(false);
    window.scrollTo(0, 0);
  };
  const clear = () => {
    search("");
    choose("all");
    limit("all");
    scope("all");
    findRoom("");
    go(1);
  };
  return (
    <section className={css.view}>
      {id && (
        <button className="fl-link" onClick={() => visit("")}>
          <ArrowLeft size={16} /> Compare hotels
        </button>
      )}
      <div className={css.head}>
        <div>
          <h1>{id ? (hotel?.name ?? "Hotel details") : "Guest experience"}</h1>
          <p>The last 15 minutes at each hotel</p>
        </div>
        <div className={css.actions}>
          <button
            className="fl-btn"
            onClick={() => {
              location.hash = "history";
            }}
          >
            <ChartNoAxesCombined size={16} />
            History & trends
          </button>
          {data?.key === key && (
            <span>{sample ? "Sampled " + time(sample.at) : "Updated " + time(data.at)}</span>
          )}
          <button className="fl-btn" onClick={() => refresh((x) => x + 1)}>
            <RefreshCw size={16} />
            Refresh
          </button>
          {hotel && (
            <button className="fl-btn" onClick={() => open(id)}>
              Open hotel <ArrowUpRight size={16} />
            </button>
          )}
        </div>
      </div>
      {list?.simulated || sample?.simulated ? (
        <p className={css.demo}>
          {id ? "Simulated hotel" : num(list!.simulated) + " simulated hotels included"}, Local test data
        </p>
      ) : null}
      <div className={css.controls}>
        {!id ? (
          <>
            <label>
              Hotel search
              <input
                value={q}
                maxLength={100}
                placeholder="Hotel, brand, region or ID"
                onChange={(e) => change(search)(e.target.value)}
              />
            </label>
            <label>
              Source
              <select value={source} onChange={(e) => change(scope)(e.target.value)}>
                {options({ all: "All sources", live: "Live only", simulated: "Simulated only" })}
              </select>
            </label>
          </>
        ) : (
          <label>
            Room search
            <input value={room} placeholder="Room number" onChange={(e) => findRoom(e.target.value)} />
          </label>
        )}
        <label>
          Service
          <select value={service} onChange={(e) => change(choose)(e.target.value)}>
            {options({ all: "All services", ...labels })}
          </select>
        </label>
        <label>
          Outcome
          <select
            value={id && filter === "missing" ? "all" : filter}
            onChange={(e) => change(limit)(e.target.value)}
          >
            {options({
              all: "All outcomes",
              ...outcomes,
              ...(!id ? { missing: "No recent report" } : {}),
            })}
          </select>
        </label>
        <button className="fl-btn" onClick={clear}>
          <RotateCcw size={15} />
          Reset
        </button>
      </div>
      {error ? (
        <p role="alert">Unable to refresh. Check your access and connection, then try again.</p>
      ) : !list && !hotel ? (
        <p role="status">Loading guest journeys…</p>
      ) : null}
      {list && (
        <>
          <div className={css.totals}>
            {[
              ["Hotels reporting", num(list.reporting) + " / " + num(list.total)],
              ["Confirmed", num(list.confirmed)],
              ["Failed", num(list.failed)],
              ["Unconfirmed", num(list.unconfirmed)],
              ["Auto-recovered", num(list.recovered)],
            ].map(([k, v]) => (
              <div key={k}>
                <span>{k}</span>
                <b>{v}</b>
              </div>
            ))}
          </div>
          <p>
            Confirmation rate excludes pending and unconfirmed journeys. Auto-recovered journeys are included
            in confirmed totals. Select a hotel to inspect affected rooms.
          </p>
          <div className={css.table}>
            <div className={css.columns}>
              <b>Hotel</b>
              <b>Confirmation rate</b>
              <b>Failed</b>
              <b>Slow</b>
              <b>Unconfirmed</b>
              <b>Auto-recovered</b>
              <b>{service === "all" ? "Sample time" : "P95 time"}</b>
            </div>
            {list.rows.map((r) => (
              <button
                key={r.id}
                className={css.row}
                onClick={() => visit(r.id)}
                aria-label={"Inspect " + r.name}
              >
                <span>
                  <b>{r.name}</b>
                  <small>
                    {[r.brand, r.region, r.simulated ? "Simulated" : ""].filter(Boolean).join(", ")}
                  </small>
                </span>
                {r.at ? (
                  <>
                    <span>
                      <b>{rate(r)}</b>
                      <small>
                        {num(r.confirmed)} confirmed, {num(r.pending)} pending
                      </small>
                    </span>
                    <span data-label="Failed" data-state={r.failed ? "failed" : ""}>
                      {num(r.failed)}
                    </span>
                    <span data-label="Slow">{num(r.slow)}</span>
                    <span data-label="Unconfirmed">{num(r.unconfirmed)}{r.timedOut ? <small> · {num(r.timedOut)} timed out</small> : null}</span>
                    <span data-label="Auto-recovered" data-state={r.recovered ? "recovered" : ""}>
                      {num(r.recovered)}
                    </span>
                    <span data-label={service === "all" ? "Sample time" : "P95 time"}>
                      {service === "all" ? time(r.at) : elapsed(r.p95)}
                    </span>
                  </>
                ) : (
                  <span className={css.missing}>No recent report</span>
                )}
                <ChevronRight size={18} />
              </button>
            ))}
            {!list.total && <p className={css.empty}>No hotels match these filters.</p>}
          </div>
          {(list.total > 25 || page > 1) && (
            <div className={css.actions}>
              <button className="fl-btn" disabled={page <= 1} onClick={() => go(page - 1)}>
                Previous
              </button>
              Page {page} of {Math.max(1, Math.ceil(list.total / 25))}
              <button className="fl-btn" disabled={page * 25 >= list.total} onClick={() => go(page + 1)}>
                Next
              </button>
            </div>
          )}
        </>
      )}
      {hotel && !sample && (
        <p className={css.empty}>
          No fresh journey report. Check enrolment, reporting settings and the property API version.
        </p>
      )}
      {sample && selectedPaths?.length === 0 && (
        <p className={css.empty}>
          No recent report for this service. Choose All services to see the available measurements.
        </p>
      )}
      {sample && selectedPaths && selectedPaths.length > 0 && (
        <>
          <div className={css.paths}>
            {selectedPaths.map((p) => (
              <button
                key={p.id}
                onClick={() => change(choose)(service === p.id ? "all" : p.id)}
                aria-pressed={service === p.id}
              >
                <b>{labels[p.id]}</b>
                <strong>{rate(p)}</strong>
                {!!p.timedOut && <b data-state="timedOut">{p.timedOut} timed out</b>}
                <span>
                  {p.confirmed} confirmed, {p.failed} failed
                </span>
                <span>
                  {p.pending} pending, {p.unconfirmed} unconfirmed
                </span>
                <span>
                  P95 {elapsed(p.p95)}, {p.slow} slow
                </span>
                {!!p.retried && <span>{p.restored} of {p.retried} service retries succeeded</span>}
                {!!p.recovered && <b>{p.recovered} auto-recovered</b>}
              </button>
            ))}
          </div>
          <div className={css.head}>
            <h2>Affected rooms</h2>
            <span>Automatic retries {sample.retryEnabled ? "enabled" : "paused"}</span>
          </div>
          <p>
            A timeout means the confirmation deadline passed. An automatic recovery requires a matching
            confirmation after a retry. Counts group identical observations in the same second.
          </p>
          {sample.events.length === 250 && <p>Showing the most recent 250 observations before filtering.</p>}
          <div className={css.table}>
            {rows?.map((e, i) => (
              <div className={css.event} key={i}>
                <time>{time(e.at)}</time>
                <b>{e.room ? "Room " + e.room : "Hotel level"}</b>
                <span>{labels[e.path]}</span>
                <b data-state={e.result}>{outcomes[e.result]}{e.count > 1 && " × " + e.count}</b>
                <span>
                  {e.result === "recovered"
                    ? milestones[e.path]
                    : e.result === "timedOut"
                      ? deadlines[e.path]
                    : e.result === "unconfirmed"
                      ? "No confirmation received"
                      : nextSteps[e.path]}
                </span>
                {e.room && (
                  <div className="fl-actions">
                  {troubleshoot && !sample?.simulated && <a className="fl-btn" target="_blank" rel="opener" href={"/fleet/open?" + new URLSearchParams({hotel:id,room:e.room})}>Diagnose <ArrowUpRight size={14}/></a>}
                  <button
                    className="fl-link"
                    aria-label={"Devices in room " + e.room}
                    onClick={() => open(id, e.room!)}
                  >
                    Devices <ArrowUpRight size={14} />
                  </button>
                  </div>
                )}
              </div>
            ))}
            {!rows?.length && <p className={css.empty}>No recent issues match these filters.</p>}
          </div>
        </>
      )}
    </section>
  );
}
