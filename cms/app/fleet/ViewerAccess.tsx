import { useEffect, useState } from "react";
import { ShieldCheck, X } from "lucide-react";
import { api } from "../lib/api";
import type { PublicUser } from "../lib/permissions";

type Group = { brand: string | null; region: string; count: number };
type Choice = { mode: "" | "limited" | "all"; brands: string[]; regions: string[] };

export function initialChoice(user?: PublicUser): Choice {
  const brands = user?.fleetBrands ?? [];
  const regions = user?.fleetRegions ?? [];
  return { mode: user?.role !== "VIEWER" && user?.role !== "IT_TECHNICIAN" ? "" : brands.length || regions.length ? "limited" : "all", brands, regions };
}

export function accessLabel(user: PublicUser) {
  if (user.role === "ADMINISTRATOR") return "All hotels";
  if (user.role !== "VIEWER" && user.role !== "IT_TECHNICIAN") return "No fleet access";
  const { brands, regions } = initialChoice(user);
  return [brands.length ? "Brand · " + brands.join(", ") : "", regions.length ? "Region · " + regions.join(", ") : ""]
    .filter(Boolean).join(" / ") || "All hotels";
}

export function accessBody(value: Choice) {
  return { fleetAccess: value.mode === "all" ? { mode: "all" } : value };
}

function Picker({ label, options, selected, change }: {
  label: string; options: string[]; selected: string[]; change: (next: string[]) => void;
}) {
  const choices = options.filter(name => !selected.includes(name));
  return <div>
    <label className="field">
      <span>{label}s</span>
      <select className="input" value="" disabled={!choices.length || selected.length >= 100}
        onChange={e => change([...selected, e.target.value])}>
        <option value="" disabled>{!options.length ? "None registered" : "Add " + label.toLowerCase()}</option>
        {choices.map(name => <option key={name}>{name}</option>)}
      </select>
    </label>
    <div className="fa-tags">{selected.map(name =>
      <button type="button" key={name} aria-label={"Remove " + label.toLowerCase() + " " + name}
        onClick={() => change(selected.filter(v => v !== name))}>
        {name}<X size={14} aria-hidden />
      </button>
    )}</div>
  </div>;
}

export function ViewerAccess({ token, value, change }: {
  token: string; value: Choice; change: (next: Choice) => void;
}) {
  const [groups, setGroups] = useState<Group[]>();
  const [error, setError] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    setGroups(undefined);
    setError(false);
    api<Group[]>(token, "/api/fleet/access-options").then(rows => {
      if (current) setGroups(rows);
    }).catch(() => { if (current) setError(true); });
    return () => { current = false; };
  }, [token, attempt]);

  const { brands, regions, mode } = value;
  const empty = !brands.length && !regions.length;
  const matches = groups?.filter(row => mode === "all" || (
    (!brands.length || (row.brand !== null && brands.includes(row.brand))) &&
    (!regions.length || regions.includes(row.region))
  )).reduce((n, row) => n + row.count, 0);
  return <section className="fa-scope" aria-label="Viewer access">
    <label className="field">
      <span>Hotel access</span>
      <select className="input" required value={groups ? mode : ""}
        onChange={e => change({ ...value, mode: e.target.value as Choice["mode"] })}>
        <option value="" disabled>{groups ? "Choose access" : "Loading hotels…"}</option>
        {groups && <option value="limited">Limit by brand or region</option>}
        {groups && <option value="all">All hotels</option>}
      </select>
    </label>
    {error && <div role="alert">Couldn’t load hotel access. <button type="button" className="fl-link"
      onClick={() => retry(n => n + 1)}>Retry</button></div>}
    {groups && mode === "limited" && <>
      <div className="fa-pickers">
        <Picker label="Brand" options={[...new Set(groups.flatMap(g => g.brand ? [g.brand] : []))].sort()}
          selected={brands} change={brands => change({ ...value, brands })} />
        <Picker label="Region" options={[...new Set(groups.map(g => g.region))].sort()}
          selected={regions} change={regions => change({ ...value, regions })} />
      </div>
      <small>{empty ? "Choose at least one brand or region." :
        "An empty list includes all. When both lists have selections, a hotel must match both."}</small>
    </>}
    {groups && mode && (mode === "all" || !empty) &&
      <div className="fa-preview" role="status">
        <ShieldCheck aria-hidden size={21} />
        <div><strong>{matches?.toLocaleString()} {matches === 1 ? "hotel" : "hotels"} · Read only</strong>
          <small>Access follows new hotels and brand changes.</small></div>
      </div>}
  </section>;
}
