"use client";

import { Building2, SquareTerminal } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { appVersion, leaveRemote, propertyName, remote } from "../../lib/cms-config";
import { mayLeave } from "../../lib/leave";
import { allowed, find, hrefOf, pagesFor, type Page, type Product } from "../../lib/products";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import AccountMenu from "../AccountMenu";
import { Icon } from "../icons";
import NoAccess from "../NoAccess";
import { Navigation, PageIcon } from "./Navigation";
import Workflow, { tasks } from "./Workflow";
import Shortcuts from "./Shortcuts";
import Ask from "./Ask";
import { TOGGLE } from "./CommandLine";
import OperationsAssistant from "../OperationsAssistant";
import { LiveProvider } from "./Live";
import LookPanel from "./Look";
import { Bell, Services } from "./Top";

/** Says whose controller this is, on every page, so nobody changes the wrong hotel. */
function RemoteBar({ token }: { token: string | null }) {
  const [ended, setEnded] = useState(false);
  useEffect(() => { const end = () => setEnded(true); window.addEventListener("remote-ended", end); return () => window.removeEventListener("remote-ended", end); }, []);
  return <div className="cx-remote" role={ended ? "alert" : undefined}>
    <span>{ended ? <>The connection to <strong>{remote!.hotel}</strong> has ended.</> : <>You are managing <strong>{remote!.hotel}</strong> from the hub.</>}</span>
    {ended && <button type="button" className="btn btn-sm" onClick={() => leaveRemote(null, "/fleet/open?hotel=" + remote!.hotelId)}>Connect again</button>}
    <button type="button" className="btn btn-sm" onClick={() => { if (mayLeave()) leaveRemote(token); }}>Back to the hub</button></div>;
}
function Clock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  return now && <time className="cx-clock" dateTime={now.toISOString()}>{now.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</time>;
}

/** What a product's menu lists: single pages by name, and a labelled group as one entry whose pages are tabs. */
const entries = (p: Product): [string, Page[]][] => p.groups.flatMap((g): [string, Page[]][] => (g.label ? [[g.label, g.pages]] : g.pages.map((v) => [v.label, [v]])));

/** The frame around every console page: products on the left, the property and search on top. */
export default function Shell({ children }: { children: React.ReactNode }) {
  const { can, token, user } = useCmsAuth();
  const router = useRouter();
  const path = usePathname().replace(/\/$/, "") || "/";
  const [, product = "", id = ""] = path.split("/");
  const menu = useMemo(() => pagesFor(can), [can]);
  const destinations = useMemo(() => new Map(menu.flatMap(p =>
    p.groups.flatMap(g => g.pages.map(v => [hrefOf(p, v), v] as const)))), [menu]);
  const related = (tasks[product] ?? []).flatMap(href => {
    const page = destinations.get(href);
    return page && href !== path ? [{ href, label: page.label }] : [];
  });
  const selected = menu.find((p) => p.id === product);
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

  const scope = JSON.stringify([remote?.hotelId, user?.id]);
  const shortcuts = user && <Shortcuts key={scope} scope={scope} path={path} menu={menu} />;
  return <LiveProvider><div className="console" onClickCapture={(e) => {
    const link = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[href^="/"]');
    if (!link || link.target || e.metaKey || e.ctrlKey || e.shiftKey || mayLeave()) return;
    e.preventDefault();
    e.stopPropagation();
  }}>
    <a className="cx-skip" href="#content">Skip to content</a>
    {remote && <RemoteBar token={token} />}
    <header className="cx-top">
      <Link href="/" className="cx-brand"><Building2 size={26} aria-hidden /><span><strong>{propertyName}</strong><small>{remote ? "Managed from the hub" : "Controller " + appVersion}</small></span></Link>
      <Suspense><Ask /></Suspense>
      <Services />
      <div className="cx-meta">{can("system.view") && <OperationsAssistant/>}<Clock />{can("network.manage") && <button type="button" className="cl-open" aria-label="Command line" title="Command line (Ctrl+`)" onClick={() => window.dispatchEvent(new Event(TOGGLE))}><SquareTerminal size={20} aria-hidden /></button>}<Suspense><Bell watch={token && can("system.view") ? token : null} waiting={waiting} /></Suspense><AccountMenu /></div>
    </header>
    <div className="cx-body">
      <label className="cx-choose">Page
        <select value={path} onChange={(e) => { if (mayLeave()) router.push(e.target.value); }}>
          <option value="/">Overview</option>
          {menu.map((p) => <optgroup key={p.id} label={p.label}>{p.groups.flatMap((g) => g.pages.map((v) => <option key={v.id} value={hrefOf(p, v)}>{v.label}</option>))}</optgroup>)}
        </select></label>
      <Navigation name="Console" section={selected?.label} current={path} rail={<>
        <Link href="/" className="cx-product" aria-current={path === "/" ? "page" : undefined}><Icon name="overview" size={18} /><span>Overview</span></Link>
        {menu.map((p) => {
          const active = p.id === product, first = p.groups[0].pages[0];
          return <div key={p.id} data-open={active || undefined}>
            <Link href={hrefOf(p, first)} className="cx-product" aria-expanded={active}><Icon name={p.icon} size={18} /><span>{p.label}</span>{p.id === "review" && waiting > 0 && <b className="cx-count" aria-label={waiting + " waiting for you"}>{waiting}</b>}</Link>
          </div>;
        })}
      </>}>
        {selected && entries(selected).map(([label, pages]) => <li key={label}>
          <Link href={hrefOf(selected, pages[0])} aria-current={pages.some((v) => v.id === id) ? "page" : undefined}>
            <PageIcon label={label} />{label}
            {selected.id === "rooms" && pages[0].id === "wake-ups" && !!missed.length && <b aria-label={missed.length + " missed"}>{missed.length}</b>}
          </Link>
        </li>)}
      </Navigation>
      <main className="cx-main" id="content" tabIndex={-1}>
        {alarm && path !== "/rooms/emergency" && <div className="notice notice-error cx-alert" role="alert"><strong>{alarm === "drill" ? "A drill is on hotel screens." : "An emergency message is on hotel screens."}</strong> <Link href="/rooms/emergency">See rooms not reached</Link></div>}
        {!!missed.length && <div className="notice notice-error cx-alert" role="alert"><strong>Wake-up call not answered: {missed.map((r) => "Room " + r).join(", ")}. Call the room.</strong>
          {path !== "/rooms/wake-ups" && <Link className="btn btn-sm" href="/rooms/wake-ups">Open wake-up calls</Link>}</div>}
        {open ? <>{path === "/" && shortcuts}{here && <header className="cx-head op-page" data-product={product}>
          {shortcuts}
          <div className="cx-context"><Icon name={here.product.icon} size={21} />{here.product.label}</div>
          <h1>{here.group.label ?? (here.page.id ? here.page.label : here.product.label)}</h1>
          {tabs.length > 1 && <nav className="cx-tabs" aria-label={here.group.label}>{tabs.map((v) => <Link key={v.id} href={hrefOf(here.product, v)} aria-current={v.id === id ? "page" : undefined}>{v.label}</Link>)}</nav>}
          <p>{here.page.note}</p><Workflow key={path} links={related} /></header>}{children}</> : here ? <NoAccess /> : children}
      </main>
    </div>
    <Suspense><LookPanel /></Suspense>
  </div></LiveProvider>;
}
