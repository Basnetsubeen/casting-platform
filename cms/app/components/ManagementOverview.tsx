"use client";
import { useState } from "react";
import { Activity, Bell, CheckCircle2, ChevronRight, RefreshCw, TriangleAlert } from "lucide-react";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { Tile } from "./console/bits";
import { uptime } from "./console/content";
import { usePropertyPulse } from "./usePropertyPulse";
import styles from "./operations.module.css";

type Issue = { id: string; title: string; note: string; to: string; severity: number };
const stamp = (n: number) => new Date(n).toLocaleTimeString("en-AU", { hour12: false });

export default function ManagementOverview({ token, go }: { token: string; go: (section: string) => void }) {
  const { can } = useCmsAuth();
  const content = can("content.manage"),
    guest = can("guests.manage");
  const { snapshot: s, busy, rate, setRate, samples, refresh } = usePropertyPulse(token, content, guest);
  const [metric, choose] = useState<"heap" | "casts">("heap");
  const [expanded, expand] = useState(false);
  const info = s?.info,
    pms = s?.pms;
  const channels = s?.lineup?.channels.filter((c) => c.isActive);
  const requests = s?.rooms?.flatMap((r) => r.requests.map((q) => ({ ...q, room: r.roomNumber }))) ?? [];
  const issues: Issue[] = [];
  if (s) {
    if (!info)
      issues.push({
        id: "server",
        title: "System check failed",
        note: "Server data unavailable",
        to: "backend-detail",
        severity: 0,
      });
    if (!pms || pms.state === "error")
      issues.push({
        id: "pms",
        title: "Check the property system",
        note: pms?.message || "No response",
        to: "pms-integration",
        severity: 0,
      });
    if (guest && !s.rooms)
      issues.push({
        id: "rooms",
        title: "Room updates unavailable",
        note: "Check the room device service",
        to: "room-tablets",
        severity: 1,
      });
    for (const q of requests) {
      const minutes = Math.max(0, Math.floor((s.at - Date.parse(q.createdAt)) / 60000));
      issues.push({
        id: "request" + q.id,
        title: "Room " + q.room + " · " + q.title,
        note: minutes + " min waiting",
        to: "room-tablets",
        severity: minutes >= 15 ? 0 : 1,
      });
    }
    if (content && !s.lineup)
      issues.push({
        id: "lineup",
        title: "Lineup unavailable",
        note: "Inspect the channel service",
        to: "iptv",
        severity: 1,
      });
    if (s.lineup?.probeStale)
      issues.push({
        id: "probe",
        title: "Channel checks are stale",
        note: "Review headend monitoring",
        to: "iptv",
        severity: 1,
      });
    else {
      const failed = channels?.filter(
        (c) => c.health.primary.status === "unhealthy" && c.health.backup?.status !== "healthy",
      );
      const backup = channels?.filter(
        (c) => c.health.preferred === "backup" && c.health.backup?.status === "healthy",
      );
      const unchecked = channels?.filter((c) => c.health.primary.status === "unchecked");
      for (const [list, title, severity] of [
        [failed, "Signal failure", 0],
        [backup, "Using backup feed", 1],
        [unchecked, "Awaiting signal check", 2],
      ] as const) {
        if (list?.length)
          issues.push({
            id: title,
            title: title + " · " + list.length,
            note:
              list
                .slice(0, 3)
                .map((c) => c.name)
                .join(", ") + (list.length > 3 ? " …" : ""),
            severity,
            to: "iptv",
          });
      }
    }
  }
  issues.sort((a, b) => a.severity - b.severity);
  const value = info
    ? metric === "heap"
      ? (info.runtimeMemory.heapUsed / 1048576).toFixed(1) + " MB"
      : String(info.hotelData.activeCastSessions)
    : "—";
  const series = samples.map((sample) => sample[metric]);
  const high = Math.max(...series, 1) * 1.2;
  const points = series.map((n, i) => [
    series.length === 1 ? 240 : (i * 480) / (series.length - 1),
    78 - (n / high) * 70,
  ]);
  const last = points[points.length - 1];
  return (
    <div className={styles.board}>
      <header className={styles.header}>
        <span>{s ? "Updated " + stamp(s.at) : "Reading the server…"}</span>
        <div>
          <select
            aria-label="Dashboard refresh interval"
            value={rate}
            onChange={(e) => setRate(Number(e.target.value))}
          >
            <option value={15}>Every 15 seconds</option>
            <option value={30}>Every 30 seconds</option>
            <option value={60}>Every minute</option>
            <option value={0}>Manual refresh</option>
          </select>
          <button disabled={busy} onClick={refresh}>
            <RefreshCw size={15} className={busy ? styles.spin : ""} />
            Refresh
          </button>
        </div>
      </header>
      <div className="kpis">
        <Tile label="Server" value={!s ? undefined : info ? "Online" : null} href="/management/server" note={info ? "Running for " + uptime(info.process.uptimeSeconds) : undefined} />
        <Tile label="Property system" value={!s ? undefined : !pms ? null : pms.adapter === "manual" ? "Manual" : pms.state === "connected" ? "Connected" : "Problem"} tone={pms?.state === "error" ? "bad" : undefined} href="/management/pms" note={pms?.adapter === "manual" ? "Staff check guests in here" : pms?.adapter.toUpperCase()} />
        <Tile label="Rooms" value={!s ? undefined : info?.hotelData.roomCount ?? null} href="/rooms/guests" note="Set up on this server" />
        {content && <Tile label="Channels" value={!s ? undefined : channels?.length ?? null} href="/iptv/channels" note={channels && channels.filter((c) => c.kind === "TV").length + " TV, " + channels.filter((c) => c.kind === "RADIO").length + " radio"} />}
      </div>
      <div className={styles.columns}>
        <section>
          <h3>
            <Bell size={18} />
            Needs attention <span aria-live="polite">{s ? issues.length : "…"}</span>
          </h3>
          {!s ? (
            <p>Checking services…</p>
          ) : !issues.length ? (
            <p>
              <CheckCircle2 size={16} /> No open issues in these checks.
            </p>
          ) : null}
          {issues.slice(0, expanded ? issues.length : 3).map((issue) => (
            <button
              key={issue.id}
              className={styles.issue}
              data-severity={issue.severity}
              onClick={() => go(issue.to)}
            >
              {issue.severity === 0 ? <TriangleAlert size={18} /> : <Activity size={18} />}
              <span>
                {issue.title}
                <small>{issue.note}</small>
              </span>
              <ChevronRight size={17} />
            </button>
          ))}
          <button className={styles.more} onClick={() => go("monitor")}>Service monitor and recovery log <ChevronRight size={15} /></button>
          {issues.length > 3 && (
            <button className={styles.more} onClick={() => expand(!expanded)}>
              {expanded ? "Show fewer" : "Show all " + issues.length}
            </button>
          )}
        </section>
        <section>
          <h3>
            <Activity size={18} />
            Activity{" "}
            <select
              aria-label="Chart metric"
              value={metric}
              onChange={(e) => choose(e.target.value as typeof metric)}
            >
              <option value="heap">Memory used</option>
              <option value="casts">Active casts</option>
            </select>
          </h3>
          <div className={styles.chart}>
            <strong>{value}</strong>
            <svg
              viewBox="0 0 480 86"
              aria-label={metric === "heap" ? "Memory used, in MB" : "Active casts"}
              role="img"
            >
              {[12, 45, 78].map((y) => (
                <path d={"M0 " + y + "h480"} key={y} stroke="#e3e3ec" strokeDasharray="3 4" />
              ))}
              <polyline
                fill="none"
                stroke="#2451bd"
                strokeWidth="2.5"
                points={points.map((p) => p.join(",")).join(" ")}
              />
              {last && <circle key={s?.at} cx={last[0]} cy={last[1]} r={5} fill="#2451bd" />}
            </svg>
            <small>
              {samples.length > 1
                ? stamp(samples[0].at) +
                  " – " +
                  stamp(samples[samples.length - 1].at) +
                  " · " +
                  samples.length +
                  " readings"
                : samples.length
                  ? "First reading · Refresh for a trend"
                  : "Waiting for data"}
            </small>
          </div>
        </section>
      </div>
    </div>
  );
}
