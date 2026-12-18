"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import Drawer from "../Drawer";
import { Icon } from "../icons";
import { mbps, toKbps } from "./shared";

export type AllowedDevice = { id: string; name: string; kind: string; mac: string; ip: string | null; downKbps: number; upKbps: number };
export const DEVICE_KIND: Record<string, string> = { PRINTER: "Printer", PHONE: "VoIP phone", SCANNER: "Scanner", OTHER: "Other" };

/** Configuration → Guest Wi-Fi → Allowed devices: printers, phones and scanners that skip the sign-in page. */
export default function AllowedDevicesPanel() {
  const { token } = useCmsAuth();
  const [devices, setDevices] = useState<AllowedDevice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      setDevices(await api<AllowedDevice[]>(token, "/api/wifi/allowed-devices"));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  async function remove(d: AllowedDevice) {
    if (!token || !confirm(`Remove ${d.name}? It will need to sign in like a guest device.`)) return;
    try {
      await api(token, `/api/wifi/allowed-devices/${d.id}`, { method: "DELETE" });
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Allowed devices</h2>
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>Printers, VoIP phones and scanners on the guest network go online without the sign-in page.</div>
        </div>
        <button type="button" className="btn btn-primary btn-sm" style={{ whiteSpace: "nowrap" }} onClick={() => setAdding(true)}>
          <Icon name="plus" /> Add device
        </button>
      </div>
      {error && <p className="notice notice-error" style={{ margin: 16 }}>{error}</p>}
      <div className="table-wrap">
        <table className="dtable">
          <thead>
            <tr><th>Name</th><th>Type</th><th>MAC address</th><th>IP address</th><th>Speed</th><th aria-label="Actions" /></tr>
          </thead>
          <tbody>
            {(devices ?? []).map((d) => (
              <tr key={d.id}>
                <td style={{ fontWeight: 500 }}>{d.name}</td>
                <td>{DEVICE_KIND[d.kind] ?? d.kind}</td>
                <td className="mono">{d.mac}</td>
                <td className="mono">{d.ip ?? <span className="muted">Whatever it leases</span>}</td>
                <td className="mono">{mbps(d.downKbps)} / {mbps(d.upKbps)}</td>
                <td><button type="button" className="btn btn-sm" aria-label={`Remove ${d.name}`} onClick={() => remove(d)}>Remove</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {devices && devices.length === 0 && <div className="empty">No devices yet. Add a printer or phone by its MAC address, printed on its label or settings page.</div>}
        {!devices && !error && <div className="empty">Loading…</div>}
      </div>
      {adding && token && <AddDrawer token={token} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); load(); }} />}
    </section>
  );
}

function AddDrawer({ token, onClose, onSaved }: { token: string; onClose: () => void; onSaved: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await api(token, "/api/wifi/allowed-devices", { method: "POST", body: {
        name: String(f.get("name")), kind: String(f.get("kind")), mac: String(f.get("mac")),
        ip: String(f.get("ip") ?? "").trim() || null, downKbps: toKbps(String(f.get("down"))), upKbps: toKbps(String(f.get("up"))),
      } });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer title="Add device" onClose={onClose}>
      <form onSubmit={submit} style={{ display: "grid", gap: 16 }}>
        {error && <p className="notice notice-error" role="alert" style={{ margin: 0 }}>{error}</p>}
        <label className="field"><span>Name</span><input className="input" name="name" required maxLength={60} placeholder="Lobby printer" autoFocus /></label>
        <label className="field"><span>Type</span>
          <select className="select" name="kind" defaultValue="PRINTER">{Object.entries(DEVICE_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label className="field"><span>MAC address</span><input className="input mono" name="mac" required placeholder="aa:bb:cc:dd:ee:ff" /></label>
        <label className="field"><span>Fixed IP address (optional)</span><input className="input mono" name="ip" placeholder="Leave blank to follow the address it leases" /></label>
        <div className="form-grid">
          <label className="field"><span>Download (Mbps)</span><input className="input mono" name="down" type="number" required min={0.1} step={0.1} defaultValue={10} /></label>
          <label className="field"><span>Upload (Mbps)</span><input className="input mono" name="up" type="number" required min={0.1} step={0.1} defaultValue={10} /></label>
        </div>
        <span className="muted" style={{ fontSize: 13 }}>The device goes online within a minute of joining the guest network.</span>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="btn btn-sm" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? "Adding…" : "Add device"}</button>
        </div>
      </form>
    </Drawer>
  );
}
