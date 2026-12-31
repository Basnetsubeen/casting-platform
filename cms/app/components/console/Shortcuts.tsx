"use client";

import { Star } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { hrefOf, type Product } from "../../lib/products";
import { Icon } from "../icons";

/** Store route names only. Always derive destinations from the current permission-filtered menu. */
export default function Shortcuts({ scope, menu, path }: { scope: string; menu: Product[]; path: string }) {
  const key = "controller.pages." + scope;
  const [saved, setSaved] = useState<string[]>([]);
  const [warning, setWarning] = useState(false);
  useEffect(() => {
    function read() {
      try {
        const value = JSON.parse(localStorage.getItem(key) ?? "[]");
        if (Array.isArray(value)) setSaved(value.filter((v) => typeof v === "string"));
      } catch { setSaved([]); }
    }
    read();
    window.addEventListener("storage", read);
    return () => window.removeEventListener("storage", read);
  }, [key]);
  const items = menu.flatMap((p) => p.groups.flatMap((g) => g.pages.map((page) => ({
    href: hrefOf(p, page), icon: p.icon, label: page.id ? page.label : p.label,
    group: p.label,
  }))));
  const pins = saved.flatMap((url) => items.filter((item) => item.href === url));
  const active = saved.includes(path);
  function toggle() {
    const next = active ? saved.filter((p) => p !== path) : [path, ...saved];
    setSaved(next);
    try { localStorage.setItem(key, JSON.stringify(next)); setWarning(false); }
    catch { setWarning(true); }
  }
  if (path !== "/") return items.some((p) => p.href === path) ? <div className="op-pin">
    <button type="button" className="btn" onClick={toggle} aria-pressed={active} aria-label="Pin to overview">
      <Star aria-hidden size={16} fill={active ? "currentColor" : "none"} />{active ? "Pinned" : "Pin to overview"}
    </button>
    {warning && <small role="status">Browser storage unavailable.</small>}
  </div> : null;
  if (!pins.length) return null;
  return <nav className="op-pins" aria-label="Pinned pages">
    <strong><Star size={15} aria-hidden />Pinned</strong>
    {pins.map((p) => <Link href={p.href} key={p.href} aria-label={p.group + ", " + p.label}>
      <Icon name={p.icon} size={16} />{p.label}
    </Link>)}
  </nav>;
}
