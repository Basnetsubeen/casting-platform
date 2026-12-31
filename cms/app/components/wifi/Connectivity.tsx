"use client";

import { useEffect, useState } from "react";
import { CalendarDays, Cast, Download, RefreshCw, Wifi } from "lucide-react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { Columns, Ranked } from "../charts";
import { Table } from "../gateway/kit";
import Report, { Chart } from "../Report";
import s from "./connectivity.module.css";

type Day = {
  day: string;
  terms: number;
  rooms: number;
  passes: number;
  events: number;
  starts: number;
  reach: number;
  short: number;
};
type Budget = { down: number; up: number };
type Snapshot = {
  live: number;
  casts: number;
  codes: boolean;
  asOf: string;
  budget: Budget | null;
  series: Day[];
  plans: { id: string; name: string; downKbps: number; upKbps: number }[];
  events: { validFrom: string | null; validUntil: string; note: string | null; maxDevices: number | null }[];
  more: boolean;
};
type Forecast = Budget & { overlap: number; limit: number; budget: Budget; code?: string };
const url = "/api/wifi/connectivity";
const wifi = (d: Day) => d.terms + d.rooms + d.passes + d.events;
const date = (time: string) =>
  new Date(time).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
function local(hours: number) {
  const d = new Date(Date.now() + hours * 3600000);
  d.setMinutes(0, 0, 0);
  return new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function download(rows: Day[]) {
  const fields = ["day", "terms", "rooms", "passes", "events", "starts", "reach", "short"] as const;
  const body = [
    "UTC day,Terms sign-ins,Room sign-ins,Pass sign-ins,Shared sign-ins,Cast attempts,Rooms attempting cast,Attempts under 30s",
    ...rows.map((r) => fields.map((f) => r[f]).join(",")),
  ].join("\r\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([body], { type: "text/csv" }));
  link.download = "connectivity-" + rows[0].day + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
export default function Connectivity({ visit }: { visit: (page: string) => void }) {
  const { token, can } = useCmsAuth();
  const [days, range] = useState("14"),
    [version, refresh] = useState(0);
  const [data, load] = useState<Snapshot>(),
    [error, fail] = useState(""),
    [selected, select] = useState("");
  const [mode, show] = useState<"wifi" | "cast">("wifi");
  const [busy, wait] = useState(false),
    [forecast, preview] = useState<Forecast>(),
    [issue, tell] = useState("");
  const [draft, edit] = useState(() => ({ name: "", planId: "", seats: 25, start: local(2), end: local(5) }));
  useEffect(() => {
    if (!token) return;
    let current = true;
    fail("");
    api<Snapshot>(token, url + "?days=" + days).then(
      (d) => {
        if (current) load(d);
      },
      (e) => {
        if (current) fail(e.message);
      },
    );
    return () => {
      current = false;
    };
  }, [token, days, version]);
  if (!data || !token) return <p role="status">{error || "Reading property activity…"}</p>;
  const { series, plans, budget } = data;
  const d = series.find((row) => row.day === selected) ?? series[series.length - 1];
  const value = (row: Day) => (mode === "wifi" ? wifi(row) : row.starts);
  const max = Math.max(1, ...series.map(value));
  const short = series.reduce((sum, row) => sum + row.short, 0);
  const plan = plans.find((p) => p.id === draft.planId);
  const metrics =
    mode === "wifi"
      ? [
          ["Room sign-in", d.rooms],
          ["Terms accepted", d.terms],
          ["Individual passes", d.passes],
          ["Shared access", d.events],
        ]
      : [
          ["Pairing attempts", d.starts],
          ["Distinct rooms", d.reach],
          ["Ended under 30s", d.short],
        ];
  const submit = async (action: string, body: object) => {
    if (busy) return;
    wait(true);
    tell("");
    preview(undefined);
    try {
      const res = await api<Forecast>(token, url + "/" + action, {
        method: action === "budget" ? "PUT" : "POST",
        body,
      });
      if (action !== "budget") preview(res);
      else tell("Event budget saved.");
      if (action !== "preview") refresh((v) => v + 1);
    } catch (e) {
      tell((e as Error).message);
    } finally {
      wait(false);
    }
  };
  return (
    <div className={s.root}>
      <header>
        <div>
          <span>Updated {date(data.asOf)}</span>
        </div>
        <div className={s.row}>
          <button onClick={() => refresh((v) => v + 1)}>
            <RefreshCw size={17} />
            Refresh
          </button>
          <Report className="" title="Guest connectivity" sub={`${series[0].day} to ${series[series.length - 1].day}, days in UTC`}>
            {() => (
              <>
                <div className="mr-charts">
                  <Columns title="Wi-Fi sign-ins" rows={series.map((d) => ({ name: d.day, value: wifi(d) }))} />
                  <Chart title="How guests signed in">
                    <Ranked unit={["sign-in", "sign-ins"]} empty="Nobody signed in." rows={(
                      [["Terms", "terms"], ["Room", "rooms"], ["Pass", "passes"], ["Shared code", "events"]] as const
                    ).map(([name, key]) => ({ name, value: series.reduce((n, d) => n + d[key], 0) }))} />
                  </Chart>
                  <Columns title="Casting attempts" rows={series.map((d) => ({ name: d.day, value: d.starts }))} />
                  <Columns title="Casting attempts that ended within 30 seconds" rows={series.map((d) => ({ name: d.day, value: d.short }))} />
                </div>
                <Table head={["Day", "Terms", "Room", "Pass", "Shared code", "Casting attempts", "Rooms", "Under 30 s"]} empty="">
                  {series.map((d) => (
                    <tr key={d.day} style={{ cursor: "default" }}>
                      <td>{d.day}</td>
                      {[d.terms, d.rooms, d.passes, d.events, d.starts, d.reach, d.short].map((n, i) => <td key={i}>{n.toLocaleString()}</td>)}
                    </tr>
                  ))}
                </Table>
              </>
            )}
          </Report>
          <button onClick={() => download(series)}>
            <Download size={17} />
            Export CSV
          </button>
        </div>
      </header>
      {error && <p role="alert">Refresh failed. Showing the previous snapshot. {error}</p>}
      <div className={s.metrics}>
        <button onClick={() => visit("wifi-online")}>
          <Wifi />
          Wi-Fi sessions now<strong>{data.live}</strong>
        </button>
        <button onClick={() => visit("cast-controller")}>
          <Cast />
          Active casting sessions<strong>{data.casts}</strong>
        </button>
        <button onClick={() => show("cast")}>
          <CalendarDays />
          Short casting attempts, {days} days<strong>{short}</strong>
        </button>
      </div>
      <section className={s.grid}>
        <div className={s.plot}>
          <div className={s.row}>
            <button aria-pressed={mode === "wifi"} onClick={() => show("wifi")}>
              Wi-Fi sign-ins
            </button>
            <button aria-pressed={mode === "cast"} onClick={() => show("cast")}>
              Casting
            </button>
            <select
              aria-label="Reporting period"
              value={days}
              onChange={(e) => {
                load(undefined);
                select("");
                range(e.target.value);
              }}
            >
              {[7, 14, 30, 90].map((n) => (
                <option key={n} value={n}>
                  {n} days
                </option>
              ))}
            </select>
          </div>
          <h2>
            {series.reduce((sum, row) => sum + value(row), 0).toLocaleString()}{" "}
            {mode === "wifi" ? "sign-ins" : "pairing attempts"}
          </h2>
          <div className={s.bars}>
            {series.map((r) => (
              <button
                aria-label={r.day + ", " + value(r)}
                title={r.day + ", " + value(r)}
                key={r.day}
                aria-pressed={d.day === r.day}
                onClick={() => select(r.day)}
              >
                <i style={{ height: Math.max(2, (100 * value(r)) / max) + "%" }} />
              </button>
            ))}
          </div>
          <div className={s.axis}>
            <span>{series[0].day}</span>
            <span>UTC, select a day</span>
            <span>{series[series.length - 1].day}</span>
          </div>
          <p>
            {mode === "wifi"
              ? "Counts successful sign-ins, including repeat visits."
              : "Attempts start after a valid pairing code. A short attempt may indicate a registration problem or a quick disconnect."}
          </p>
        </div>
        <aside>
          <small>{d.day}, UTC</small>
          <h2>{mode === "wifi" ? "Access methods" : "Room activity"}</h2>
          {metrics.map(([k, v]) => (
            <div className={s.line} key={k}>
              <span>{k}</span>
              <strong>{v}</strong>
            </div>
          ))}
          <button onClick={() => visit(mode === "wifi" ? "wifi-usage" : "cast-controller")}>
            {mode === "wifi" ? "View traffic" : "Inspect sessions"}
          </button>
        </aside>
      </section>
      <section className={s.grid}>
        <div>
          <small>Group access</small>
          <h2>Plan event Wi-Fi</h2>
          <p>
            Check overlapping shared passes against a dedicated budget before issuing a timed code. Times use this
            browser’s time zone.
          </p>
          {!data.codes && <p>Code sign-in is disabled in Portal design.</p>}
          {plans.length === 0 && <p>Add an active plan in Guest gateway, Plans.</p>}
          {!budget && <p>Ask an IT administrator to set the event budget first.</p>}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (forecast?.code) return;
              void submit(forecast ? "reserve" : "preview", {
                ...draft,
                start: new Date(draft.start).toISOString(),
                end: new Date(draft.end).toISOString(),
              });
            }}
          >
            <fieldset
              disabled={busy}
              onChange={() => {
                preview(undefined);
                tell("");
              }}
            >
              <label>
                Event name
                <input
                  required
                  maxLength={80}
                  placeholder="Conference, Ballroom"
                  value={draft.name}
                  onChange={(e) => edit({ ...draft, name: e.target.value })}
                />
              </label>
              <label>
                Device limit
                <input
                  type="number"
                  min={1}
                  max={500}
                  required
                  value={draft.seats || ""}
                  onChange={(e) => edit({ ...draft, seats: Number(e.target.value) })}
                />
              </label>
              <label>
                Start
                <input
                  type="datetime-local"
                  required
                  value={draft.start}
                  onChange={(e) => edit({ ...draft, start: e.target.value })}
                />
              </label>
              <label>
                End
                <input
                  type="datetime-local"
                  required
                  value={draft.end}
                  onChange={(e) => edit({ ...draft, end: e.target.value })}
                />
              </label>
              <label>
                Access plan
                <select required value={draft.planId} onChange={(e) => edit({ ...draft, planId: e.target.value })}>
                  <option value="">Choose a plan</option>
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              {plan && (
                <p>
                  {plan.downKbps / 1000} ↓ / {plan.upKbps / 1000} ↑ Mbps per device
                </p>
              )}
            </fieldset>
            {forecast && (
              <div className={s.result} role="status">
                {forecast.code ? (
                  <>
                    <small>Shared access code</small>
                    <h2>{forecast.code}</h2>
                    <button type="button" onClick={() => visit("wifi-codes")}>
                      Print or revoke
                    </button>
                  </>
                ) : (
                  <>
                    <strong>
                      {forecast.limit >= draft.seats ? "Within budget" : "Over budget"}, {forecast.overlap}{" "}
                      overlapping passes
                    </strong>
                    <p>
                      Peak demand {forecast.down} ↓ / {forecast.up} ↑ Mbps. Up to {forecast.limit} devices fit on
                      this plan.
                    </p>
                  </>
                )}
              </div>
            )}
            {!forecast?.code && (
              <button
                disabled={
                  busy ||
                  !budget ||
                  !data.codes ||
                  !plans.length ||
                  (!!forecast && (draft.seats > forecast.limit || !can("guests.manage")))
                }
                className={s.primary}
              >
                {forecast ? "Issue shared code" : "Preview demand"}
              </button>
            )}
            {forecast && !forecast.code && !can("guests.manage") && (
              <p>Front desk permission is required to issue a code.</p>
            )}
          </form>
          {issue && <p role="status">{issue}</p>}
        </div>
        <aside>
          <small>Planning limits</small>
          <h2>Event budget</h2>
          <form
            key={JSON.stringify(budget)}
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void submit("budget", { down: Number(f.get("down")), up: Number(f.get("up")) });
            }}
          >
            <fieldset disabled={busy || !can("network.manage")}>
              <label>
                Down, Mbps
                <input name="down" type="number" required min={1} max={100000} defaultValue={budget?.down} />
              </label>
              <label>
                Up, Mbps
                <input name="up" type="number" required min={1} max={100000} defaultValue={budget?.up} />
              </label>
            </fieldset>
            {can("network.manage") && <button disabled={busy}>Save budget</button>}
          </form>
          <p>
            Set aside capacity for regular guest traffic first. These limits apply to this planner. They do not
            reserve bandwidth on your router.
          </p>
          <h3>Current &amp; upcoming</h3>
          {data.events.map((row, i) => (
            <div key={i} className={s.line}>
              <span>{row.note || "Shared pass"}</span>
              <span>Until {date(row.validUntil)}</span>
            </div>
          ))}
          {!data.events.length && <p>No shared passes scheduled.</p>}
          {data.more && can("guests.manage") && (
            <button onClick={() => visit("wifi-codes")}>See all passes</button>
          )}
        </aside>
      </section>
    </div>
  );
}
