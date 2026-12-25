"use client";

import { Check, CircleHelp, TriangleAlert, X } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import type { Found, State } from "../../lib/live";
import { mayLeave } from "../../lib/leave";
import { useCmsAuth } from "../../providers/CmsAuthProvider";

type Live = { /** Undefined is still loading, null couldn't be read. */ found: Found | null | undefined; refresh: () => void };
const Context = createContext<Live>({ found: undefined, refresh: () => undefined });
export const useLive = () => useContext(Context);

/** One reading of what is wrong and why, shared by the top bar, the home page and the side panel. */
export function LiveProvider({ children }: { children: React.ReactNode }) {
  const { token, can } = useCmsAuth(), on = !!token && (can("devices.view") || can("network.manage") || can("system.view"));
  const [found, setFound] = useState<Found | null>(), [turn, setTurn] = useState(0), refresh = useCallback(() => setTurn((n) => n + 1), []);
  useEffect(() => {
    if (!on || !token) return;
    let live = true;
    const load = () => { if (document.visibilityState !== "hidden") api<Found>(token, "/api/ops/investigate").then((f) => { if (live) setFound(f); }, () => { if (live) setFound(null); }); };
    load();
    const timer = setInterval(load, 15_000);
    document.addEventListener("visibilitychange", load);
    return () => { live = false; clearInterval(timer); document.removeEventListener("visibilitychange", load); };
  }, [on, token, turn]);
  return <Context.Provider value={useMemo(() => ({ found, refresh }), [found, refresh])}>{children}</Context.Provider>;
}

export type Look = { kind: "room" | "device" | "cause"; id: string };
/** The side panel is part of the address, so Back closes it and a link opens it. */
export function useLook(): [Look | null, (look: Look | null) => void] {
  const router = useRouter(), path = usePathname(), query = useSearchParams(), text = query.get("look"), cut = text?.indexOf(":") ?? -1;
  const kind = text?.slice(0, cut), look = cut > 0 && (kind === "room" || kind === "device" || kind === "cause") ? { kind, id: text!.slice(cut + 1) } as Look : null;
  return [look, (next) => {
    if (!mayLeave()) return;
    const q = new URLSearchParams(query);
    if (next) q.set("look", next.kind + ":" + next.id); else q.delete("look");
    router.push(path + (q.size ? "?" + q : ""), { scroll: false });
  }];
}

const ICON = { ok: Check, warn: TriangleAlert, bad: X, none: CircleHelp }, WORD = { ok: "Working", warn: "Needs attention", bad: "Problem", none: "Not known" };
/** A state as a shape and a colour, with its name for screen readers. */
export function Mark({ state, size = 13 }: { state: State; size?: number }) {
  const Shape = ICON[state];
  return <span className="mk" data-state={state} role="img" aria-label={WORD[state]}><Shape size={size} strokeWidth={2.6} aria-hidden /></span>;
}
