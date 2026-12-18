import { useState } from "react";
import { api } from "../lib/api";
import { DEVICE_KIND, type AllowedDevice } from "../components/wifi/AllowedDevicesPanel";
import type { SiteRight } from "../lib/permissions";

type Result = { state: string; outcome: string | null; data?: unknown };
type Guest = { id: string; device: string; plan: string; downKbps: number; upKbps: number; since: string; until: string; bytes: number };
type Code = { id: string; code: string; kind: string; plan: string; status: string; expiresAt: string | null; note: string | null; devicesOnline: number };
type Codes = { codes: Code[]; plans: { id: string; name: string }[] };

const mbps = (kbps: number) => (kbps / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 });
const size = (b: number) => b > 1e9 ? (b / 1e9).toFixed(1) + " GB" : (b / 1e6).toFixed(0) + " MB";
const when = (t: string | null) => t ? new Date(t).toLocaleString() : "—";
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Sends one action through the hub and waits for the hotel's answer (it checks in every few seconds). */
export function useRelay(token: string, hotel: string) {
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string }>();
  async function run(label: string, request: object): Promise<Result | undefined> {
    setBusy(label);
    setNote(undefined);
    const base = "/api/site/hotels/" + encodeURIComponent(hotel) + "/actions";
    try {
      const id = crypto.randomUUID();
      await api(token, base, { method: "POST", body: { id, request } });
      for (let i = 0; i < 100; i++) {
        await sleep(2000);
        const r = await api<Result>(token, base + "/" + id);
        if (r.state === "queued" || r.state === "claimed") continue;
        const ok = r.state === "completed";
        setNote({ ok, text: r.outcome ?? (ok ? "Done." : "No answer from the hotel. It may need an update.") });
        return r;
      }
      setNote({ ok: false, text: "No answer from the hotel yet." });
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }
  return { run, busy, note };
}

export function SiteWifi({ token, hotel, rights }: { token: string; hotel: string; rights: SiteRight[] }) {
  const relay = useRelay(token, hotel);
  const [guests, setGuests] = useState<Guest[]>();
  const [codes, setCodes] = useState<Codes>();
  const [made, setMade] = useState<{ code: string }[]>();
  const [shared, setShared] = useState(false);
  const [devices, setDevices] = useState<AllowedDevice[]>();
  const can = (r: SiteRight) => rights.includes(r);
  if (!can("site.guests.view") && !can("site.wifi.codes") && !can("site.network.allowlist")) return null;

  const loadGuests = async () => { const r = await relay.run("guests", { action: "guests.list" }); if (r?.data) setGuests(r.data as Guest[]); };
  const loadCodes = async () => { const r = await relay.run("codes", { action: "codes.list" }); if (r?.data) setCodes(r.data as Codes); };
  const busy = !!relay.busy;
  const devicesRun = async (label: string, request: object) => { const r = await relay.run(label, request); if (r?.state === "completed" && r.data) setDevices(r.data as AllowedDevice[]); return r; };

  return <section className="fl-panel fs-access" aria-label="Guest Wi-Fi" aria-busy={busy}>
    <h2>Guest Wi-Fi</h2>
    <p className="fl-note">Changes go through the hub to the hotel and usually take under 10 seconds.</p>
    <div className="fl-flex fs-row">
      {can("site.guests.view") && <button className="fl-btn" disabled={busy} onClick={loadGuests}>
        {relay.busy === "guests" ? "Asking the hotel…" : guests ? "Refresh guest devices" : "Show guest devices"}</button>}
      {can("site.wifi.codes") && <button className="fl-btn" disabled={busy} onClick={loadCodes}>
        {relay.busy === "codes" ? "Asking the hotel…" : codes ? "Refresh access codes" : "Show access codes"}</button>}
      {can("site.network.allowlist") && <button className="fl-btn" disabled={busy} onClick={() => devicesRun("devices", { action: "devices.list" })}>
        {relay.busy === "devices" ? "Asking the hotel…" : devices ? "Refresh allowed devices" : "Show printers, phones and scanners"}</button>}
      {busy && !["guests", "codes", "devices"].includes(relay.busy) && <span className="fl-note">Waiting for the hotel…</span>}
    </div>
    {relay.note && <p className={relay.note.ok ? "fl-note" : "fl-warning"} role="status">{relay.note.text}</p>}

    {guests && <div className="fl-scroll"><table>
      <thead><tr><th>Device</th><th>Plan</th><th>Speed (Mbps)</th><th>Used</th><th>Online until</th></tr></thead>
      <tbody>{guests.length ? guests.map(g => <tr key={g.id}>
        <td>{g.device}<small>Since {when(g.since)}</small></td>
        <td>{g.plan}</td>
        <td>{can("site.wifi.bandwidth")
          ? <form className="fs-speed" onSubmit={async e => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const kbps = (k: string) => Math.round(Number(f.get(k)) * 1000);
              const r = await relay.run("speed", { action: "guests.speed", session: g.id, downKbps: kbps("down"), upKbps: kbps("up") });
              if (r?.state === "completed") await loadGuests();
            }}>
              <label>Down <input name="down" type="number" min={0.1} max={10000} step={0.1} required defaultValue={g.downKbps / 1000} /></label>
              <label>Up <input name="up" type="number" min={0.1} max={10000} step={0.1} required defaultValue={g.upKbps / 1000} /></label>
              <button className="fl-btn" disabled={busy}>Set</button>
            </form>
          : <>{mbps(g.downKbps)} down · {mbps(g.upKbps)} up</>}</td>
        <td>{size(g.bytes)}</td>
        <td>{when(g.until)}</td>
      </tr>) : <tr><td colSpan={5}>No guest devices are online.</td></tr>}</tbody>
    </table><small>Only the last 4 characters of each device address leave the hotel. This list is gone after 10 minutes.</small></div>}

    {devices && <>
      <h3>Printers, phones and scanners</h3>
      <p className="fl-note">These go online on the guest network without the sign-in page.</p>
      <div className="fl-scroll"><table>
        <thead><tr><th>Name</th><th>Type</th><th>MAC address</th><th>IP address</th><th>Speed (Mbps)</th><th /></tr></thead>
        <tbody>{devices.length ? devices.map(d => <tr key={d.id}>
          <td>{d.name}</td><td>{DEVICE_KIND[d.kind] ?? d.kind}</td><td className="mono">{d.mac}</td>
          <td className="mono">{d.ip ?? "Whatever it leases"}</td><td>{mbps(d.downKbps)} down · {mbps(d.upKbps)} up</td>
          <td><button className="fl-btn" disabled={busy} onClick={() => {
            if (confirm("Remove " + d.name + "? It will need to sign in like a guest device.")) devicesRun("remove", { action: "devices.remove", device: d.id });
          }}>Remove</button></td>
        </tr>) : <tr><td colSpan={6}>No devices yet.</td></tr>}</tbody>
      </table></div>
      <form className="fl-editor" onSubmit={async e => {
        e.preventDefault();
        const form = e.currentTarget;
        const f = new FormData(form);
        const kbps = (k: string) => Math.round(Number(f.get(k)) * 1000);
        const r = await devicesRun("add", { action: "devices.add", device: {
          name: String(f.get("name")).trim(), kind: String(f.get("kind")), mac: String(f.get("mac")).trim(),
          ip: String(f.get("ip") || "").trim() || null, downKbps: kbps("down"), upKbps: kbps("up") } });
        if (r?.state === "completed") form.reset();
      }}>
        <label>Name <input name="name" required maxLength={60} placeholder="Lobby printer" /></label>
        <label>Type <select name="kind" defaultValue="PRINTER">{Object.entries(DEVICE_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>MAC address <input name="mac" required pattern="[0-9A-Fa-f]{2}([:\-][0-9A-Fa-f]{2}){5}" placeholder="aa:bb:cc:dd:ee:ff" /></label>
        <label>Fixed IP (optional) <input name="ip" placeholder="Blank follows its lease" /></label>
        <label>Download (Mbps) <input name="down" type="number" min={0.1} max={10000} step={0.1} defaultValue={10} required /></label>
        <label>Upload (Mbps) <input name="up" type="number" min={0.1} max={10000} step={0.1} defaultValue={10} required /></label>
        <button className="fl-btn fl-primary" disabled={busy}>Add device</button>
      </form>
    </>}

    {codes && <>
      <form className="fl-editor" onSubmit={async e => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const until = String(f.get("until") || "");
        const r = await relay.run("create", {
          action: "codes.create", kind: shared ? "SHARED" : "GUEST", planId: String(f.get("plan")),
          count: shared ? 1 : Number(f.get("count")),
          ...(until ? { validUntil: new Date(until).toISOString() } : {}),
          ...(String(f.get("note") || "").trim() ? { note: String(f.get("note")).trim() } : {}),
        });
        if (r?.state === "completed") { setMade(r.data as { code: string }[]); await loadCodes(); }
      }}>
        <label>Type
          <select value={shared ? "SHARED" : "GUEST"} onChange={e => setShared(e.target.value === "SHARED")}>
            <option value="GUEST">One guest each</option><option value="SHARED">Shared (event or group)</option>
          </select></label>
        <label>Plan
          <select name="plan" required>{codes.plans.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        {shared
          ? <label>Valid until <input name="until" type="datetime-local" required /></label>
          : <label>How many <input name="count" type="number" min={1} max={50} defaultValue={1} required /></label>}
        <label>Note <input name="note" maxLength={80} placeholder="Optional, for example a room or event" /></label>
        <button className="fl-btn fl-primary" disabled={busy || !codes.plans.length}>Create codes</button>
      </form>
      {made && <p className="fl-note" role="status">New: <strong className="mono">{made.map(c => c.code).join(", ")}</strong></p>}
      <div className="fl-scroll"><table>
        <thead><tr><th>Code</th><th>Plan</th><th>Status</th><th>Expires</th><th>Online</th><th /></tr></thead>
        <tbody>{codes.codes.length ? codes.codes.map(c => <tr key={c.id}>
          <td className="mono">{c.code}{c.note && <small>{c.note}</small>}</td>
          <td>{c.plan}<small>{c.kind === "SHARED" ? "Shared" : "One guest"}</small></td>
          <td>{c.status}</td>
          <td>{when(c.expiresAt)}</td>
          <td>{c.devicesOnline}</td>
          <td>{!["revoked", "expired"].includes(c.status) &&
            <button className="fl-btn" disabled={busy} onClick={async () => {
              if (!confirm("Revoke " + c.code + "? Devices using it go offline.")) return;
              const r = await relay.run("revoke", { action: "codes.revoke", code: c.id });
              if (r?.state === "completed") await loadCodes();
            }}>Revoke</button>}</td>
        </tr>) : <tr><td colSpan={6}>No access codes yet.</td></tr>}</tbody>
      </table></div>
    </>}
  </section>;
}
