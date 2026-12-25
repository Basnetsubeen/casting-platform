"use client";

import { Building2, Search } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api";
import { appVersion, propertyName } from "../../lib/cms-config";
import { mayLeave } from "../../lib/leave";
import { allowed, find, hrefOf, pagesFor, search, type Page, type Product } from "../../lib/products";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import AccountMenu from "../AccountMenu";
import { Icon } from "../icons";
import NoAccess from "../NoAccess";
import { MonitorNotice } from "../ServiceMonitor";

function Clock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  return now && <time className="cx-clock" dateTime={now.toISOString()}>{now.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</time>;
}

/** Finds a page by its name, or by the word people know it by. "/" jumps here. */
function Finder() {
  const { can } = useCmsAuth();
  const router = useRouter();
  const [text, setText] = useState(""), [at, setAt] = useState(0), [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const found = useMemo(() => search(text, can), [text, can]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || (e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const go = (href: string) => { if (!mayLeave()) return; setText(""); setOpen(false); input.current?.blur(); router.push(href); };
  const shown = open && !!text.trim();
  return <div className="cx-find">
    <Search size={16} aria-hidden />
    <input ref={input} type="search" role="combobox" aria-label="Find a page or setting" aria-expanded={shown} aria-controls="cx-found" aria-autocomplete="list"
      aria-activedescendant={shown && found[at] ? "cx-found-" + at : undefined} placeholder="Find a page or setting" value={text}
      onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onChange={(e) => { setText(e.target.value); setAt(0); setOpen(true); }}
      onKeyDown={(e) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt((n) => (n + (e.key === "ArrowDown" ? 1 : found.length - 1)) % Math.max(1, found.length)); }
        else if (e.key === "Enter" && found[at]) go(found[at].href);
        else if (e.key === "Escape") { setText(""); input.current?.blur(); }
      }} />
    <kbd aria-hidden>/</kbd>
    {shown && <ul id="cx-found" role="listbox" aria-label="Pages">
      {found.map((v, i) => <li key={v.href} id={"cx-found-" + i} role="option" aria-selected={i === at} onMouseDown={(e) => { e.preventDefault(); go(v.href); }} onMouseEnter={() => setAt(i)}><strong>{v.label}</strong><span>{v.where}</span></li>)}
      {!found.length && <li role="option" aria-selected={false} aria-disabled><span>No page matches.</span></li>}
    </ul>}
  </div>;
}

/** What a product's menu lists: single pages by name, and a labelled group as one entry whose pages are tabs. */
const entries = (p: Product): [string, Page[]][] => p.groups.flatMap((g): [string, Page[]][] => (g.label ? [[g.label, g.pages]] : g.pages.map((v) => [v.label, [v]])));

/** The frame around every console page: products on the left, the property and search on top. */
export default function Shell({ children }: { children: React.ReactNode }) {
  const { can, token } = useCmsAuth();
  const router = useRouter();
  const path = usePathname().replace(/\/$/, "") || "/";
  const [, product = "", id = ""] = path.split("/");
  const menu = useMemo(() => pagesFor(can), [can]);
  const here = find(product, id);
  const tabs = here?.group.label ? menu.find((p) => p.id === product)?.groups.find((g) => g.label === here.group.label)?.pages ?? [] : [];
  const open = path === "/" || (!!here && allowed(here.page, can));

  const [missed, setMissed] = useState<string[]>([]);
  const watch = !!token && can("guests.manage");
  // One poll feeds the notice and the menu badge on every page. It pauses while the tab is hidden.
  useEffect(() => {
    if (!watch || !token) return;
    let live = true;
    const load = () => {
      if (document.visibilityState === "hidden") return;
      api<{ missed: { room: string }[] }>(token, "/api/ops/wake-ups").then((d) => { if (live) setMissed(d.missed.map((r) => r.room)); }).catch(() => {});
    };
    load();
    const timer = setInterval(load, 30_000);
    document.addEventListener("visibilitychange", load);
    return () => { live = false; clearInterval(timer); document.removeEventListener("visibilitychange", load); };
  }, [watch, token]);
  // An emergency message must not be forgotten on the TVs, whichever page staff are on.
  const [alarm, setAlarm] = useState<"emergency" | "drill" | null>(null), sees = !!token && (can("guests.manage") || can("config.manage") || can("system.view"));
  useEffect(() => {
    if (!sees || !token) return;
    let live = true;
    const load = () => { if (document.visibilityState !== "hidden") api<{ active: { kind: "emergency" | "drill" } | null }>(token, "/api/ops/emergency?brief=1").then((d) => { if (live) setAlarm(d.active?.kind ?? null); }).catch(() => {}); };
    load();
    const timer = setInterval(load, 15_000);
    return () => { live = false; clearInterval(timer); };
  }, [sees, token]);
  const [waiting, setWaiting] = useState(0), decides = !!token && menu.some((p) => p.id === "review");
  useEffect(() => {
    if (!decides || !token) return;
    let live = true;
    const load = () => { if (document.visibilityState !== "hidden") api<{ waiting: number }>(token, "/api/ops/review?brief=1").then((d) => { if (live) setWaiting(d.waiting); }).catch(() => {}); };
    load();
    const timer = setInterval(load, 15_000);
    return () => { live = false; clearInterval(timer); };
  }, [decides, token, path]);
  useEffect(() => { window.scrollTo(0, 0); }, [path]);
  useEffect(() => { document.title = (here ? (here.page.id ? here.page.label + ", " : "") + here.product.label + ", " : "") + propertyName; }, [here]);

  return <div className="console" onClickCapture={(e) => {
    const link = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[href^="/"]');
    if (!link || link.target || e.metaKey || e.ctrlKey || e.shiftKey || mayLeave()) return;
    e.preventDefault();
    e.stopPropagation();
  }}>
    <a className="cx-skip" href="#content">Skip to content</a>
    <header className="cx-top">
      <Link href="/" className="cx-brand"><Building2 size={26} aria-hidden /><span><strong>{propertyName}</strong><small>Hotel controller</small></span></Link>
      <Finder />
      <div className="cx-meta"><Clock /><AccountMenu /></div>
    </header>
    <div className="cx-body">
      <label className="cx-choose">Page
        <select value={path} onChange={(e) => { if (mayLeave()) router.push(e.target.value); }}>
          <option value="/">Overview</option>
          {menu.map((p) => <optgroup key={p.id} label={p.label}>{p.groups.flatMap((g) => g.pages.map((v) => <option key={v.id} value={hrefOf(p, v)}>{v.label}</option>))}</optgroup>)}
        </select></label>
      <nav className="cx-nav" aria-label="Console">
        <Link href="/" className="cx-product" aria-current={path === "/" ? "page" : undefined}><Icon name="overview" size={18} /><span>Overview</span></Link>
        {menu.map((p) => {
          const active = p.id === product, first = p.groups[0].pages[0];
          return <div key={p.id} data-open={active || undefined}>
            <Link href={hrefOf(p, first)} className="cx-product" aria-expanded={active}><Icon name={p.icon} size={18} /><span>{p.label}</span>{p.id === "review" && waiting > 0 && <b className="cx-count" aria-label={waiting + " waiting for you"}>{waiting}</b>}</Link>
            {active && <ul className="cx-pages">{entries(p).map(([label, pages]) => <li key={label}>
              <Link href={hrefOf(p, pages[0])} aria-current={pages.some((v) => v.id === id) ? "page" : undefined}>{label}
                {p.id === "rooms" && pages[0].id === "wake-ups" && !!missed.length && <b aria-label={missed.length + " missed"}>{missed.length}</b>}</Link></li>)}</ul>}
          </div>;
        })}
        <small className="cx-version">Version {appVersion}</small>
      </nav>
      <main className="cx-main" id="content" tabIndex={-1}>
        {token && can("system.view") && <MonitorNotice token={token} here={path === "/system/monitor"} />}
        {alarm && path !== "/rooms/emergency" && <div className="notice notice-error cx-alert" role="alert"><strong>{alarm === "drill" ? "A drill is on hotel screens." : "An emergency message is on hotel screens."}</strong> <Link href="/rooms/emergency">See rooms not reached</Link></div>}
        {!!missed.length && <div className="notice notice-error cx-alert" role="alert"><strong>Wake-up call not answered: {missed.map((r) => "Room " + r).join(", ")}. Call the room.</strong>
          {path !== "/rooms/wake-ups" && <Link className="btn btn-sm" href="/rooms/wake-ups">Open wake-up calls</Link>}</div>}
        {open ? <>{here && <header className="cx-head">
          <h1>{here.group.label ?? (here.page.id ? here.page.label : here.product.label)}</h1>
          {tabs.length > 1 && <nav className="cx-tabs" aria-label={here.group.label}>{tabs.map((v) => <Link key={v.id} href={hrefOf(here.product, v)} aria-current={v.id === id ? "page" : undefined}>{v.label}</Link>)}</nav>}
          <p>{here.page.note}</p></header>}{children}</> : here ? <NoAccess /> : children}
      </main>
    </div>
  </div>;
}
