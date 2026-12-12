"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useCastSessions } from "../hooks/useCastSessions";
import { dm, timeAgo, useDevices, type DeviceEvent } from "../hooks/useDeviceManager";
import { useSystemInfo } from "../hooks/useSystemInfo";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { canOpen, type Workspace } from "../lib/permissions";
import ConsoleShell from "./ConsoleShell";
import BackupStatusPanel from "./BackupStatusPanel";
import { StatusLabel } from "./DevicesWorkspace";

const WORKSPACE_LINKS: { id: Workspace; href: string; label: string; note: string }[] = [
  { id: "content", href: "/admin", label: "Guest content", note: "Menus, pages, announcements and the TV landing screen" },
  { id: "operations", href: "/management", label: "Operations", note: "Guests, rooms and casting" },
  { id: "configuration", href: "/config", label: "Configuration", note: "Network, modules and users" },
];

function fmtUptime(sec: number) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  return d > 0 ? `${d} d ${h} h` : `${h} h ${Math.floor((sec % 3600) / 60)} min`;
}

export default function OverviewHome() {
  const { token, can, user } = useCmsAuth();
  const seeDevices = can("devices.view");
  const seeSystem = can("system.view");
  // Only load what this role may read, so a content editor's overview makes no refused calls.
  const { devices, summary, error: dmError } = useDevices(seeDevices ? token : null, 30_000);
  const { sessions } = useCastSessions(seeSystem ? token : null);
  const { info, error: sysError } = useSystemInfo(seeSystem ? token : null);
  const [events, setEvents] = useState<DeviceEvent[]>([]);

  useEffect(() => {
    if (!token || !seeDevices) return;
    dm<DeviceEvent[]>(token, "/events?limit=8").then(setEvents, () => setEvents([]));
  }, [token, seeDevices]);

  if (!seeDevices && !seeSystem) {
    const open = WORKSPACE_LINKS.filter((w) => canOpen(user, w.id));
    return (
      <ConsoleShell workspace="overview">
        <div className="page-head">
          <div>
            <h1 className="page-title">Welcome, {user?.displayName}</h1>
            <p className="page-sub">Signed in as {user?.roleLabel}</p>
          </div>
        </div>
        <div className="kpis">
          {open.map((w) => (
            <Link key={w.id} href={w.href} className="kpi" style={{ textDecoration: "none", color: "var(--ink)" }}>
              <div style={{ fontWeight: 500 }}>{w.label}</div>
              <div className="kpi-note">{w.note}</div>
            </Link>
          ))}
        </div>
      </ConsoleShell>
    );
  }

  const attention = devices.filter((d) => d.state.status === "degraded" || d.state.status === "offline");
  const names = new Map(devices.map((d) => [d.id, d.name]));

  return (
    <ConsoleShell workspace="overview">
      <div className="page-head">
        <div>
          <h1 className="page-title">Overview</h1>
          <p className="page-sub">In-room TVs, casting and the server behind them</p>
        </div>
      </div>

      <div className="kpis">
        {seeDevices && (<>
        <Link className="kpi" href="/devices?section=online">
          <div className="kpi-label">Devices online</div>
          <div className="kpi-value">
            {summary ? summary.byStatus.online : "—"}
            {summary && <span className="muted" style={{ fontSize: 16 }}> / {summary.total}</span>}
          </div>
          <div className="kpi-note">{summary ? `Last sweep ${timeAgo(summary.lastSweep)}` : dmError ?? "Loading"}</div>
        </Link>
        <Link className="kpi" href="/devices?section=attention">
          <div className="kpi-label">Needs attention</div>
          <div className="kpi-value">{summary ? summary.byStatus.degraded + summary.byStatus.offline : "—"}</div>
          <div className="kpi-note">{summary ? `${summary.byStatus.offline} offline` : ""}</div>
        </Link>
        </>)}
        {seeSystem && (<>
        <Link className="kpi" href="/management?section=cast-controller">
          <div className="kpi-label">Guests casting</div>
          <div className="kpi-value">{sessions.length}</div>
          <div className="kpi-note">Paired phone sessions</div>
        </Link>
        <Link className="kpi" href={can("guests.manage")?"/management?section=guest-list":"/management"}>
          <div className="kpi-label">Rooms</div>
          <div className="kpi-value">{info ? info.hotelData.roomCount : "—"}</div>
          <div className="kpi-note">{info ? `${info.hotelData.roomsWithGuestName} with a guest name` : ""}</div>
        </Link>
        <Link className="kpi" href="/management?section=backend-detail">
          <div className="kpi-label">Server uptime</div>
          <div className="kpi-value" style={{ fontSize: 22, paddingTop: 6 }}>{info ? fmtUptime(info.process.uptimeSeconds) : "—"}</div>
          <div className="kpi-note">{sysError ? "API not answering" : info ? `Release ${info.release}` : ""}</div>
        </Link>
        </>)}
      </div>

      {seeSystem && token && <BackupStatusPanel token={token} />}

      {seeDevices && (
      <div className="overview-grid">
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Needs attention</h2>
            <Link href="/devices" className="btn btn-sm" style={{ textDecoration: "none" }}>Open devices</Link>
          </div>
          {dmError ? (
            <p className="notice notice-error" style={{ margin: 16 }}>{dmError}</p>
          ) : attention.length === 0 ? (
            <div className="empty">{summary?.total ? "Every device is online." : "No devices registered yet."}</div>
          ) : (
            <div className="table-wrap">
              <table className="dtable">
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>Device</th>
                    <th>Room</th>
                    <th>Problem</th>
                  </tr>
                </thead>
                <tbody>
                  {attention.slice(0, 10).map((d) => {
                    const failed = d.state.checks.find((c) => c.ok === false);
                    return (
                      <tr key={d.id} style={{ cursor: "default" }}>
                        <td><StatusLabel status={d.state.status} /></td>
                        <td style={{ fontWeight: 500 }}>{d.name}</td>
                        <td className="mono">{d.roomNumber ?? "—"}</td>
                        <td className="muted" style={{ whiteSpace: "normal" }}>{failed?.label ?? "Not answering"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Recent activity</h2>
          </div>
          <div style={{ padding: "0 20px" }}>
            {events.length === 0 ? (
              <div className="empty">Nothing yet.</div>
            ) : (
              <ul className="events">
                {events.map((e) => (
                  <li key={e.id} style={{ gridTemplateColumns: "72px 1fr" }}>
                    <span className="muted">{timeAgo(e.at)}</span>
                    <span className={e.level === "warn" ? "ev-warn" : e.level === "error" ? "ev-error" : undefined}>
                      {e.deviceId && names.get(e.deviceId) ? <strong>{names.get(e.deviceId)}: </strong> : null}
                      {e.message}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
      )}
    </ConsoleShell>
  );
}
