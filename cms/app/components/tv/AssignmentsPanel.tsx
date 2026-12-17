"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { tvAppOrigin } from "../../lib/cms-config";
import { dm, type Device } from "../../hooks/useDeviceManager";
import { badge, type ClassOut } from "./types";

type RoomRow = { roomNumber: string; isActive: boolean; tvClassId: string | null };
type Override = { deviceId: string; tvClassId: string };
type Select = { roomNumbers: string[] } | { from: number; to: number } | { prefix: string };

const NOT_PUBLISHED = "Not published — these rooms show the default";

/** Console → TV assignments: which class each room (and each individual TV) uses. */
export default function AssignmentsPanel({ token, canViewDevices }: { token: string; canViewDevices: boolean }) {
  const [rooms, setRooms] = useState<RoomRow[]>([]);
  const [overrides, setOverrides] = useState<Override[]>([]);
  const [classes, setClasses] = useState<ClassOut[]>([]);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [prefix, setPrefix] = useState("");
  const [target, setTarget] = useState(""); // "" = Default
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [manual, setManual] = useState<string | null>(null); // link shown for hand-copying when the clipboard fails

  const load = useCallback(async (note?: string) => {
    try {
      const [a, c] = await Promise.all([
        api<{ rooms: RoomRow[]; overrides: Override[] }>(token, "/api/tv/assignments"),
        api<ClassOut[]>(token, "/api/tv/classes"),
      ]);
      // Device manager being down must not hide rooms and classes.
      let d: Device[] | null = null;
      let devErr = "";
      if (canViewDevices) {
        try { d = await dm<Device[]>(token, "/devices"); } catch (e) { devErr = `TV list unavailable: ${(e as Error).message}`; }
      }
      setRooms(a.rooms);
      setOverrides(a.overrides);
      setClasses(c);
      setDevices(d);
      setMsg(devErr ? { ok: false, text: devErr } : note ? { ok: true, text: note } : null);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }, [token, canViewDevices]);

  useEffect(() => { load(); }, [load]);

  const def = classes.find((c) => c.isDefault);
  const byId = (id: string | null) => classes.find((c) => c.id === id);
  const className = (id: string | null) => (id ? byId(id)?.name ?? "Unknown class" : `Default (${def?.name ?? "none"})`);
  const unpublished = (id: string | null) => !!byId(id) && byId(id)!.published === null;

  async function act(run: () => Promise<string | void>) {
    setBusy(true);
    setMsg(null);
    try {
      const note = await run();
      await load(note || undefined);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const classId = target || null;
  const assign = (select: Select, names: string[], confirmIt: boolean) => {
    const n = names.length;
    if (n === 0) return setMsg({ ok: false, text: "No rooms match" });
    const what = classId ? `"${className(classId)}"` : "the default class";
    if (confirmIt && !confirm(`Set ${n} ${n === 1 ? "room" : "rooms"} to ${what}?`)) return;
    return send(select);
  };
  const send = (select: Select) => act(async () => {
    const r = await api<{ updated: number }>(token, "/api/tv/assignments/rooms", { method: "PUT", body: { select, tvClassId: classId } });
    setTicked(new Set());
    return `${r.updated} ${r.updated === 1 ? "room" : "rooms"} set to ${className(classId)}.`;
  });
  const setTv = (deviceId: string, id: string | null) => act(async () => {
    await api(token, `/api/tv/assignments/tvs/${encodeURIComponent(deviceId)}`, { method: "PUT", body: { tvClassId: id } });
  });

  async function copyLink(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setManual(null);
      setMsg({ ok: true, text: "TV link copied." });
    } catch {
      setManual(link);
    }
  }
  const tvLink = (d: Device) => `${tvAppOrigin}/?view=tv${d.roomNumber ? `&room=${encodeURIComponent(d.roomNumber)}` : ""}&tv=${encodeURIComponent(d.id)}`;

  const shown = rooms.filter((r) => r.roomNumber.toLowerCase().includes(filter.trim().toLowerCase()));
  const tick = (n: string) => setTicked((s) => { const x = new Set(s); if (!x.delete(n)) x.add(n); return x; });
  const allShownTicked = shown.length > 0 && shown.every((r) => ticked.has(r.roomNumber));
  const ovr = (id: string) => overrides.find((o) => o.deviceId === id)?.tvClassId ?? null;
  const orphans = overrides.filter((o) => !devices || !devices.some((d) => d.id === o.deviceId));
  const fromN = Number(from), toN = Number(to);
  const rangeOk = /^\d{1,9}$/.test(from) && /^\d{1,9}$/.test(to) && fromN <= toN;
  const digits = (v: string) => v.slice(0, 9);
  const inRange = rooms.filter((r) => /^\d+$/.test(r.roomNumber) && Number(r.roomNumber) >= fromN && Number(r.roomNumber) <= toN).map((r) => r.roomNumber);
  const onFloor = rooms.filter((r) => r.roomNumber.startsWith(prefix.trim())).map((r) => r.roomNumber);

  const picker = (label: string, value: string, onChange: (v: string) => void, none: string) => (
    <select aria-label={label} value={value} disabled={busy} onChange={(e) => onChange(e.target.value)}>
      <option value="">{none}</option>
      {classes.map((c) => <option key={c.id} value={c.id}>{c.name}{c.published === null ? ` — ${NOT_PUBLISHED}` : ""}</option>)}
    </select>
  );

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div>
        <h2 style={{ marginTop: 0, marginBottom: 4 }}>TV assignments</h2>
        <p className="muted" style={{ margin: 0 }}>Choose which class each room&apos;s TVs use. A single TV can override its room.</p>
      </div>
      {msg && <p className={`notice ${msg.ok ? "notice-ok" : "notice-error"}`} role={msg.ok ? "status" : "alert"} style={{ margin: 0 }}>{msg.text}</p>}

      <section className="panel">
        <div className="panel-head"><h3 className="panel-title">Rooms</h3></div>
        <div style={{ padding: 12, display: "grid", gap: 12 }}>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "end" }}>
            <label style={{ display: "grid", gap: 2 }}>Set class…{" "}
              {picker("Class to assign", target, setTarget, "Default")}
            </label>
            <button type="button" className="btn btn-sm" disabled={busy || ticked.size === 0} onClick={() => assign({ roomNumbers: [...ticked] }, [...ticked], ticked.size > 1)}>Set class for {ticked.size} ticked {ticked.size === 1 ? "room" : "rooms"}</button>
          </div>
          {unpublished(classId) && <p className="muted" style={{ margin: 0, fontSize: 13 }}>{NOT_PUBLISHED}.</p>}
          <fieldset style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end", border: 0, padding: 0, margin: 0 }}>
            <legend style={{ fontWeight: 600, marginBottom: 4 }}>Select range</legend>
            <label>From <input inputMode="numeric" value={from} onChange={(e) => setFrom(digits(e.target.value))} style={{ width: 80 }} /></label>
            <label>To <input inputMode="numeric" value={to} onChange={(e) => setTo(digits(e.target.value))} style={{ width: 80 }} /></label>
            <button type="button" className="btn btn-sm" disabled={busy || !rangeOk} onClick={() => assign({ from: fromN, to: toN }, inRange, true)}>Set class for range</button>
          </fieldset>
          {(from || to) && !rangeOk && <p className="muted" style={{ margin: 0, fontSize: 13 }}>From must be a number no larger than To (up to 9 digits).</p>}
          <fieldset style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end", border: 0, padding: 0, margin: 0 }}>
            <legend style={{ fontWeight: 600, marginBottom: 4 }}>Select floor</legend>
            <label>Room number starts with <input value={prefix} onChange={(e) => setPrefix(e.target.value)} style={{ width: 80 }} /></label>
            <button type="button" className="btn btn-sm" disabled={busy || !prefix.trim()} onClick={() => assign({ prefix: prefix.trim() }, onFloor, true)}>Set class for floor</button>
          </fieldset>
          <label>Filter rooms <input value={filter} onChange={(e) => setFilter(e.target.value)} /></label>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th style={{ width: 32 }}><input type="checkbox" aria-label="Tick all shown rooms" checked={allShownTicked} onChange={() => setTicked(allShownTicked ? new Set() : new Set(shown.map((r) => r.roomNumber)))} /></th>
                <th style={{ textAlign: "left" }}>Room</th>
                <th style={{ textAlign: "left" }}>Class</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.roomNumber}>
                  <td><input type="checkbox" aria-label={`Tick room ${r.roomNumber}`} checked={ticked.has(r.roomNumber)} onChange={() => tick(r.roomNumber)} /></td>
                  <td>{r.roomNumber}{!r.isActive && <> <span style={badge}>Inactive</span></>}</td>
                  <td>{className(r.tvClassId)}{unpublished(r.tvClassId) && <> <span style={badge}>{NOT_PUBLISHED}</span></>}</td>
                </tr>
              ))}
              {shown.length === 0 && <tr><td colSpan={3} className="muted">No rooms.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h3 className="panel-title">TVs</h3></div>
        <div style={{ padding: 12, display: "grid", gap: 8 }}>
          {!canViewDevices && <p className="muted" style={{ margin: 0 }}>TV list needs device access. Per-TV classes already set are listed below.</p>}
          {(devices ?? []).map((d) => (
            <div key={d.id} style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
              <strong>{d.name}</strong>
              <span className="muted">{d.roomNumber ? `Room ${d.roomNumber}` : "No room"}</span>
              {picker(`Class for ${d.name}`, ovr(d.id) ?? "", (v) => setTv(d.id, v || null), "Use room's class")}
              <button type="button" className="btn btn-sm" onClick={() => copyLink(tvLink(d))}>Copy TV link</button>
              {!d.roomNumber && <span className="muted" style={{ fontSize: 13 }}>Set this TV&apos;s room in Devices for room-based content</span>}
            </div>
          ))}
          {manual && (
            <label>Copy this link by hand
              <input readOnly value={manual} onFocus={(e) => e.target.select()} style={{ width: "100%" }} />
            </label>
          )}
          {orphans.map((o) => (
            <div key={o.deviceId} style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
              <strong>{o.deviceId}</strong>
              {devices && <span className="muted">TV no longer registered</span>}
              <span>{className(o.tvClassId)}</span>
              <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => setTv(o.deviceId, null)}>Remove</button>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
