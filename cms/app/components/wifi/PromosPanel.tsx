"use client";

import { useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import { Num, Panel, Table, Text, Tick } from "../gateway/kit";
import SaveDrawer from "./SaveDrawer";
import { when, type Area, type Promo } from "./shared";

/** Guest gateway → Promotions: codes that lower the price of a plan. */
export default function PromosPanel() {
  const { token, can } = useCmsAuth(), mine = can("network.manage");
  const [version, setVersion] = useState(0), [adding, setAdding] = useState(false), [error, setError] = useState("");
  const promos = usePoll<Promo[]>("/api/wifi/promos?v=" + version), areas = usePoll<Area[]>("/api/wifi/areas");
  const again = () => setVersion((v) => v + 1);
  const state = (p: Promo) => (Date.parse(p.validUntil) < Date.now() ? ["status-offline", "Ended"] : p.uses >= p.maxUses ? ["status-offline", "Used up"] : ["status-online", "Active"]);
  return <>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    <Panel title="Promotions" note="Guests type a promotion when they buy a plan with their room number." action={mine && <button type="button" className="btn btn-primary btn-sm" onClick={() => setAdding(true)}>Add a promotion</button>}>
      <Table head={["Code", "Discount", "Where", "Used", "Ends", "State", ""]} empty={promos === null ? "Can’t be read right now." : promos ? "No promotions yet." : "Loading…"}>
        {(promos ?? []).map((p) => { const [tone, text] = state(p); return <tr key={p.id} style={{ cursor: "default" }}><td><strong className="mono">{p.code}</strong></td><td>{p.percentOff === 100 ? "Free" : p.percentOff + "% off"}</td>
          <td>{p.areaIds.length ? p.areaIds.map((id) => areas?.find((a) => a.id === id)?.name ?? "A removed area").join(", ") : "Every area"}</td><td>{p.uses} of {p.maxUses}</td><td>{when(p.validUntil)}</td><td><span className={"status " + tone}>{text}</span></td>
          <td>{mine && <button type="button" className="btn btn-sm btn-danger" aria-label={"Delete " + p.code} onClick={async () => { if (confirm(`Delete ${p.code}? Guests who used it keep their plan.`)) try { await api(token!, "/api/wifi/promos/" + p.id, { method: "DELETE" }); setError(""); again(); } catch (e) { setError((e as Error).message); } }}>Delete</button>}</td></tr>; })}
      </Table>
    </Panel>
    {adding && token && <AddPromo token={token} areas={areas ?? []} onClose={() => setAdding(false)} onSaved={again} />}
  </>;
}

function AddPromo({ token, areas, onClose, onSaved }: { token: string; areas: Area[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: "", percentOff: 20, validUntil: "", maxUses: 100, areaIds: [] as string[] });
  return <SaveDrawer title="Add a promotion" action="Add promotion" onClose={onClose} save={async () => { await api(token, "/api/wifi/promos", { method: "POST", body: { ...f, validUntil: f.validUntil ? new Date(f.validUntil).toISOString() : undefined } }); onSaved(); }}>
    <div className="form-grid">
      <Text label="Code" value={f.code} mono placeholder="SPRING25" hint="4 to 20 letters and numbers" onChange={(code) => setF({ ...f, code: code.toUpperCase() })} />
      <Num label="Discount (%)" min={1} max={100} value={f.percentOff} onChange={(percentOff) => setF({ ...f, percentOff })} />
      <label className="field"><span>Ends</span><input className="input" type="datetime-local" required value={f.validUntil} onChange={(e) => setF({ ...f, validUntil: e.target.value })} /></label>
      <Num label="Times it can be used" min={1} max={100000} value={f.maxUses} onChange={(maxUses) => setF({ ...f, maxUses })} />
      {!!areas.length && <div className="span-2"><span className="cx-label">Only in these areas</span>{areas.map((a) => <Tick key={a.id} label={a.name} checked={f.areaIds.includes(a.id)} onChange={(on) => setF({ ...f, areaIds: on ? [...f.areaIds, a.id] : f.areaIds.filter((v) => v !== a.id) })} />)}
        <span className="cx-hint">Choose none to allow it everywhere.</span></div>}
    </div>
  </SaveDrawer>;
}
