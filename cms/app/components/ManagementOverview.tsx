"use client";
import Link from "next/link";
import { useState } from "react";
import {
  ArrowUpRight,
  Activity,
  Bell,
  Cast,
  CheckCircle2,
  ChevronRight,
  MonitorPlay,
  PanelTop,
  Radio,
  RefreshCw,
  Server,
  Tablet,
  Users,
  AlarmClock,
  Network,
  TriangleAlert,
  ConciergeBell,
} from "lucide-react";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import BackupStatusPanel from "./BackupStatusPanel";
import { usePropertyPulse } from "./usePropertyPulse";
import styles from "./operations.module.css";

function Waterfront() {
  return (
    <svg aria-hidden="true" className={styles.city} viewBox="0 0 520 192" fill="none">
      <defs>
        <pattern id="ops-glass" width="16" height="12" patternUnits="userSpaceOnUse">
          <path d="M1 2h11v7H1z" fill="#8bcaca" opacity=".38" />
        </pattern>
        <linearGradient id="ops-sky">
          <stop stopColor="#16465e" stopOpacity="0" />
          <stop offset="1" stopColor="#549e9b" />
        </linearGradient>
      </defs>
      <path d="M0 0H520V192H0z" fill="url(#ops-sky)" />
      <circle cx="384" cy="84" r="57" fill="#ffd599" />
      <g className={styles.clouds} stroke="#fff3c2" strokeLinecap="round" opacity=".65">
        <path d="M116 57h98m-71 7h28m238-24h80m-111 6h69m-261 49h74" />
      </g>
      <path fill="#28707c" d="M43 156v-23h45V96h26v32h66V83h41v53h77V91h76v31h43V70h41v27h43V73h24v91H43Z" />
      <path fill="#123750" d="M141 162v-44h66V77h47V40h15V25h40v15h16v56h75v35h42v-23h90v57z" />
      <path
        fill="url(#ops-glass)"
        d="M148 159v-38h58v38zm65-81h36v80h-36zM258 44h63v114h-63zM328 99h67v59h-67z"
      />
      <g stroke="#f8ce8c" strokeWidth="5" strokeDasharray="9 7">
        <path d="M260 53h29m1 25h29m-92 11h20m13 12h45m33 11h25m-166 23h27" />
      </g>
      <path d="M289 25V12m-33 28h66m-54-16h42" stroke="#b2e5db" strokeWidth="2" />
      <circle cx="289" cy="12" r="3" fill="#fff4b9" />
      <circle className={styles.beacon} cx="289" cy="12" r="8" stroke="#fff4b9" />
      <path d="M64 163h460m-403 7h82m109 2h167m-224 5h102m12 6h58m-211-2h48" stroke="#96e1d7" opacity=".65" />
      <path fill="#0b3046" d="M67 161q33-35 80-8l45 8zm298 1q63-21 85-10l74-8v19z" />
    </svg>
  );
}

type Issue = { id: string; title: string; note: string; to: string; severity: number };
function elapsed(s: number) {
  return s >= 86400
    ? Math.floor(s / 86400) + "d " + Math.floor((s % 86400) / 3600) + "h"
    : Math.floor(s / 3600) + "h " + Math.floor((s % 3600) / 60) + "m";
}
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
  const stats = [
    {
      id: guest ? "guest-list" : "backend-detail",
      label: "Rooms",
      icon: Users,
      value: info?.hotelData.roomCount,
      note: "Property inventory",
    },
    {
      id: "cast-controller",
      label: "Active casts",
      icon: Cast,
      value: info?.hotelData.activeCastSessions,
      note: "Paired sessions",
    },
    ...(content
      ? [
          {
            id: "iptv",
            label: "Channels",
            icon: Radio,
            value: channels?.length,
            note: channels
              ? channels.filter((c) => c.kind === "TV").length +
                " TV · " +
                channels.filter((c) => c.kind === "RADIO").length +
                " radio"
              : "No data",
          },
        ]
      : []),
    {
      id: "pms-integration",
      label: "Property system",
      icon: ConciergeBell,
      value: pms?.adapter === "manual" ? "Manual" : pms?.state,
      note: pms ? (pms.adapter === "manual" ? "Local check-in" : pms.adapter.toUpperCase()) : "No data",
    },
  ];
  return (
    <div className={styles.board}>
      <header className={styles.header}>
        <h1>Property operations</h1>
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
      <section className={styles.snapshot}>
        <div className={styles.hero}>
          <Waterfront />
          <div className={styles.copy}>
            <small>
              <span data-good={!!info} /> {s ? "Checked " + stamp(s.at) : "Checking server"}
            </small>
            <h2>{info ? "Server online" : s ? "Server unavailable" : "System status"}</h2>
            <button onClick={() => go("backend-detail")}>
              {info
                ? "Uptime " + elapsed(info.process.uptimeSeconds) + " · " + info.host.hostname
                : "Server details"}{" "}
              <ArrowUpRight size={16} />
            </button>
          </div>
        </div>
        <div className={styles.stats}>
          {stats.map(({ id, label, icon: Icon, value, note }) => (
            <button key={id} onClick={() => go(id)}>
              <span>
                <Icon size={17} />
                {label}
                <ArrowUpRight size={15} />
              </span>
              <strong key={value}>{value ?? "—"}</strong>
              <small>{note}</small>
            </button>
          ))}
        </div>
      </section>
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
              <option value="heap">Heap memory</option>
              <option value="casts">Active casts</option>
            </select>
          </h3>
          <div className={styles.chart}>
            <strong>{value}</strong>
            <svg
              viewBox="0 0 480 86"
              aria-label={metric === "heap" ? "Heap memory in MB" : "Active casts"}
              role="img"
            >
              {[12, 45, 78].map((y) => (
                <path d={"M0 " + y + "h480"} key={y} stroke="#d9e5eb" strokeDasharray="3 4" />
              ))}
              <polyline
                fill="none"
                stroke="#117470"
                strokeWidth="2.5"
                points={points.map((p) => p.join(",")).join(" ")}
              />
              {last && <circle key={s?.at} cx={last[0]} cy={last[1]} r={5} fill="#117470" />}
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
      <section className={styles.launch}>
        <h3>Quick actions</h3>
        <div>
          {can("devices.view") && (
            <Link href="/devices">
              <MonitorPlay />
              TVs &amp; receivers
            </Link>
          )}
          {content && (
            <>
              <button onClick={() => go("iptv")}>
                <Radio />
                IPTV &amp; radio
              </button>
              <Link href="/admin?section=tv-home">
                <PanelTop />
                TV home
              </Link>
              <button onClick={() => go("landing")}>
                <Cast />
                Casting page
              </button>
            </>
          )}
          {guest && (
            <>
              <button onClick={() => go("room-tablets")}>
                <Tablet />
                Room devices
              </button>
              <button onClick={() => go("guest-list")}>
                <Users />
                Guests &amp; rooms
              </button>
              <button onClick={() => go("wake-up-calls")}>
                <AlarmClock />
                Wake-up calls
              </button>
            </>
          )}
          <button onClick={() => go("network-iptv")}>
            <Network />
            Network
          </button>
          <button onClick={() => go("backend-detail")}>
            <Server />
            Server details
          </button>
        </div>
      </section>
      <BackupStatusPanel token={token} />
    </div>
  );
}
