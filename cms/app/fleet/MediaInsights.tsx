import { useEffect, useState } from "react";
import { api } from "../lib/api";
import s from "./adminCentre.module.css";
type Sample = {
  hours: number;
  confirmed: number;
  failed: number;
  expired: number;
  pending: number;
  recovered: number;
  slow: number;
  legacy: boolean;
};
const service = { cast: "Casting", launch: "App launch", iptv: "IPTV" };
type Row = {
  id: string;
  name: string;
  service: keyof typeof service;
  current: Sample;
  base: Sample;
  signal: string;
  limits: {
    failurePercent: number;
    timeoutPercent: number;
    launchTimeoutPercent: number;
    minimumTimeouts: number;
    minimumFailures: number;
    slowPercent: number;
    minimumConfirmed: number;
    dropPoints: number;
    baselineMinimum: number;
  };
  attempts: number;
  priorAttempts: number;
  rate: number | null;
  previous: number | null;
  excess: number | null;
};
type Report = { end: number; rows: Row[]; total: number; alerts: number; missing: number };
const pct = (v: number | null) => (v === null ? "—" : (v * 100).toFixed(1) + "%");
export function MediaInsights({ token, revision }: { token: string; revision: number }) {
  const [source, choose] = useState("live"),
    [q, search] = useState(""),
    [page, go] = useState(1),
    [report, save] = useState<Report>(),
    [error, fail] = useState("");
  useEffect(() => {
    const c = new AbortController();
    save(undefined);
    fail("");
    async function read() {
      try {
        const data = await api<Report>(
          token,
          "/api/fleet/media-insights?" + new URLSearchParams({ source, q, page: String(page) }),
          { signal: c.signal },
        );
        if (!c.signal.aborted) {
          save(data);
          fail("");
        }
      } catch (e) {
        if (!c.signal.aborted) {
          save(undefined);
          fail((e as Error).message);
        }
      }
    }
    const t = setTimeout(read, 250),
      interval = setInterval(read, 300000);
    return () => {
      clearTimeout(t);
      clearInterval(interval);
      c.abort();
    };
  }, [source, q, page, token, revision]);
  return (
    <section className={s.card}>
      <div className={s.line}>
        <h2>Media reliability</h2>
        <label>
          Source
          <select
            value={source}
            onChange={(e) => {
              choose(e.target.value);
              go(1);
            }}
          >
            <option value="live">Live hotels</option>
            <option value="simulation">Simulation only</option>
          </select>
        </label>
        <label>
          Filter hotels
          <input
            maxLength={80}
            value={q}
            onChange={(e) => {
              search(e.target.value);
              go(1);
            }}
            placeholder="Name, ID or region"
          />
        </label>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !report ? (
        <p>Checking service history…</p>
      ) : (
        <>
          <p>
            24 hours ending {new Date(report.end).toLocaleString()} compared with the previous seven days.{" "}
            {report.alerts} of {report.total} hotel services need investigation. {report.missing} have no reports.
          </p>
          <details>
            <summary>How to read these results</summary>
            <p>
              Incomplete outcomes include failures and timeouts. Pending attempts are excluded. A guest may pair
              and choose not to launch an app. Each hotel’s guest experience thresholds apply. Regression checks
              also require three incomplete outcomes, 20 recent outcomes, at least 3 recent and 12 prior hours of
              reports and separated 95% Wilson intervals. Missing reports can mean an inactive service. These are
              investigation prompts. They do not trigger an automated restart.
            </p>
          </details>
          {report.rows.map((r) => (
            <details className={s.item} key={r.id + r.service}>
              <summary>
                <span>
                  {r.name} · {service[r.service]}
                  <small>
                    {r.attempts} outcomes · {pct(r.rate)} incomplete vs {pct(r.previous)} previously
                  </small>
                </span>
                <strong>{r.signal}</strong>
              </summary>
              <p>
                {r.current.failed} failed · {r.current.expired} timed out · {r.current.pending} unconfirmed ·{" "}
                {r.current.confirmed} confirmed, including {r.current.recovered} recovered and {r.current.slow}{" "}
                slow.
              </p>
              <p>
                {r.current.hours}/24 reporting hours · Previous week {r.base.hours}/168 hours and {r.priorAttempts}{" "}
                outcomes.{" "}
                {r.excess !== null
                  ? "Estimated additional incomplete attempts at today's volume " + r.excess + "."
                  : ""}{" "}
                {(r.current.legacy || r.base.legacy) && "Some reports lack timeout counters."}
              </p>
              <p>
                Thresholds · {r.limits.failurePercent}% failures (min {r.limits.minimumFailures}) ·{" "}
                {r.service === "launch" ? r.limits.launchTimeoutPercent : r.limits.timeoutPercent}% timeouts (min{" "}
                {r.limits.minimumTimeouts}) · {r.limits.slowPercent}% slow (min {r.limits.minimumConfirmed}{" "}
                confirmations) · {r.limits.dropPoints} percentage points of decline (min {r.limits.baselineMinimum}{" "}
                prior outcomes).
              </p>
              <p>
                {!r.current.hours
                  ? "Check service enablement and controller reporting."
                  : r.service === "iptv"
                    ? "Compare channel failover and playback faults with headend monitoring."
                    : r.service === "cast"
                      ? "Check receiver health and the room pairing session."
                      : "Review TV app availability and device firmware."}
              </p>
            </details>
          ))}
          {!report.rows.length && <p>No matching hotels for this source.</p>}
          <div className={s.line}>
            <button disabled={page === 1} onClick={() => go(page - 1)}>
              Previous
            </button>
            <span>Page {page}</span>
            <button disabled={report.total <= page * 24} onClick={() => go(page + 1)}>
              Next
            </button>
          </div>
        </>
      )}
    </section>
  );
}
