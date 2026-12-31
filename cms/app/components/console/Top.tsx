"use client";

import { Bell as BellIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { LEVEL, services } from "../../lib/live";
import { useServiceAlerts } from "../ServiceMonitor";
import { Mark, useLive, useLook } from "./Live";

/** One light for each service. It replaces a row of tiles on every page. */
export function Services() {
  const { found } = useLive();
  if (found === undefined) return null;
  if (!found) return <p className="tp-none"><Mark state="none" /> Live state can’t be read</p>;
  return <ul className="tp-services" aria-label="Services">{services(found).map((s) => <li key={s.id}><Link href={s.href} aria-label={s.label + ": " + s.say}><span aria-hidden className="tp-reading"><b>{s.label}</b>{s.say}</span><Mark state={s.state} /><span>{s.label}</span></Link></li>)}</ul>;
}

/** What needs someone, from any page, without pushing the page down. */
export function Bell({ watch, waiting }: { /** Null when this person may not read service alerts. */ watch: string | null; waiting: number }) {
  const { found } = useLive(), [, look] = useLook(), [open, setOpen] = useState(false), ref = useRef<HTMLDivElement>(null), { count, offline } = useServiceAlerts(watch);
  const causes = found?.cases.filter((c) => c.level !== "low") ?? [], n = causes.length || (offline ? 1 : 0);
  useEffect(() => {
    if (!open) return;
    const out = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }, esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", out); document.addEventListener("focusin", out); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", out); document.removeEventListener("focusin", out); document.removeEventListener("keydown", esc); };
  }, [open]);
  return <div className="tp-bell" ref={ref}>
    <button type="button" aria-expanded={open} aria-label={n ? `${n} ${n === 1 ? "thing needs" : "things need"} attention` : "Nothing needs attention"} onClick={() => setOpen(!open)}><BellIcon size={19} aria-hidden />{n > 0 && <b data-bad={offline || causes.some((c) => LEVEL[c.level][1] === "bad") || undefined}>{n}</b>}</button>
    {open && <section className="tp-list" aria-label="Needs attention">
      {offline && <p className="tp-off" role="alert"><Mark state="bad" /> <span><strong>Live monitoring stopped.</strong> What you see may be old. <Link href="/system/monitor" onClick={() => setOpen(false)}>Open the service monitor</Link></span></p>}
      {causes.length ? <ul>{causes.slice(0, 7).map((c) => <li key={c.id}><button type="button" onClick={() => { setOpen(false); look({ kind: "cause", id: c.id }); }}><Mark state={LEVEL[c.level][1]} /><span>{c.title}</span>{c.explains > 1 && <small>{c.explains} problems</small>}</button></li>)}</ul> : !offline && <p className="cx-hint">Nothing needs attention.</p>}
      <footer>{waiting > 0 && <Link href="/review" onClick={() => setOpen(false)}>{waiting} waiting for your decision</Link>}{watch && <Link href="/system/monitor" onClick={() => setOpen(false)}>{count ? `${count} new service ${count === 1 ? "alert" : "alerts"}` : "Service monitor"}</Link>}</footer>
    </section>}
  </div>;
}
