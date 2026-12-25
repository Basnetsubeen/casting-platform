"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { backendUrl } from "../../lib/cms-config";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import Drawer from "../Drawer";
import { Tick } from "../gateway/kit";
import { Icon } from "../icons";
import { printCards } from "./printCards";
import { STATUS_CLASS, STATUS_LABEL, bytes, mbps, toKbps, when, type Area, type CodeRow, type Plan } from "./shared";

async function print(token: string, codes: CodeRow[], plans: Plan[]) {
  // Public endpoint: front desk can't read the full portal settings, only what guests see.
  const info = (await fetch(`${backendUrl}/api/portal/config`).then((r) => r.json())) as { hotelName: string; networkName: string };
  const { name: join } = await api<{ name: string | null }>(token, "/api/wifi/join");
  printCards(codes, { ...info, join }, new Map(plans.map((p) => [p.id, p.durationMinutes])));
}

/** Guest gateway → Access codes: create, print, revoke and extend codes. */
export default function CodesPanel() {
  const { token } = useCmsAuth();
  const [codes, setCodes] = useState<CodeRow[] | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [areas, setAreas] = useState<Area[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<CodeRow | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const [c, p, a] = await Promise.all([api<CodeRow[]>(token, "/api/wifi/codes"), api<Plan[]>(token, "/api/wifi/plans"), api<Area[]>(token, "/api/wifi/areas")]);
      setAreas(a);
      setCodes(c);
      setPlans(p);
      setSelected((cur) => (cur ? c.find((x) => x.id === cur.id) ?? null : null));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  const needle = q.trim().toUpperCase();
  const shown = useMemo(
    () => (codes ?? []).filter((c) => !needle || c.code.includes(needle) || (c.note ?? "").toUpperCase().includes(needle)),
    [codes, needle],
  );

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Codes</h2>
          <div className="cx-hint">Guests type these on the sign-in page. A code can work everywhere, or only in the areas you choose.</div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <input className="input" style={{ width: 200 }} aria-label="Search codes" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
          <button type="button" className="btn btn-primary btn-sm" style={{ whiteSpace: "nowrap" }} disabled={plans.length === 0} onClick={() => setAdding(true)}>
            <Icon name="plus" /> Create codes
          </button>
        </div>
      </div>
      {error && <p className="notice notice-error" style={{ margin: 16 }}>{error}</p>}
      {codes && plans.length === 0 && <p className="notice" style={{ margin: 16 }}>No Wi-Fi plans yet. An IT technician adds them under Guest gateway, Plans.</p>}
      <div className="table-wrap">
        <table className="dtable">
          <thead>
            <tr>
              <th>Code</th>
              <th>Plan</th>
              <th>Works in</th>
              <th>Note</th>
              <th>Status</th>
              <th>Devices</th>
              <th>Ends</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((c) => (
              <tr key={c.id} onClick={() => setSelected(c)}>
                <td className="mono" style={{ fontWeight: 500, letterSpacing: "0.06em" }}>
                  {c.code}
                  {c.kind === "SHARED" && <span className="muted" style={{ letterSpacing: 0 }}> (shared)</span>}
                </td>
                <td>{c.planName}</td>
                <td>{areaNames(c, areas)}</td>
                <td className="muted">{c.note ?? ""}</td>
                <td><span className={`status ${STATUS_CLASS[c.status]}`}>{STATUS_LABEL[c.status]}</span></td>
                <td className="mono">{c.devicesOnline}</td>
                <td className="muted">{c.expiresAt ? when(c.expiresAt) : c.status === "unused" ? "starts at first use" : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {codes && shown.length === 0 && <div className="empty">{q ? "No codes match." : "No codes yet."}</div>}
        {!codes && !error && <div className="empty">Loading…</div>}
      </div>

      {adding && token && (
        <CreateDrawer
          token={token}
          areas={areas}
          plans={plans.filter((p) => p.active)}
          onClose={() => setAdding(false)}
          onCreated={(created) => {
            setAdding(false);
            load();
            if (created.length > 0 && window.confirm(`${created.length === 1 ? "Code" : `${created.length} codes`} created. Print ${created.length === 1 ? "it" : "them"} now?`)) {
              void print(token!, created.map((c) => ({ ...c, planName: "", status: "unused", expiresAt: null, devicesOnline: 0 })), plans);
            }
          }}
        />
      )}
      {selected && token && (
        <CodeDrawer key={selected.id} token={token} code={selected} areas={areas} plans={plans} onClose={() => setSelected(null)} onChanged={load} />
      )}
    </section>
  );
}

const areaNames = (c: CodeRow, areas: Area[]) => (c.areaIds.length ? c.areaIds.map((id) => areas.find((a) => a.id === id)?.name ?? "A removed area").join(", ") : "Every area");

function CreateDrawer({ token, areas, plans, onClose, onCreated }: { token: string; areas: Area[]; plans: Plan[]; onClose: () => void; onCreated: (c: CodeRow[]) => void }) {
  const [kind, setKind] = useState<"GUEST" | "SHARED">("GUEST");
  const [planId, setPlanId] = useState(plans[0]?.id ?? "");
  const [count, setCount] = useState("1");
  const [note, setNote] = useState("");
  const [text, setText] = useState("");
  const [areaIds, setAreaIds] = useState<string[]>([]);
  const [validFrom, setValidFrom] = useState("");
  const [validUntil, setValidUntil] = useState("");
  const [down, setDown] = useState("");
  const [up, setUp] = useState("");
  const [maxDevices, setMaxDevices] = useState("");
  const [maxUses, setMaxUses] = useState("");
  const [gb, setGb] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body: Record<string, unknown> = { kind, planId, count: kind === "GUEST" ? parseInt(count, 10) : 1 };
    if (areaIds.length) body.areaIds = areaIds;
    if (kind === "SHARED" && text.trim()) body.text = text.trim();
    if (note.trim()) body.note = note.trim();
    if (validFrom) body.validFrom = new Date(validFrom).toISOString();
    if (validUntil) body.validUntil = new Date(validUntil).toISOString();
    if (down) body.downKbps = toKbps(down);
    if (up) body.upKbps = toKbps(up);
    if (gb) body.dataMb = Math.round(parseFloat(gb) * 1000);
    if (kind === "SHARED" && maxUses) body.maxUses = parseInt(maxUses, 10);
    if (maxDevices) body.maxDevices = parseInt(maxDevices, 10);
    try {
      onCreated(await api<CodeRow[]>(token, "/api/wifi/codes", { method: "POST", body }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const plan = plans.find((p) => p.id === planId);

  return (
    <Drawer title="Create codes" onClose={onClose}>
      <form onSubmit={submit} style={{ display: "grid", gap: 16 }}>
        {error && <p className="notice notice-error" role="alert" style={{ margin: 0 }}>{error}</p>}
        <label className="field">
          <span>Kind</span>
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value as "GUEST" | "SHARED")}>
            <option value="GUEST">Guest codes: one per guest, time starts at first sign-in</option>
            <option value="SHARED">Shared code: for an event or meeting room, with fixed dates</option>
          </select>
        </label>
        <label className="field">
          <span>Plan</span>
          <select className="input" required value={planId} onChange={(e) => setPlanId(e.target.value)}>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>{p.name}, {mbps(p.downKbps)} down, {p.maxDevices} devices</option>
            ))}
          </select>
        </label>
        {kind === "GUEST" ? (
          <label className="field">
            <span>How many</span>
            <input className="input mono" type="number" required min={1} max={200} value={count} onChange={(e) => setCount(e.target.value)} />
          </label>
        ) : (
          <div className="form-grid">
            <label className="field span-2">
              <span>Your own code (optional)</span>
              <input className="input mono" minLength={6} maxLength={20} value={text} onChange={(e) => setText(e.target.value.toUpperCase())} placeholder="SUMMIT2027" />
              <small className="cx-hint">6 to 20 letters and numbers. Leave empty and one is made for you.</small>
            </label>
            <label className="field">
              <span>Starts</span>
              <input className="input" type="datetime-local" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
            </label>
            <label className="field">
              <span>Ends</span>
              <input className="input" type="datetime-local" required value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
            </label>
            <label className="field span-2">
              <span>Number of uses (optional)</span>
              <input className="input mono" type="number" min={1} max={100000} value={maxUses} onChange={(e) => setMaxUses(e.target.value)} placeholder="No limit" />
              <small className="cx-hint">Different devices that may ever use it. The device limit below is how many can be online at once.</small>
            </label>
          </div>
        )}
        {areas.length > 0 && (
          <fieldset className="cx-plain">
            <legend className="cx-label">Works only in</legend>
            {areas.map((a) => <Tick key={a.id} label={a.name} hint={a.methods.includes("code") ? undefined : "Guests here can’t type a code. Switch codes on under Service areas."} checked={areaIds.includes(a.id)} onChange={(on) => setAreaIds(on ? [...areaIds, a.id] : areaIds.filter((v) => v !== a.id))} />)}
            <span className="cx-hint">Choose none to let it work everywhere.</span>
          </fieldset>
        )}
        <label className="field">
          <span>Note (optional)</span>
          <input className="input" maxLength={80} value={note} onChange={(e) => setNote(e.target.value)} placeholder={kind === "SHARED" ? "Conference room B" : "Room 214"} />
          <span className="muted" style={{ fontSize: 13, fontWeight: 400 }}>For staff only. Don't enter guest names.</span>
        </label>
        <details>
          <summary className="muted" style={{ cursor: "pointer", fontSize: 14 }}>Different speed, data or device limit from the plan</summary>
          <div className="form-grid" style={{ marginTop: 12 }}>
            <label className="field">
              <span>Download (Mbps)</span>
              <input className="input mono" type="number" min={0.1} step={0.1} value={down} onChange={(e) => setDown(e.target.value)} placeholder={plan ? String(plan.downKbps / 1000) : ""} />
            </label>
            <label className="field">
              <span>Upload (Mbps)</span>
              <input className="input mono" type="number" min={0.1} step={0.1} value={up} onChange={(e) => setUp(e.target.value)} placeholder={plan ? String(plan.upKbps / 1000) : ""} />
            </label>
            <label className="field">
              <span>Devices</span>
              <input className="input mono" type="number" min={1} max={500} value={maxDevices} onChange={(e) => setMaxDevices(e.target.value)} placeholder={plan ? String(plan.maxDevices) : ""} />
            </label>
            <label className="field">
              <span>Data at full speed (GB)</span>
              <input className="input mono" type="number" min={0.01} step={0.01} value={gb} onChange={(e) => setGb(e.target.value)} placeholder={plan?.dataMb ? String(plan.dataMb / 1000) : "No limit"} />
            </label>
          </div>
        </details>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="btn btn-sm" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !planId}>{busy ? "Creating…" : "Create"}</button>
        </div>
      </form>
    </Drawer>
  );
}

function CodeDrawer({ token, code, areas, plans, onClose, onChanged }: { token: string; code: CodeRow; areas: Area[]; plans: Plan[]; onClose: () => void; onChanged: () => void }) {
  const [hours, setHours] = useState("24");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const canExtend = code.status !== "revoked" && (code.kind === "SHARED" || code.firstUsedAt);

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
      setMessage({ ok: true, text: label });
      onChanged();
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer title={code.code} onClose={onClose}>
      {message && <p className={`notice ${message.ok ? "notice-ok" : "notice-error"}`} role="status">{message.text}</p>}
      <dl className="facts" style={{ marginBottom: 24 }}>
        <dt>Status</dt>
        <dd>{STATUS_LABEL[code.status]}</dd>
        <dt>Kind</dt>
        <dd>{code.kind === "SHARED" ? "Shared" : "Guest"}</dd>
        <dt>Plan</dt>
        <dd>{code.planName}</dd>
        <dt>Works in</dt>
        <dd>{areaNames(code, areas)}</dd>
        {(code.downKbps || code.upKbps) && (
          <>
            <dt>Speed</dt>
            <dd>{code.downKbps ? mbps(code.downKbps) : "plan"} down, {code.upKbps ? mbps(code.upKbps) : "plan"} up</dd>
          </>
        )}
        {code.dataMb && (
          <>
            <dt>Data</dt>
            <dd>{bytes(code.dataMb * 1e6)} at full speed</dd>
          </>
        )}
        <dt>Devices online</dt>
        <dd>{code.devicesOnline}{code.maxDevices ? ` of ${code.maxDevices}` : ""}</dd>
        {code.maxUses && <><dt>Stops after</dt><dd>{code.maxUses === 1 ? "1 device" : `${code.maxUses} devices`}</dd></>}
        {code.validFrom && (
          <>
            <dt>Starts</dt>
            <dd>{when(code.validFrom)}</dd>
          </>
        )}
        <dt>First used</dt>
        <dd>{when(code.firstUsedAt)}</dd>
        <dt>Ends</dt>
        <dd>{code.expiresAt ? when(code.expiresAt) : "starts at first use"}</dd>
        {code.note && (
          <>
            <dt>Note</dt>
            <dd>{code.note}</dd>
          </>
        )}
        <dt>Created</dt>
        <dd>{when(code.createdAt)} by <span className="mono">{code.createdBy}</span></dd>
      </dl>

      <div style={{ display: "flex", gap: 8, marginBottom: 24 }}>
        <button type="button" className="btn btn-sm" onClick={() => void print(token!, [code], plans)}>Print card</button>
      </div>

      {canExtend && (
        <>
          <h3 style={{ margin: "0 0 12px", fontSize: 14, fontWeight: 600 }}>Add time</h3>
          <form
            style={{ display: "flex", gap: 8, alignItems: "flex-end", marginBottom: 32 }}
            onSubmit={(e) => {
              e.preventDefault();
              run("Time added.", () => api(token, `/api/wifi/codes/${code.id}/extend`, { method: "POST", body: { minutes: Math.round(parseFloat(hours) * 60) } }));
            }}
          >
            <label className="field" style={{ flex: 1 }}>
              <span>Hours</span>
              <input className="input mono" type="number" required min={1} max={720} value={hours} onChange={(e) => setHours(e.target.value)} />
            </label>
            <button type="submit" className="btn btn-sm" disabled={busy}>Add</button>
          </form>
        </>
      )}

      {code.status !== "revoked" && (
        <button
          type="button"
          className="btn btn-sm btn-danger"
          disabled={busy}
          onClick={() => {
            if (window.confirm(`Revoke ${code.code}? Devices using it go offline within a minute.`)) {
              run("Revoked.", () => api(token, `/api/wifi/codes/${code.id}/revoke`, { method: "POST" }));
            }
          }}
        >
          Revoke
        </button>
      )}
    </Drawer>
  );
}
