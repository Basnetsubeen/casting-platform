"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import Drawer from "../Drawer";
import { Icon } from "../icons";
import { duration, mbps, toKbps, type Plan } from "./shared";

/** Configuration → Guest Wi-Fi → Plans: speed, device limit and length of each kind of access. */
export default function PlansPanel() {
  const { token } = useCmsAuth();
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Plan | "new" | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      setPlans(await api<Plan[]>(token, "/api/wifi/plans"));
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
          <h2 className="panel-title">Wi-Fi plans</h2>
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>Guests who accept the terms receive the free plan. Changes here apply to this hotel.</div>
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
              <th>Download</th>
              <th>Upload</th>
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
                  {p.isFreePlan && <span className="muted"> · free plan</span>}
                </td>
                <td className="mono">{mbps(p.downKbps)}</td>
                <td className="mono">{mbps(p.upKbps)}</td>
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

function PlanDrawer({ token, plan, onClose, onSaved }: { token: string; plan: Plan | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(plan?.name ?? "");
  const [down, setDown] = useState(String((plan?.downKbps ?? 10000) / 1000));
  const [up, setUp] = useState(String((plan?.upKbps ?? 5000) / 1000));
  const [devices, setDevices] = useState(String(plan?.maxDevices ?? 3));
  const [hours, setHours] = useState(String((plan?.durationMinutes ?? 1440) / 60));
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
        <div className="form-grid">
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
