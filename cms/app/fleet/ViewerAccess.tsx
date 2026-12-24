import { useEffect, useState } from "react";
import { ShieldCheck, X } from "lucide-react";
import { api } from "../lib/api";
import type { PublicUser } from "../lib/permissions";

import { indexTree, type Tree } from "./tree";
type Choice = {
  /** "units" limits by parts of the organisation. "limited" is the older filter by name. */
  mode: "" | "units" | "limited" | "all";
  units: string[];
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
  const units = user?.fleetUnits ?? [];
  return {
    units,
    mode:
      user?.role !== "VIEWER" && user?.role !== "IT_TECHNICIAN"
        ? ""
        : units.length ? "units" : brands.length || regions.length || groups.length || sites.length
          ? "limited"
          : "all",
    brands,
    regions,
    groups,
    sites,
  };
}

/** `names` turns organisation parts into words. Without it they are only counted. */
export function accessLabel(user: PublicUser, names?: Map<string, string>) {
  if (user.role === "ADMINISTRATOR") return "All hotels";
  if (user.role === "SITE_STAFF") return "Site staff at " + (user.fleetHotels?.length ?? 0) + (user.fleetHotels?.length === 1 ? " hotel" : " hotels");
  if (user.role !== "VIEWER" && user.role !== "IT_TECHNICIAN") return "No fleet access";
  const { units, brands, regions, groups, sites } = initialChoice(user);
  if (units.length) return names ? units.map((id) => names.get(id) ?? "A removed part").join(", ") : units.length + " parts of the organisation";
  return [["Regions", regions], ["Clients", groups], ["Brands", brands], ["Hotels", sites]].filter(([, v]) => v.length)
    .map(([label, v]) => label + ": " + (v as string[]).join(", ")).join("; ") || "All hotels";
}

/** A limit with nothing chosen can't be saved. */
export const accessEmpty = ({ mode, units, brands, regions, groups, sites }: Choice) =>
  mode === "units" ? !units.length : mode === "limited" && !brands.length && !regions.length && !groups.length && !sites.length;

export function accessBody({ mode, units, ...names }: Choice) {
  return { fleetAccess: mode === "all" ? { mode } : mode === "units" ? { mode, units } : { mode, ...names } };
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
  const [tree, setTree] = useState<Tree>();
  const groups = tree?.rows, index = tree && indexTree(tree);
  const [error, setError] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    setTree(undefined);
    setError(false);
    api<Tree>(token, "/api/fleet/hotels/portfolio/tree")
      .then((found) => {
        if (current) setTree(found);
      })
      .catch(() => {
        if (current) setError(true);
      });
    return () => {
      current = false;
    };
  }, [token, attempt]);

  const { brands, regions, groups: chains, sites, mode } = value;
  const empty = accessEmpty(value);
  const matches = groups?.filter(
    (row) =>
      mode === "all" ||
      (mode === "units" ? index!.path(row.unitId).some((u) => value.units.includes(u.id)) :
      (!brands.length || (row.brand !== null && brands.includes(row.brand))) &&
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
          {groups && <option value="units">Parts of the organisation</option>}
          {groups && <option value="limited">Chosen hotels, or a name filter</option>}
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
      {index && mode === "units" && <>
        <Picker label="Part" options={index.places.map(([id]) => id)} display={new Map(index.places)} selected={value.units} change={(units) => change({ ...value, units })} />
        <small>{empty ? "Choose at least one region, client, brand or unit." : "Includes everything inside each part, now and later."}</small>
      </>}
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
              label="Client"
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
              label="Hotel"
              options={groups.map((g) => g.id)}
              display={new Map(groups.map((g) => [g.id, g.name + " (" + g.id + ")"]))}
              selected={sites}
              change={(sites) => change({ ...value, sites })}
            />
          </div>
          <small>
            {empty
              ? "Choose a hotel, region, client or brand."
              : "Hotels must match every list you use. Leave a list empty to allow all of it."}
          </small>
        </>
      )}
      {groups && mode && (mode === "all" || !empty) && (
        <div className="fa-preview" role="status">
          <ShieldCheck aria-hidden size={21} />
          <div>
            <strong>
              {matches?.toLocaleString()} {matches === 1 ? "hotel" : "hotels"}, read only
            </strong>
            <small>Access follows when hotels are added or moved.</small>
          </div>
        </div>
      )}
    </section>
  );
}
