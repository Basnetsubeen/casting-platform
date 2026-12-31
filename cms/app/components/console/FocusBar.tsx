"use client";

import { useState } from "react";
import { Check, Search, X, type LucideIcon } from "lucide-react";

type Lens<T> = [label: string, icon: LucideIcon, matches: (row: T, index: number) => boolean, tone?: "risk" | "quiet" | "good"];

/** A lens narrows the view only. Preserve source positions for ordered policies and live counters. */
export function useFocusBar<T>(name: string, rows: T[], hint: string, describe: (row: T, index: number) => string, lenses: Lens<T>[], group?: [string, (row: T) => string | undefined]) {
  const [query, search] = useState("");
  const [choice, choose] = useState("");
  const [bucket, select] = useState("");
  const groups = group ? [...new Set(rows.map(group[1]).filter((v): v is string => !!v))].sort() : [];
  const lens = lenses.find(([label]) => label === choice);
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filtered = !!bucket || !!lens || !!terms.length;
  const visible = rows.map((row, index) => ({ row, index })).filter(({ row, index }) => {
    if (bucket && group && group[1](row) !== bucket) return false;
    if (lens && !lens[2](row, index)) return false;
    if (!terms.length) return true;
    const text = describe(row, index).toLowerCase();
    return terms.every(term => text.includes(term));
  });
  const clear = () => { search(""); choose(""); select(""); };
  const bar = <div className="wf-lens">
    <div className="wf-options" role="group" aria-label={name + " filters"}>
      {lenses.map(([label, Icon, match, tone]) => {
        const n = rows.filter(match).length, active = choice === label;
        return <button type="button" key={label} aria-pressed={active} data-tone={n ? tone : undefined}
          onClick={() => choose(active ? "" : label)}>
          <Icon size={18} aria-hidden /><span>{label}</span><b>{n.toLocaleString()}</b>
          {active && <Check size={15} aria-hidden />}
        </button>;
      })}
    </div>
    <div className="wf-find">
      <label><Search size={17} aria-hidden /><input type="search" aria-label={"Search " + name} placeholder={hint} value={query}
        onChange={e => search(e.target.value)} onKeyDown={e => { if (e.key === "Escape") clear(); }} /></label>
      {group && <select className="input" aria-label={group[0]} value={bucket} onChange={e => select(e.target.value)}>
        <option value="">All {group[0]}</option>
        {bucket && !groups.includes(bucket) && <option>{bucket}</option>}
        {groups.map(g => <option key={g}>{g}</option>)}
      </select>}
      <span role="status">{visible.length} of {rows.length} {name}</span>
      {filtered && <button type="button" className="btn btn-sm" onClick={clear}><X size={15} />Clear filters</button>}
    </div>
  </div>;
  return { visible, bar, filtered, clear };
}
