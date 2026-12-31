"use client";

import Link from "next/link";
import {ArrowUpRight as PortalArrow} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import Drawer from "../Drawer";
import { Icon } from "../icons";
import { bytes, duration, mbps, money, toKbps, type Plan, type PortalSettings } from "./shared";

/** Guest gateway → Plans: speed, device limit and length of each kind of access. */
export default function PlansPanel() {
  const { token } = useCmsAuth();
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [currency, setCurrency] = useState("USD");
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Plan | "new" | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const [list, settings] = await Promise.all([api<Plan[]>(token, "/api/wifi/plans"), api<PortalSettings>(token, "/api/wifi/portal")]);
      setPlans(list);
      setCurrency(settings.currency);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Plans</h2>
          <div className="cx-hint">Choose where each plan is offered under <Link className="btn btn-sm pp-areas" href="/gateway/areas">Service areas <PortalArrow size={15}/></Link>. A price goes on the guest’s room bill.</div>
        </div>
        <button type="button" className="btn btn-primary btn-sm" style={{ whiteSpace: "nowrap" }} onClick={() => setEditing("new")}>
          <Icon name="plus" /> Add plan
        </button>
      </div>
      {error && <p className="notice notice-error" style={{ margin: 16 }}>{error}</p>}
      <div className="table-wrap">
        <table className="dtable">
          <thead>
            <tr>
              <th>Name</th>
              <th>Price</th>
              <th>Download</th>
              <th>Upload</th>
              <th>Data</th>
              <th>Devices</th>
              <th>Length</th>
              <th>Status</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {(plans ?? []).map((p) => (
              <tr key={p.id} onClick={() => setEditing(p)}>
                <td style={{ fontWeight: 500 }}>
                  {p.name}
                  {p.isFreePlan && <span className="muted"> (the free plan)</span>}
                  {p.description && <small className="cx-hint">{p.description}</small>}
                </td>
                <td className="cx-num">{p.priceCents ? money(p.priceCents, currency) : "Free"}</td>
                <td className="mono">{mbps(p.downKbps)}</td>
                <td className="mono">{mbps(p.upKbps)}</td>
                <td>{p.dataMb ? <>{bytes(p.dataMb * 1e6)}<small className="cx-hint">{p.dataPer === "DAY" ? "a day" : "a stay"}</small></> : "No limit"}</td>
                <td className="mono">{p.maxDevices}</td>
                <td>{duration(p.durationMinutes)}</td>
                <td><span className={`status ${p.active ? "status-online" : "status-offline"}`}>{p.active ? "Active" : "Off"}</span></td>
                <td>
                  <button type="button" className="btn btn-sm" aria-label={`Edit ${p.name}`}
                    onClick={(event) => { event.stopPropagation(); setEditing(p); }}>
                    Edit
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {plans && plans.length === 0 && <div className="empty">No plans yet. Add one, then mark it as the free plan to let guests connect by accepting the terms.</div>}
        {!plans && !error && <div className="empty">Loading…</div>}
      </div>
      {editing && token && (
        <PlanDrawer
          key={editing === "new" ? "new" : editing.id}
          token={token}
          currency={currency}
          plan={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </section>
  );
}

function PlanDrawer({ token, currency, plan, onClose, onSaved }: { token: string; currency: string; plan: Plan | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(plan?.name ?? "");
  const [down, setDown] = useState(String((plan?.downKbps ?? 10000) / 1000));
  const [up, setUp] = useState(String((plan?.upKbps ?? 5000) / 1000));
  const [devices, setDevices] = useState(String(plan?.maxDevices ?? 3));
  const [hours, setHours] = useState(String((plan?.durationMinutes ?? 1440) / 60));
  const [price, setPrice] = useState(String((plan?.priceCents ?? 0) / 100));
  const [description, setDescription] = useState(plan?.description ?? "");
  const [gb, setGb] = useState(plan?.dataMb ? String(plan.dataMb / 1000) : "");
  const [per, setPer] = useState<"DAY" | "STAY">(plan?.dataPer ?? "DAY");
  const [slowDown, setSlowDown] = useState(String((plan?.slowDownKbps ?? 1000) / 1000));
  const [slowUp, setSlowUp] = useState(String((plan?.slowUpKbps ?? 1000) / 1000));
  const [isFreePlan, setFree] = useState(plan?.isFreePlan ?? false);
  const [active, setActive] = useState(plan?.active ?? true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body = {
      name,
      downKbps: toKbps(down),
      upKbps: toKbps(up),
      maxDevices: parseInt(devices, 10),
      durationMinutes: Math.round(parseFloat(hours) * 60),
      priceCents: Math.round(parseFloat(price || "0") * 100),
      description,
      dataMb: gb ? Math.round(parseFloat(gb) * 1000) : null,
      dataPer: per,
      slowDownKbps: toKbps(slowDown),
      slowUpKbps: toKbps(slowUp),
      isFreePlan,
      active,
    };
    try {
      await api(token, plan ? `/api/wifi/plans/${plan.id}` : "/api/wifi/plans", { method: plan ? "PATCH" : "POST", body });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer title={plan ? plan.name : "Add plan"} onClose={onClose}>
      <form onSubmit={submit} style={{ display: "grid", gap: 16 }}>
        {error && <p className="notice notice-error" role="alert" style={{ margin: 0 }}>{error}</p>}
        <label className="field">
          <span>Name</span>
          <input className="input" required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="Standard" autoFocus={!plan} />
        </label>
        <label className="field">
          <span>Short description (optional)</span>
          <input className="input" maxLength={160} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Video calls and streaming" />
        </label>
        <div className="form-grid">
          <label className="field span-2">
            <span>Price on the room bill ({currency})</span>
            <input className="input mono" type="number" required min={0} max={10000} step={0.01} value={price} onChange={(e) => setPrice(e.target.value)} />
            <small className="cx-hint">0 is free. Change the currency under <Link className="btn btn-sm pp-areas" href="/gateway/portals">Sign-in pages <PortalArrow size={15}/></Link>, on the hotel page.</small>
          </label>
          <label className="field">
            <span>Download (Mbps)</span>
            <input className="input mono" type="number" required min={0.1} step={0.1} value={down} onChange={(e) => setDown(e.target.value)} />
          </label>
          <label className="field">
            <span>Upload (Mbps)</span>
            <input className="input mono" type="number" required min={0.1} step={0.1} value={up} onChange={(e) => setUp(e.target.value)} />
          </label>
          <label className="field">
            <span>Devices per guest</span>
            <input className="input mono" type="number" required min={1} max={20} value={devices} onChange={(e) => setDevices(e.target.value)} />
          </label>
          <label className="field">
            <span>Length (hours)</span>
            <input className="input mono" type="number" required min={0.5} max={720} step={0.5} value={hours} onChange={(e) => setHours(e.target.value)} />
          </label>
          <label className="field">
            <span>Data at full speed (GB)</span>
            <input className="input mono" type="number" min={0.01} step={0.01} value={gb} onChange={(e) => setGb(e.target.value)} placeholder="No limit" />
          </label>
          <label className="field">
            <span>Counted</span>
            <select className="input" value={per} disabled={!gb} onChange={(e) => setPer(e.target.value as typeof per)}><option value="DAY">Each day</option><option value="STAY">For the whole stay</option></select>
          </label>
          {gb && <>
            <label className="field">
              <span>Then download (Mbps)</span>
              <input className="input mono" type="number" required min={0.1} step={0.1} value={slowDown} onChange={(e) => setSlowDown(e.target.value)} />
            </label>
            <label className="field">
              <span>Then upload (Mbps)</span>
              <input className="input mono" type="number" required min={0.1} step={0.1} value={slowUp} onChange={(e) => setSlowUp(e.target.value)} />
            </label>
            <small className="cx-hint span-2">Guests stay online, only slower. All devices on one code share the data.</small>
          </>}
        </div>
        <span className="muted" style={{ fontSize: 13 }}>Time starts when a guest first signs in.</span>
        <label className="toggle">
          <input type="checkbox" checked={isFreePlan} onChange={(e) => setFree(e.target.checked)} />
          <span>Free plan: guests get it by accepting the terms. Only one plan can be the free plan.</span>
        </label>
        <label className="toggle">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          <span>Active. Turning a plan off stops new sign-ins; guests already online keep their time.</span>
        </label>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="btn btn-sm" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? "Saving…" : plan ? "Save changes" : "Add plan"}</button>
        </div>
      </form>
    </Drawer>
  );
}
