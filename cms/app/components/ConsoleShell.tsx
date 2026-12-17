"use client";

import { Building2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { appVersion, propertyName } from "../lib/cms-config";
import { canOpen, type Permission, type Workspace } from "../lib/permissions";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { MonitorNotice } from "./ServiceMonitor";
import AccountMenu from "./AccountMenu";
import { Icon, type IconName } from "./icons";
import NoAccess from "./NoAccess";

export type { Workspace };

const WORKSPACES: { id: Workspace; href: string; label: string; icon: IconName }[] = [
  { id: "overview", href: "/", label: "Overview", icon: "overview" },
  { id: "devices", href: "/devices", label: "Devices", icon: "devices" },
  { id: "operations", href: "/management", label: "Operations", icon: "operations" },
  { id: "content", href: "/admin", label: "Guest content", icon: "content" },
  { id: "configuration", href: "/config", label: "Configuration", icon: "configuration" },
];

export type NavItem = { id: string; label: string; icon: IconName; perm?: Permission | Permission[] };
export type NavGroup = { label?: string; items: NavItem[] };

function Clock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  if (!now) return null;
  return (
    <time className="console-clock" dateTime={now.toISOString()}>
      {now.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
    </time>
  );
}

/**
 * The frame every console page shares: property bar with workspace tabs, an optional grouped
 * section nav, and the work area. Workspaces are pages; sections inside one are local state.
 */
export default function ConsoleShell({
  workspace,
  nav,
  current,
  onSelect,
  children,
}: {
  workspace: Workspace;
  nav?: NavGroup[];
  current?: string;
  onSelect?: (id: string) => void;
  children: React.ReactNode;
}) {
  const { user, can, token } = useCmsAuth();
  const [missed, setMissed] = useState<string[]>([]);
  const watchWakeUps = !!token && can("guests.manage");
  // One poll feeds the banner and the nav badge on every console page; paused while the tab is hidden.
  useEffect(() => {
    if (!watchWakeUps || !token) return;
    let live = true;
    const load = () => {
      if (document.visibilityState === "hidden") return;
      api<{ missed: { room: string }[] }>(token, "/api/ops/wake-ups")
        .then(d => { if (live) setMissed(d.missed.map(r => r.room)); }).catch(() => {});
    };
    load();
    const timer = setInterval(load, 30_000);
    document.addEventListener("visibilitychange", load);
    return () => { live = false; clearInterval(timer); document.removeEventListener("visibilitychange", load); };
  }, [watchWakeUps, token]);
  const allowed = canOpen(user, workspace);
  const visibleNav = nav
    ?.map((g) => ({ ...g, items: g.items.filter((i) => !i.perm || [i.perm].flat().some(can)) }))
    .filter((g) => g.items.length > 0);
  const firstAllowed = visibleNav?.[0]?.items[0]?.id;
  const currentVisible = visibleNav?.some((g) => g.items.some((i) => i.id === current));

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [current]);

  // A section the role can't use is never shown: fall back to the first one it can.
  useEffect(() => {
    if (visibleNav && !currentVisible && firstAllowed) onSelect?.(firstAllowed);
  }, [visibleNav, currentVisible, firstAllowed, onSelect]);

  return (
    <div className="console">
      <header className="console-top">
        <div className="console-brand">
          <Building2 className="op-crest" size={36} aria-hidden="true" />
          <span className="console-property">{propertyName}</span>
          <span className="console-product">TV &amp; casting server</span>
        </div>
        <nav className="console-workspaces" aria-label="Workspaces">
          {WORKSPACES.filter((w) => canOpen(user, w.id)).map((w) => (
            <Link key={w.id} href={w.href} className="ws-tab" aria-current={w.id === workspace ? "page" : undefined}>
              <Icon name={w.icon} />
              <span>{w.label}</span>
            </Link>
          ))}
        </nav>
        <div className="console-meta">
          <Clock />
          <span className="console-version">v{appVersion}</span>
          <AccountMenu />
        </div>
      </header>
      <div className="console-body">
        {allowed && visibleNav && visibleNav.length > 0 && (
          <><label className="op-choose">Section
          <select value={current} onChange={e=>onSelect?.(e.target.value)}>
            {visibleNav.map((g,i)=><optgroup label={g.label||"Sections"} key={i}>{g.items.map(item=><option value={item.id} key={item.id}>{item.label}</option>)}</optgroup>)}
          </select></label>
          <aside className="sidenav">
            {visibleNav.map((group, gi) => (
              <div className="sidenav-group" key={group.label ?? gi}>
                {group.label && <div className="sidenav-label">{group.label}</div>}
                {group.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="sidenav-item"
                    aria-current={current === item.id ? "page" : undefined}
                    onClick={() => onSelect?.(item.id)}
                  >
                    <Icon name={item.icon} />
                    <span>{item.label}</span>
                    {item.id === "wake-up-calls" && missed.length > 0 &&
                      <span className="notice-error" style={{ marginLeft: "auto", padding: "0 8px", borderRadius: 99, fontWeight: 700 }}
                        aria-label={missed.length + " missed"}>{missed.length}</span>}
                  </button>
                ))}
              </div>
            ))}
          </aside></>
        )}
        <main className="console-main">
          {allowed && token && can("system.view") && <MonitorNotice token={token} here={current === "monitor"}
            visit={workspace === "operations" && onSelect ? () => onSelect("monitor") : undefined} />}
          {missed.length > 0 && <div className="notice notice-error" role="alert">
            <strong>Wake-up call not answered: {missed.map(r => "Room " + r).join(", ")} — call the room</strong>{" "}
            {onSelect && nav?.some(g => g.items.some(i => i.id === "wake-up-calls"))
              ? <button className="btn" onClick={() => onSelect("wake-up-calls")}>Open wake-up calls</button>
              : <Link className="btn" href="/management?section=wake-up-calls">Open wake-up calls</Link>}
          </div>}
          {allowed && (!visibleNav || currentVisible) ? children : allowed ? null : <NoAccess />}</main>
      </div>
    </div>
  );
}
