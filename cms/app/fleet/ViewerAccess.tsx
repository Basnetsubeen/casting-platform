import { useEffect, useState } from "react";
import { ShieldCheck, X } from "lucide-react";
import { api } from "../lib/api";
import type { PublicUser } from "../lib/permissions";

import type { Site } from "./Directory";
type Choice = {
  mode: "" | "limited" | "all";
  brands: string[];
  regions: string[];
  groups: string[];
  sites: string[];
};

export function initialChoice(user?: PublicUser): Choice {
  const brands = user?.fleetBrands ?? [];
  const regions = user?.fleetRegions ?? [];
  const groups = user?.fleetGroups ?? [],
    sites = user?.fleetSites ?? [];
  return {
    mode:
      user?.role !== "VIEWER" && user?.role !== "IT_TECHNICIAN"
        ? ""
        : brands.length || regions.length || groups.length || sites.length
          ? "limited"
          : "all",
    brands,
    regions,
    groups,
    sites,
  };
}

export function accessLabel(user: PublicUser) {
  if (user.role === "ADMINISTRATOR") return "All hotels";
  if (user.role === "SITE_STAFF") return (user.fleetHotels?.length ?? 0) + " assigned · Site staff";
  if (user.role !== "VIEWER" && user.role !== "IT_TECHNICIAN") return "No fleet access";
  const { brands, regions, groups, sites } = initialChoice(user);
  return (
    [
      groups.length ? "Group · " + groups.join(", ") : "",
      sites.length ? "Sites · " + sites.join(", ") : "",
      brands.length ? "Brand · " + brands.join(", ") : "",
      regions.length ? "Region · " + regions.join(", ") : "",
    ]
      .filter(Boolean)
      .join(" / ") || "All hotels"
  );
}

export function accessBody(value: Choice) {
  return { fleetAccess: value.mode === "all" ? { mode: "all" } : value };
}

export function Picker({
  label,
  options,
  selected,
  change,
  display,
  max = 100,
}: {
  label: string;
  display?: Map<string, string>;
  options: string[];
  selected: string[];
  change: (next: string[]) => void;
  max?: number;
}) {
  const choices = options.filter((name) => !selected.includes(name));
  return (
    <div>
      <label className="field">
        <span>{label}s</span>
        <select
          className="input"
          value=""
          disabled={!choices.length || selected.length >= max}
          onChange={(e) => change([...selected, e.target.value])}
        >
          <option value="" disabled>
            {!options.length ? "None registered" : "Add " + label.toLowerCase()}
          </option>
          {choices.map((name) => (
            <option key={name} value={name}>
              {display?.get(name) ?? name}
            </option>
          ))}
        </select>
      </label>
      <div className="fa-tags">
        {selected.map((name) => (
          <button
            type="button"
            key={name}
            aria-label={"Remove " + label.toLowerCase() + " " + name}
            onClick={() => change(selected.filter((v) => v !== name))}
          >
            {display?.get(name) ?? name}
            <X size={14} aria-hidden />
          </button>
        ))}
      </div>
    </div>
  );
}

export function ViewerAccess({
  token,
  value,
  change,
}: {
  token: string;
  value: Choice;
  change: (next: Choice) => void;
}) {
  const [groups, setGroups] = useState<Site[]>();
  const [error, setError] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    setGroups(undefined);
    setError(false);
    api<{ rows: Site[] }>(token, "/api/fleet/hotels/portfolio/tree")
      .then(({ rows }) => {
        if (current) setGroups(rows);
      })
      .catch(() => {
        if (current) setError(true);
      });
    return () => {
      current = false;
    };
  }, [token, attempt]);

  const { brands, regions, groups: chains, sites, mode } = value;
  const empty = !brands.length && !regions.length && !chains.length && !sites.length;
  const matches = groups?.filter(
    (row) =>
      mode === "all" ||
      ((!brands.length || (row.brand !== null && brands.includes(row.brand))) &&
        (!regions.length || regions.includes(row.region)) &&
        (!chains.length || chains.includes(row.siteGroup)) &&
        (!sites.length || sites.includes(row.id))),
  ).length;
  return (
    <section className="fa-scope" aria-label="Site access">
      <label className="field">
        <span>Hotel access</span>
        <select
          className="input"
          required
          value={groups ? mode : ""}
          onChange={(e) => change({ ...value, mode: e.target.value as Choice["mode"] })}
        >
          <option value="" disabled>
            {groups ? "Choose access" : "Loading hotels…"}
          </option>
          {groups && <option value="limited">Limit by region, group, brand or site</option>}
          {groups && <option value="all">All hotels</option>}
        </select>
      </label>
      {error && (
        <div role="alert">
          Couldn’t load hotel access.{" "}
          <button type="button" className="fl-link" onClick={() => retry((n) => n + 1)}>
            Retry
          </button>
        </div>
      )}
      {groups && mode === "limited" && (
        <>
          <div className="fa-pickers">
            <Picker
              label="Region"
              options={[...new Set(groups.map((g) => g.region))].sort()}
              selected={regions}
              change={(regions) => change({ ...value, regions })}
            />
            <Picker
              label="Group"
              options={[...new Set(groups.map((g) => g.siteGroup))].sort()}
              selected={chains}
              change={(groups) => change({ ...value, groups })}
            />
            <Picker
              label="Brand"
              options={[...new Set(groups.flatMap((g) => (g.brand ? [g.brand] : [])))].sort()}
              selected={brands}
              change={(brands) => change({ ...value, brands })}
            />
            <Picker
              label="Site"
              options={groups.map((g) => g.id)}
              display={new Map(groups.map((g) => [g.id, g.name + " · " + g.id]))}
              selected={sites}
              change={(sites) => change({ ...value, sites })}
            />
          </div>
          <small>
            {empty
              ? "Choose a region, group, brand or site."
              : "Sites must match every selected level. Leave a level empty to include all values at that level."}
          </small>
        </>
      )}
      {groups && mode && (mode === "all" || !empty) && (
        <div className="fa-preview" role="status">
          <ShieldCheck aria-hidden size={21} />
          <div>
            <strong>
              {matches?.toLocaleString()} {matches === 1 ? "hotel" : "hotels"} · Read only
            </strong>
            <small>Access follows new sites and changes to their placement.</small>
          </div>
        </div>
      )}
    </section>
  );
}
