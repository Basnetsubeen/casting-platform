"use client";

import { useState } from "react";
import Drawer from "../Drawer";
import { Tick } from "../gateway/kit";
import { COUNTRIES } from "../../lib/countries";

/** Chooses countries to block. Used by a hotel and by the hub's standards. */
export default function CountryPicker({ value, close, done }: { value: string[]; close: () => void; done: (v: string[]) => void }) {
  const [picked, pick] = useState(value), [q, search] = useState(""), needle = q.trim().toLowerCase();
  // Those chosen before come first. The order stays still while ticking.
  const shown = [...COUNTRIES].sort((a, b) => Number(value.includes(b.id)) - Number(value.includes(a.id))).filter((c) => !needle || c.name.toLowerCase().includes(needle) || c.id.toLowerCase() === needle);
  return <Drawer title="Countries to block" onClose={close}><form onSubmit={(e) => { e.preventDefault(); done([...picked].sort()); }}>
    <p className="cx-hint">Nothing can come from or go to these countries. Large websites answer from many countries, so check that guests can still use the ones they need.</p>
    <input className="input" style={{ width: "100%", marginTop: 12 }} type="search" aria-label="Find a country" placeholder="Find a country" value={q} onChange={(e) => search(e.target.value)} />
    <fieldset className="cx-plain cx-picks"><legend className="cx-label">{picked.length ? `${picked.length} chosen` : "None chosen"}</legend>
      {shown.map((c) => <Tick key={c.id} label={c.name} checked={picked.includes(c.id)} onChange={(on) => pick(on ? [...picked, c.id] : picked.filter((x) => x !== c.id))} />)}</fieldset>
    <div className="cx-actions"><button type="button" className="btn" disabled={!picked.length} onClick={() => pick([])}>Clear all</button><span className="cx-grow" /><button type="button" className="btn" onClick={close}>Cancel</button><button className="btn btn-primary">Use these</button></div>
  </form></Drawer>;
}
