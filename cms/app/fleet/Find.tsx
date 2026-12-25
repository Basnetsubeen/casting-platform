import { ArrowRight, Building2, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../components/icons";
import { HASH, MENU } from "./FleetShell";
import { placeOf, type Tree } from "./tree";
import "../live.css";

/** Finds any hotel or page of the hub. "/" or ⌘K opens it. */
export function Find({ tree, allowed, show, home }: { tree: Tree | null | undefined; allowed: (page: string) => boolean; show: (hotel: string) => void; home: () => void }) {
  const [open, setOpen] = useState(false), [text, setText] = useState(""), [at, setAt] = useState(0), box = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey), slash = e.key === "/" && !e.metaKey && !e.ctrlKey && !(e.target as HTMLElement).closest("input, textarea, select, [contenteditable]");
      if (k || slash) { e.preventDefault(); setOpen(true); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => { if (open) box.current?.showModal(); else box.current?.close(); }, [open]);
  const close = () => { setOpen(false); setText(""); setAt(0); };
  const words = text.toLowerCase().split(/\s+/).filter(Boolean), hit = (s: string) => words.every((w) => s.toLowerCase().includes(w));
  const hotels = words.length ? (tree?.rows ?? []).filter((h) => hit([h.name, h.id, placeOf(h)].join(" "))).slice(0, 8).map((h) => ({ key: h.id, label: h.name, where: placeOf(h), icon: <Building2 size={16} aria-hidden />, run: () => show(h.id) })) : [];
  const pages = MENU.flatMap(([name, icon, list]) => list.filter((p) => allowed(p) && (!words.length || hit(name + " " + p))).map((p) => ({ key: "#" + p, label: p === "Hotels" ? "All hotels" : p, where: name, icon: words.length ? <ArrowRight size={16} aria-hidden /> : <Icon name={icon} size={16} />, run: () => { if (p === "Hotels") home(); else location.hash = HASH[p]; } })));
  const rows = [...hotels, ...pages].slice(0, 14), run = (i: number) => { const r = rows[i]; if (r) { close(); r.run(); } };
  return <>
    <button type="button" className="cx-find" aria-haspopup="dialog" onClick={() => setOpen(true)}><Search size={16} aria-hidden /><span>Find a hotel or page</span><kbd aria-hidden>⌘K</kbd></button>
    <dialog ref={box} className="ak" aria-label="Find" onClose={close} onClick={(e) => { if (e.target === box.current) close(); }}>
      {open && <div className="ak-box">
        <label className="ak-input"><Search size={18} aria-hidden /><input autoFocus type="text" role="combobox" aria-label="Find a hotel or page" aria-expanded={!!rows.length} aria-controls="fd-rows" aria-autocomplete="list" aria-activedescendant={rows[at] ? "fd-" + at : undefined} maxLength={100} placeholder="Hotel, region, brand or page" value={text}
          onChange={(e) => { setText(e.target.value); setAt(0); }} onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (rows.length) setAt((i) => (i + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length); }
            else if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); run(at); }
          }} /><kbd aria-hidden>Esc</kbd></label>
        <ul id="fd-rows" role="listbox" aria-label="Results">{rows.map((r, i) => <li key={r.key} id={"fd-" + i} role="option" aria-selected={i === at} onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setAt(i)} onClick={() => run(i)}>{r.icon}<strong>{r.label}</strong><span>{r.where}</span></li>)}
          {!rows.length && <li role="option" aria-selected={false} aria-disabled><span>Nothing matches.</span></li>}</ul>
      </div>}
    </dialog>
  </>;
}
