"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Activity, Antenna, Bell, BookOpen, Building2, Cable, ChartColumn, ChevronRight, ClipboardList,
  Cog, Contact, FileChartColumn, Gauge, Globe2, KeyRound, LayoutDashboard, LockKeyhole, Monitor,
  History, ListChecks, MapPin, Route, ScanLine, Server, ShieldAlert, Waypoints,
  Network, PanelLeftClose, PanelLeftOpen, PanelsTopLeft, Radio, Router, Settings2, ShieldCheck,
  TabletSmartphone, Tv, UploadCloud, Users, Wifi, Zap, type LucideIcon,
} from "lucide-react";

const glyphs: Record<string, LucideIcon> = {
  Hotels: Building2, "Monthly report": FileChartColumn, Devices: TabletSmartphone, Organisation: Network,
  Standards: ClipboardList, "Guest Wi-Fi": Wifi, "Guest experience": Contact, Security: ShieldCheck,
  "Active sessions": Monitor, "Sign-in & SSO": KeyRound, "Improvement lab": ListChecks, Gateways: Router, "Service quality": Gauge, Availability: Activity, "Alert rules": Bell, Automation: Zap,
  "Bulk publish": UploadCloud, "System updates": Cog, "Site access": LockKeyhole, "My VPN": KeyRound,
  Users, "Audit log": BookOpen, Overview: LayoutDashboard, "Interfaces and IPs": Cable,
  "Connected devices": TabletSmartphone, "Switches and access points": Router, "Spare device": Server,
  "Networks and VLANs": Network, DHCP: ListChecks, "TV multicast": Radio, "Static routes": Route,
  DNS: Globe2, "Guest test": Contact, "Test and capture": ScanLine, "Change history": History,
  "Apps and websites": Globe2, "Countries and search": MapPin, "SD-WAN": Waypoints, VPN: KeyRound,
  "Attacks on this server": ShieldAlert, "Log export": BookOpen, "NAT and port forwarding": Route,
  "Rooms by floor": Building2, "Room iPads": TabletSmartphone, "Room orders": ClipboardList,
  "Wake-up calls": Bell, "Guest requests": Contact, "Guests and rooms": Users, "Ready for guests": ListChecks,
  "Waiting for you": ClipboardList, "Automatic actions": Zap, "Known browsers": Monitor, Decisions: History,
  Live: Activity, "Quality and tests": Gauge, Chromecasts: Tv, "Paired guest devices": TabletSmartphone,
  "Meeting rooms": Building2, "Find Chromecasts": ScanLine, Rules: Settings2, "Casting page": PanelsTopLeft,
  "Line use and speed": Gauge, Traffic: ChartColumn, "Internet lines": Globe2, "Room board": PanelsTopLeft,
  "Guest devices": TabletSmartphone, TVs: Tv, Channels: Radio, Headend: Antenna, "Screen design": Monitor,
  "Guest content": BookOpen, Reports: FileChartColumn, Health: Activity, "Hotel settings": Settings2,
  "Users and access": Users, "Firewall policies": ShieldCheck, "Threat protection": LockKeyhole,
};

export function PageIcon({ label }: { label: string }) {
  const Glyph = glyphs[label] ?? ChevronRight;
  return <Glyph size={16} aria-hidden />;
}

/** Keep both columns scrollable, including on short laptop screens. */
export function Navigation({ name, section, rail, current, children }: {
  name: string; current: string; section?: string; rail: ReactNode; children: ReactNode;
}) {
  const [folded, fold] = useState<string>();
  const closed = !!section && folded === section;
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const active = nav.current?.querySelectorAll<HTMLElement>('[aria-current], [aria-expanded="true"]');
    active?.forEach((link) => {
      const box = link.closest(".cx-rail, .cx-pages");
      if (!box) return;
      const row = link.getBoundingClientRect(), pane = box.getBoundingClientRect();
      if (row.bottom > pane.bottom || row.top < pane.top) box.scrollTop += row.top - pane.top - 8;
    });
  }, [section, closed, current]);
  return <nav className="cx-nav" ref={nav} aria-label={name}>
    <div className="cx-rail">{rail}</div>
    {section && <div className="cx-pages" data-folded={closed || undefined}>
      <div className="cx-section">
        {!closed && <strong>{section}</strong>}
        <button type="button" aria-expanded={!closed} aria-controls="section-links"
          aria-label={(closed ? "Show " : "Hide ") + section + " pages"}
          onClick={() => fold(closed ? undefined : section)}>
          {closed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
        </button>
      </div>
      <ul hidden={closed} id="section-links">{children}</ul>
    </div>}
  </nav>;
}
