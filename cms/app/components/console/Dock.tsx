"use client";

import { Maximize2, Minimize2, Minus, SquareTerminal, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

const TOGGLE = "command-line";
/** Shows or hides the command line. In the hub, `hotel` opens it at that hotel. */
export const toggleCommandLine = (hotel?: string) => window.dispatchEvent(new CustomEvent(TOGGLE, { detail: hotel }));

export const CommandButton = () => <button type="button" className="cl-open" aria-label="Command line" title="Command line (Ctrl+`)" onClick={() => toggleCommandLine()}><SquareTerminal size={20} aria-hidden /></button>;

/** Where the command line's window is. Minimised, everything in it goes on. */
export function useDock(on: boolean, asked?: (hotel: string) => void) {
  const [open, setOpen] = useState(false), [small, setSmall] = useState(false), [big, setBig] = useState(false), back = useRef<HTMLElement | null>(null), ask = useRef(asked);
  useEffect(() => { ask.current = asked; });
  const minimise = useCallback(() => { setSmall(true); back.current?.focus(); }, []);
  const close = useCallback(() => { setOpen(false); setSmall(false); back.current?.focus(); }, []);
  useEffect(() => {
    if (!on) return;
    const toggle = (hotel?: string) => { if (open && !small && !hotel) return minimise(); back.current = document.activeElement as HTMLElement | null; setOpen(true); setSmall(false); if (hotel) ask.current?.(hotel); };
    const event = (e: Event) => toggle((e as CustomEvent<string | undefined>).detail), key = (e: KeyboardEvent) => { if (e.ctrlKey && e.code === "Backquote") { e.preventDefault(); toggle(); } };
    window.addEventListener(TOGGLE, event); window.addEventListener("keydown", key);
    return () => { window.removeEventListener(TOGGLE, event); window.removeEventListener("keydown", key); };
  }, [on, open, small, minimise]);
  return { open, small, big, setBig, minimise, close };
}

/** The window itself, docked under whichever page is open. */
export function Dock({ dock: { small, big, setBig, minimise }, head, closes, onClose, children }: { dock: ReturnType<typeof useDock>; head: ReactNode; closes: string; onClose: () => void; children: ReactNode }) {
  return <section id="cl" className="cl" data-big={big || undefined} hidden={small} aria-label="Command line">
    <header>{head}
      <button type="button" aria-label="Minimise" title="Minimise (Ctrl+`). Everything goes on" onClick={minimise}><Minus size={18} aria-hidden /></button>
      <button type="button" aria-label={big ? "Usual size" : "Full size"} title={big ? "Usual size" : "Full size"} onClick={() => setBig(!big)}>{big ? <Minimize2 size={16} aria-hidden /> : <Maximize2 size={16} aria-hidden />}</button>
      <button type="button" aria-label="Close" title={closes} onClick={onClose}><X size={18} aria-hidden /></button></header>
    {children}
  </section>;
}
