"use client";
import { useState, useEffect } from "react";
import { api } from "../lib/api";
import s from "./castingInsights.module.css";

type Day = { date: string; starts: number; rooms: number; features: Record<string, number> };
type Stats = {
  asOf: string;
  brokerConfigured: boolean;
  series: Day[];
  devices: { room: string; label: string; seen: string | null; status: string }[];
};
const names: Record<string, string> = {
  iptv: "Live TV & radio",
  wifi: "Wi-Fi",
  "guest-services": "Guest services",
  page: "Hotel pages",
  cast: "Cast",
};
const total = (d: Day, broker: boolean) =>
  Object.entries(d.features).reduce((n, [k, v]) => n + (k.startsWith("app/") === broker ? v : 0), 0);

function ranking(series: Day[], broker: boolean) {
  const counts = new Map<string, number>();
  for (const d of series)
    for (const [key, count] of Object.entries(d.features)) {
      if (broker !== key.startsWith("app/")) continue;
      const k = key.replace(/^app\//, "");
      counts.set(k, (counts.get(k) ?? 0) + count);
    }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}
export default function CastingInsights({ token }: { token: string }) {
  const [days, period] = useState(7),
    [data, set] = useState<Stats>(),
    [error, fail] = useState(false);
  const [search, query] = useState(""),
    [status, filter] = useState("All"),
    [page, turn] = useState(0);
  const [metric, measure] = useState("Pairings"),
    [focus, choose] = useState("");
  useEffect(() => {
    let done = false,
      timer: ReturnType<typeof setTimeout>;
    set(undefined);
    fail(false);
    const refresh = async () => {
      try {
        const stats = await api<Stats>(token, "/api/ops/casting-insights?days=" + days);
        if (!done) {
          set(stats);
          fail(false);
        }
      } catch {
        if (!done) fail(true);
      } finally {
        if (!done) timer = setTimeout(refresh, 60000);
      }
    };
    void refresh();
    return () => {
      done = true;
      clearTimeout(timer);
    };
  }, [days, token]);
  if (!data)
    return (
      <p role="status">{error ? "Usage report unavailable. Retrying in a minute." : "Loading usage…"}</p>
    );
  const value = (d: Day) => (metric === "Pairings" ? d.starts : total(d, metric === "Cast apps"));
  const max = Math.max(1, ...data.series.map(value));
  const selected = data.series.find((d) => d.date === focus);
  const rows = selected ? [selected] : data.series;
  const devices = data.devices.filter(
    (d) =>
      (status === "All" || d.status === status) &&
      (d.room + " " + d.label).toLowerCase().includes(search.trim().toLowerCase()),
  );
  const start = Math.min(page, Math.max(0, Math.ceil(devices.length / 8) - 1)) * 8;
  const download = () => {
    const keys = Array.from(new Set(data.series.flatMap((d) => Object.keys(d.features)))).sort();
    const csv = [
      ["UTC date", "Pairings", "Rooms", ...keys],
      ...data.series.map((d) => [d.date, d.starts, d.rooms, ...keys.map((k) => d.features[k] ?? 0)]),
    ]
      .map((r) => r.join(","))
      .join("\r\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    link.download = "tv-usage-" + days + "d.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  };
  return (
    <section className={s.insights}>
      <div className={s.row}>
        <h2>Viewing activity</h2>
        <select
          aria-label="Reporting period"
          value={days}
          onChange={(e) => {
            period(Number(e.target.value));
            choose("");
          }}
        >
          {[7, 14, 30].map((n) => (
            <option key={n} value={n}>
              Last {n} days
            </option>
          ))}
        </select>
        <button onClick={download}>Export CSV</button>
      </div>
      <small>
        {error ? "Update failed. Showing last report. " : ""}Updated{" "}
        {new Date(data.asOf).toLocaleTimeString()} · UTC days · Select a bar for the daily breakdown
      </small>
      <div className={s.row}>
        {["Pairings", "TV features", "Cast apps"].map((m) => (
          <button key={m} aria-pressed={metric === m} onClick={() => measure(m)}>
            {m}
          </button>
        ))}
      </div>
      <strong>
        {rows.reduce((n, r) => n + value(r), 0)} {metric.toLowerCase()}{" "}
        {selected ? " · " + selected.date : " · entire period"}
      </strong>
      <div className={s.plot}>
        {data.series.map((d) => (
          <button
            key={d.date}
            title={d.date + " · " + value(d)}
            aria-label={d.date + " · " + value(d) + " " + metric}
            aria-pressed={focus === d.date}
            onClick={() => choose(focus === d.date ? "" : d.date)}
          >
            <i style={{ height: Math.max(2, (100 * value(d)) / max) + "%" }} />
          </button>
        ))}
      </div>
      <div className={s.axis}>
        <span>{data.series[0].date}</span>
        <span>{data.series.at(-1)?.date}</span>
      </div>
      {selected && <button onClick={() => choose("")}>{selected.rooms} rooms paired · Show all days</button>}
      <div className={s.columns}>
        {[false, true].map((broker) => {
          const list = ranking(rows, broker);
          return (
            <div key={String(broker)}>
              <h3>{broker ? "Cast app starts" : "TV menu selections"}</h3>
              {!list.length && (
                <p>
                  {broker
                    ? data.brokerConfigured
                      ? "No app reports received."
                      : "No broker reporting token configured."
                    : "No selections from paired TVs yet."}
                </p>
              )}
              {list.map(([k, v]) => (
                <div className={s.rank} key={k}>
                  <span>{names[k] ?? k}</span>
                  <meter value={v} max={list[0][1]} />
                  <b>{v}</b>
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <small>
        Pairings count new casting sessions. Only the receiver broker can report which streaming app started.
      </small>
      <div className={s.row}>
        <h3>Paired TVs · {devices.length}</h3>
        <input
          aria-label="Search paired TVs"
          placeholder="Room or TV"
          value={search}
          onChange={(e) => {
            query(e.target.value);
            turn(0);
          }}
        />
        <select
          aria-label="TV status"
          value={status}
          onChange={(e) => {
            filter(e.target.value);
            turn(0);
          }}
        >
          {["All", "Reporting", "Overdue", "Unknown"].map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
      </div>
      <small>Overdue TVs have missed five minutes of check-ins.</small>
      {devices.slice(start, start + 8).map((d, i) => (
        <div key={i} className={s.device}>
          <b>
            {d.room} · {d.label}
          </b>
          <span data-status={d.status}>{d.status}</span>
          <span>{d.seen ? new Date(d.seen).toLocaleString() : "No check-in"}</span>
        </div>
      ))}
      {!devices.length && <p>No paired TVs match.</p>}
      {devices.length > 8 && (
        <div className={s.row}>
          <button disabled={!start} onClick={() => turn(start / 8 - 1)}>
            Previous
          </button>
          {start + 1}–{Math.min(devices.length, start + 8)} of {devices.length}
          <button disabled={start + 8 >= devices.length} onClick={() => turn(start / 8 + 1)}>
            Next
          </button>
        </div>
      )}
    </section>
  );
}
