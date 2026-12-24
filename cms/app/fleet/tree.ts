import { useEffect, useState } from "react";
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
