"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { tvAppOrigin } from "../../lib/cms-config";
import { dm, type Device } from "../../hooks/useDeviceManager";
import { pickRooms } from "../../lib/support";
import { Panel, Table } from "../gateway/kit";
import type { ClassOut } from "./types";

type RoomRow = { roomNumber: string; isActive: boolean; tvClassId: string | null };
type Override = { deviceId: string; tvClassId: string };
type Select = { roomNumbers: string[] };

const NOT_PUBLISHED = "Not published — these rooms show the default";

/** TV and IPTV → Room assignments: which class each room (and each individual TV) uses. */
export default function AssignmentsPanel({ token, canViewDevices }: { token: string; canViewDevices: boolean }) {
  const [rooms, setRooms] = useState<RoomRow[]>([]);
  const [overrides, setOverrides] = useState<Override[]>([]);
  const [classes, setClasses] = useState<ClassOut[]>([]);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [text, setText] = useState("");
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
    setText("");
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
  const picked = pickRooms(text, rooms.map((r) => r.roomNumber));
  const chosen = [...new Set([...picked.rooms, ...ticked])];

  const picker = (label: string, value: string, onChange: (v: string) => void, none: string) => (
    <select className="input" aria-label={label} value={value} disabled={busy} onChange={(e) => onChange(e.target.value)}>
      <option value="">{none}</option>
      {classes.map((c) => <option key={c.id} value={c.id}>{c.name}{c.published === null ? ` — ${NOT_PUBLISHED}` : ""}</option>)}
    </select>
  );

  return <>
    {msg && <p className={"notice " + (msg.ok ? "notice-ok" : "notice-error")} role={msg.ok ? "status" : "alert"}>{msg.text}</p>}
    <Panel title="Rooms" note="Tick rooms, or type them, then choose a class. A single TV can have its own class below.">
      <form className="cx-pad" onSubmit={(e) => { e.preventDefault(); assign({ roomNumbers: chosen }, chosen, chosen.length > 1); }}>
        <div className="form-grid">
          <label className="field"><span>Rooms</span><input className="input" value={text} placeholder="401-420, 512, 6*" onChange={(e) => setText(e.target.value)} /><small className="cx-hint">Numbers, ranges, or 6* for every room starting with 6. Ticked rooms are added.</small></label>
          <label className="field"><span>Class</span>{picker("Class to assign", target, setTarget, "Default")}{unpublished(classId) && <small className="cx-hint">{NOT_PUBLISHED}.</small>}</label>
        </div>
        {!!picked.unknown.length && <p className="notice notice-error" role="alert">No room matches {picked.unknown.join(", ")}.</p>}
        <div className="cx-actions"><span className="cx-grow" /><button className="btn btn-primary" disabled={busy || !chosen.length || !!picked.unknown.length}>{chosen.length ? `Set class for ${chosen.length} ${chosen.length === 1 ? "room" : "rooms"}` : "Set class"}</button></div>
      </form>
      <div className="cx-room cx-sub"><input className="input" type="search" aria-label="Find a room" placeholder="Find a room" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <label className="cx-tick"><input type="checkbox" checked={allShownTicked} onChange={() => setTicked(allShownTicked ? new Set() : new Set(shown.map((r) => r.roomNumber)))} /><span>Tick all shown</span></label></div>
      <Table head={["Tick", "Room", "Class", "Shows"]} empty="No rooms.">
        {shown.map((r) => <tr key={r.roomNumber} style={{ cursor: "default" }}><td><input type="checkbox" aria-label={`Tick room ${r.roomNumber}`} checked={ticked.has(r.roomNumber)} onChange={() => tick(r.roomNumber)} /></td>
          <td><strong>{r.roomNumber}</strong>{!r.isActive && <span className="muted"> · Not in use</span>}</td><td>{className(r.tvClassId)}</td><td><span className={"status " + (unpublished(r.tvClassId) ? "status-degraded" : "status-online")}>{unpublished(r.tvClassId) ? "The default, until this class is published" : "This class"}</span></td></tr>)}
      </Table>
    </Panel>
    <Panel title="Single TVs" note="Use this for a TV that differs from its room, such as one in a suite’s lounge.">
      {!canViewDevices && <p className="cx-hint cx-pad">The TV list needs device access. Classes already set are listed below.</p>}
      {manual && <label className="field cx-pad"><span>Copy this link by hand</span><input className="input" readOnly value={manual} onFocus={(e) => e.target.select()} /></label>}
      <Table head={["TV", "Room", "Class", ""]} empty={devices ? "No TVs added yet." : "No TV has its own class."}>
        {(devices ?? []).filter((d) => d.kind !== "cast-dongle").map((d) => <tr key={d.id} style={{ cursor: "default" }}><td><strong>{d.name}</strong></td><td>{d.roomNumber ?? <span className="muted">None. Set one under TVs.</span>}</td>
          <td>{picker(`Class for ${d.name}`, ovr(d.id) ?? "", (v) => setTv(d.id, v || null), "Same as its room")}</td><td><button type="button" className="btn btn-sm" aria-label={"Copy the link for " + d.name} onClick={() => copyLink(tvLink(d))}>Copy TV link</button></td></tr>)
          .concat(orphans.map((o) => <tr key={o.deviceId} style={{ cursor: "default" }}><td className="mono">{o.deviceId}</td><td>{devices ? "TV no longer listed" : "—"}</td><td>{className(o.tvClassId)}</td><td><button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => setTv(o.deviceId, null)}>Remove</button></td></tr>))}
      </Table>
    </Panel>
  </>;
}
