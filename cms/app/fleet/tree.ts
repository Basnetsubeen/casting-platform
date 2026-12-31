import { useEffect, useState } from "react";
import type { Knot, Shape } from "../components/scene/net";
import type { Client } from "./Dashboard";

export const KINDS = { REGION: "Region", CLIENT: "Client", BRAND: "Brand", GROUP: "Organisational unit" } as const;
export type Kind = keyof typeof KINDS;
/** One part of the organisation. Parts nest in any order. Only administrators get `accounts`. */
export type Unit = { id: string; parentId: string | null; name: string; kind: Kind; accounts?: number };
export type Site = { id: string; name: string; region: string; siteGroup: string; brand: string | null; unitId?: string | null };
export type Tree = { rows: Site[]; units: Unit[]; staff: boolean };

/** Undefined while loading, null when it could not be read. */
export function useTree(call: Client, revision: number, skip?: boolean) {
  const [tree, set] = useState<Tree | null>();
  useEffect(() => {
    if (skip) return;
    const ac = new AbortController();
    call("/portfolio/tree", undefined, ac.signal).then(
      (r) => !ac.signal.aborted && set(r as unknown as Tree),
      () => !ac.signal.aborted && set(null),
    );
    return () => ac.abort();
  }, [call, revision, skip]);
  return tree;
}

/** Lookups over one tree. Hotels without a known place sit at the top level. */
export function indexTree({ units, rows }: Pick<Tree, "units" | "rows">) {
  const byId = new Map(units.map((u) => [u.id, u]));
  const home = (id?: string | null) => (id && byId.has(id) ? id : null);
  const group = <T,>(items: T[], key: (v: T) => string | null) => {
    const m = new Map<string | null, T[]>();
    for (const v of items) m.set(key(v), [...(m.get(key(v)) ?? []), v]);
    return m;
  };
  const inside = group(units, (u) => home(u.parentId)), sites = group(rows, (r) => home(r.unitId));
  const path = (id?: string | null) => {
    const found: Unit[] = [];
    for (let u = byId.get(id ?? ""); u && found.length < 20; u = byId.get(u.parentId ?? "")) found.unshift(u);
    return found;
  };
  const counts = new Map<string, number>();
  for (const r of rows) for (const u of path(r.unitId)) counts.set(u.id, (counts.get(u.id) ?? 0) + 1);
  return {
    unit: (id?: string | null) => byId.get(id ?? ""),
    children: (id: string | null) => inside.get(id) ?? [],
    hotels: (id: string | null) => sites.get(id) ?? [],
    count: (id: string) => counts.get(id) ?? 0,
    path,
    /** Every place with its full path, for a list to choose from. */
    places: units.map((u) => [u.id, path(u.id).map((p) => p.name).join(" / ")] as const).sort((a, b) => a[1].localeCompare(b[1])),
  };
}
export type Index = ReturnType<typeof indexTree>;

/** "Generic" and "Unassigned" are what a hotel stores when it has no client or region. */
export const placeOf = (h: { region: string; siteGroup?: string; brand: string | null }) =>
  [h.region, h.siteGroup, h.brand].filter((v) => v && v !== "Generic" && v !== "Unassigned").join(" / ") || "Not placed";

export type HotelNow = { state: "silent" | "waiting" | "revoked" | "bad" | "warn" | "ok"; worst: string | null; score: number | null };
const HOTEL: Record<HotelNow["state"], [Knot["tone"], string]> = { ok: ["ok", "No large fault"], warn: ["warn", "Needs a look"], bad: ["bad", "Serious fault"], silent: ["bad", "Not reporting"], waiting: ["none", "No report yet"], revoked: ["none", "Key revoked"] };
const MOST = 150;
/** The organisation as a 3D tree. A part shows how its hotels are. Past `MOST` hotels only the ones in trouble are drawn; `left` counts the others. */
export function orgMap(index: Index, now: Map<string, HotelNow>): { shape: Shape[]; knots: Knot[]; left: number } {
  const shape: Shape[] = [], knots: Knot[] = [], inside = (id: string | null): Site[] => [...index.hotels(id), ...index.children(id).flatMap((u) => inside(u.id))];
  const every = inside(null), tone = (h: Site) => HOTEL[now.get(h.id)?.state as "ok"]?.[0] ?? "none", trouble = (h: Site) => tone(h) === "bad" || tone(h) === "warn";
  const drawn = new Set((every.length > MOST ? every.filter(trouble).slice(0, MOST) : every).map((h) => h.id));
  const add = (s: Shape, name: string, state: Knot["tone"], says: string[]) => { shape.push(s); knots.push({ key: s.key, name, tone: state, says, flow: null }); };
  const part = (key: string, parent: string | null, kind: string, name: string, word: string[], id: string | null) => {
    const own = inside(id), bad = own.filter(trouble).length;
    add({ key, parent, kind }, name, !own.length ? "none" : bad ? (own.every((h) => tone(h) === "bad") ? "bad" : "warn") : own.every((h) => tone(h) === "ok") ? "ok" : "none",
      [...word, own.length ? `${own.length.toLocaleString("en")} ${own.length === 1 ? "hotel" : "hotels"}${bad ? `, ${bad} ${bad === 1 ? "needs" : "need"} you` : ""}` : "No hotels"]);
    for (const u of index.children(id)) part("u:" + u.id, key, u.kind, u.name, [KINDS[u.kind]], u.id);
    for (const h of index.hotels(id)) if (drawn.has(h.id)) { const n = now.get(h.id); add({ key: "h:" + h.id, parent: key, kind: "hotel" }, h.name, tone(h), ["Hotel", n?.worst ?? HOTEL[n?.state as "ok"]?.[1] ?? "Not known", ...(n?.score != null ? ["Health " + n.score] : [])]); }
  };
  part("", null, "hub", "All hotels", [], null);
  return { shape, knots, left: every.length - drawn.size };
}
