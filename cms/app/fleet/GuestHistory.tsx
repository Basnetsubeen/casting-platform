import { useState } from "react";
import { ArrowLeft, RefreshCw, BellRing } from "lucide-react";
import { labels, useJourneyData } from "./GuestJourneys";
import { HotelGuestSettings } from "./HotelGuestSettings";
import css from "./journeys.module.css";

type Counts = { confirmed: number; failed: number; slow: number; recovered: number; unconfirmed: number };
type Series = {
  id: string;
  name: string;
  brand: string | null;
  region: string;
  simulated: boolean;
  current: Counts;
  prior: Counts;
  points: Counts[];
  issues: { service: keyof typeof labels; problem: string; hours: number; last: number }[];
  notices: {
    service: string;
    reason: string;
    opened: string;
    escalated: string | null;
    ackAt: string | null;
    status: string;
  }[];
};
type Report = { start: number; end: number; width: number; now: number; total: number; rows: Series[] };
const rate = (p: Counts) => (p.confirmed + p.failed ? (100 * p.confirmed) / (p.confirmed + p.failed) : null);
const pct = (v: number | null) => (v === null ? "—" : v.toFixed(1) + "%");
const stamp = (t: number | string) =>
  new Date(t).toLocaleString("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
const format = (n: number) => n.toLocaleString();
const summary = (p: Counts) =>
  [
    format(p.confirmed) + " confirmed",
    format(p.failed) + " failed",
    format(p.slow) + " slow",
    format(p.recovered) + " auto-recovered",
    format(p.unconfirmed) + " unconfirmed",
  ].join(", ");

function HotelTrend({
  site: r,
  report,
  focus,
  admin,
  configure,
}: {
  site: Series;
  report: Report;
  focus: (key: string) => void;
  admin: boolean;
  configure: (id: string) => void;
}) {
  const [selected, select] = useState<number | null>(null);
  const current = rate(r.current),
    prior = rate(r.prior);
  const delta = current === null || prior === null ? null : Number((current - prior).toFixed(1));
  const recurring = r.issues.filter((i) => i.hours > 1);
  const { start, width } = report;
  const index = selected === null ? -1 : (selected - start) / width;
  const pick = Number.isInteger(index) ? r.points[index] : undefined;
  return (
    <article className={css.trend}>
      <div className={css.identity}>
        <div>
          <h2>{r.name}</h2>
          {admin && (
            <button
              className={"fl-link " + css.configure}
              onClick={() => configure(r.id)}
              aria-label={"Alert settings for " + r.name}
            >
              Alert settings
            </button>
          )}
          <small>{[r.brand, r.region, r.simulated ? "Simulated" : "Live"].filter(Boolean).join(", ")}</small>
        </div>
        <div>
          <small>Confirmed</small>
          <strong>{pct(current)}</strong>
        </div>
        <div>
          <small>Previous</small>
          <strong>{pct(prior)}</strong>
        </div>
        <div>
          <small>Change</small>
          <strong data-down={delta !== null && delta < 0}>
            {delta === null ? "—" : (delta > 0 ? "+" : "") + delta.toFixed(1) + " pp"}
          </strong>
        </div>
      </div>
      {r.notices.map((i) => (
        <div key={i.service} className={css.alert}>
          <BellRing size={16} />
          <span>
            <b>
              {i.ackAt ? "Acknowledged" : i.escalated ? "Urgent" : "Open"},{" "}
              {labels[i.service.slice(6) as keyof typeof labels]}
            </b>{" "}
           , {i.reason} at opening, {stamp(i.opened)} UTC, {i.status}
          </span>
          {admin && (
            <button
              className="fl-link"
              onClick={() => {
                location.hash = "automation";
              }}
            >
              See alerts
            </button>
          )}
        </div>
      ))}
      <div className={css.strip} role="group" aria-label={r.name + " confirmation rates"}>
        {r.points.map((p, i) => {
          const value = rate(p),
            time = start + i * width;
          const description =
            stamp(time) +
            " UTC, " +
            (value === null ? "No completed journeys" : pct(value)) +
            ", " +
            summary(p);
          return (
            <button
              key={time}
              title={description}
              aria-label={description}
              aria-pressed={time === selected}
              onClick={() => select(selected === time ? null : time)}
              data-level={value === null ? "empty" : value < 95 ? "low" : value < 99 ? "mid" : "high"}
            >
              <span style={{ height: value === null ? "4px" : Math.max(7, value) + "%" }} />
            </button>
          );
        })}
      </div>
      <div className={css.axis}>
        <span>{stamp(start)}</span>
        <span>{width === 3600000 ? "Hourly" : "Daily"}, UTC</span>
        <span>{stamp(report.now)}</span>
      </div>
      <p aria-live="polite">
        {pick && selected !== null ? (
          <>
            <b>
              {stamp(selected)} UTC, {pct(rate(pick))}
            </b>{" "}
           , {summary(pick)}
          </>
        ) : (
          summary(r.current)
        )}
      </p>
      {recurring.length > 0 ? (
        <div className={css.repeats}>
          <b>Recurring</b>
          {recurring.map((issue) => (
            <button key={issue.service + issue.problem} onClick={() => focus(issue.service)}>
              {labels[issue.service]}, {issue.problem === "slow" ? "slow confirmations" : issue.problem === "timeouts" ? "missing confirmations" : "failures"} in{" "}
              {issue.hours} hours, latest {stamp(issue.last)} UTC
            </button>
          ))}
        </div>
      ) : (
        <small>
          {current === null
            ? "No completed journeys in this period."
            : "No repeated warning hours for the selected services."}
        </small>
      )}
    </article>
  );
}

export function GuestHistory({ admin }: { admin: boolean }) {
  const [editing, configure] = useState<string | null>(null);
  const [q, search] = useState(""),
    [service, choose] = useState("all"),
    [range, period] = useState("24h"),
    [source, scope] = useState("all"),
    [alerts, show] = useState("all"),
    [page, go] = useState(1);
  const key =
    "guest-history?" + new URLSearchParams({ q, range, service, source, alerts, page: String(page) });
  const { data, error, refresh } = useJourneyData<Report>(key);
  const result = data?.key === key ? data.value : undefined;
  const change = (setter: (v: string) => void) => (v: string) => {
    setter(v);
    go(1);
  };
  return (
    <section className={css.view}>
      <button
        className="fl-link"
        onClick={() => {
          location.hash = "journeys";
        }}
      >
        <ArrowLeft size={16} /> Live guest experience
      </button>
      {admin && editing !== null && (
        <HotelGuestSettings
          initial={editing}
          close={() => configure(null)}
          onSave={() => refresh((x) => x + 1)}
        />
      )}
      <div className={css.head}>
        <div>
          <h1>Guest experience history</h1>
        </div>
        <div className={css.actions}>
          {result && (
            <span>
              {result.total} hotel trends, Updated {stamp(result.now)} UTC
            </span>
          )}
          {admin && (
            <button className="fl-btn" onClick={() => configure("")}>
              <BellRing size={16} />
              Alerts & reports
            </button>
          )}
          <button className="fl-btn" onClick={() => refresh((x) => x + 1)}>
            <RefreshCw size={16} />
            Refresh
          </button>
        </div>
      </div>
      <div className={css.controls}>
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
          Period
          <select value={range} onChange={(e) => change(period)(e.target.value)}>
            <option value="24h">24 hours</option>
            <option value="7d">7 days</option>
            <option value="30d">30 days</option>
          </select>
        </label>
        <label>
          Service
          <select value={service} onChange={(e) => change(choose)(e.target.value)}>
            <option value="all">All services</option>
            {Object.entries(labels).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          Source
          <select value={source} onChange={(e) => change(scope)(e.target.value)}>
            <option value="all">All sources</option>
            <option value="live">Live only</option>
            <option value="simulated">Simulated only</option>
          </select>
        </label>
        <label>
          Alerts
          <select value={alerts} onChange={(e) => change(show)(e.target.value)}>
            <option value="all">All hotels</option>
            <option value="open">Open alerts</option>
          </select>
        </label>
        <button
          className="fl-btn"
          onClick={() => {
            search("");
            choose("all");
            scope("all");
            period("24h");
            show("all");
            go(1);
          }}
        >
          Reset
        </button>
      </div>
      {result?.rows.some((r) => r.simulated) && (
        <p className={css.demo}>
          Simulated hotel data included. Live and simulated trends are kept separate.
        </p>
      )}
      <div className={css.key}>
        <b>Confirmation rate</b>
        <span>99% and above</span>
        <span>95 to under 99%</span>
        <span>Below 95%</span>
        <span>No completed journeys</span>
      </div>
      <p>
        Select a bar to inspect outcomes. Change compares the selected period with the preceding period in
        percentage points. The current hour is partial.
      </p>
      <details className={css.guide}>
        <summary>How recurring issues and staff alerts work</summary>
        <p>
          By default, a warning hour has at least three failures affecting 5% or more of completed journeys,
          at least 10 confirmations with 25% or more slow, or 3 timeouts at 25% or more (80% for app launches). A service with the same warning in two or more
          hours is marked recurring.
        </p>
        <p>
          By default, three or more failures can also trigger a warning if confirmation falls by at least two
          percentage points against the previous 24 full hours, with at least 100 completed journeys in that
          baseline. With fleet automation enabled, the same warning in two fresh 15-minute readings opens one
          alert. Administrators can change these defaults under Alerts & reports and acknowledge incidents in
          Automation. Confirmation rates exclude unconfirmed journeys. Missing hours are left blank.
        </p>
      </details>
      {error ? (
        <p role="alert">Unable to load history. Refresh to retry.</p>
      ) : !result ? (
        <p>Loading history…</p>
      ) : (
        <>
          {result.rows.map((r) => (
            <HotelTrend
              key={r.id + ":" + r.simulated + ":" + service + ":" + range}
              site={r}
              report={result}
              focus={change(choose)}
              admin={admin}
              configure={configure}
            />
          ))}
          {!result.rows.length && (
            <p className={css.empty}>
              {alerts === "open"
                ? "No open alerts match these filters."
                : "No guest history matches these filters."}
            </p>
          )}
          {(page > 1 || result.total > 20) && (
            <div className={css.actions}>
              <button className="fl-btn" disabled={page === 1} onClick={() => go(page - 1)}>
                Previous
              </button>
              Page {page}
              <button className="fl-btn" disabled={page * 20 >= result.total} onClick={() => go(page + 1)}>
                Next
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
