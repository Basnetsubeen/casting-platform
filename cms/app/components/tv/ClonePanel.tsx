"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { dm, type Device } from "../../hooks/useDeviceManager";
import { api } from "../../lib/api";
import { pickRooms } from "../../lib/support";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { Panel, Table, Tick } from "../gateway/kit";
import type { ClassOut } from "./types";

type Data = { rooms: { roomNumber: string; isActive: boolean; tvClassId: string | null }[]; overrides: { deviceId: string; tvClassId: string }[]; classes: ClassOut[]; devices: Device[] | null };

/** Copies what one room's TVs show to other rooms. */
export default function ClonePanel({ token }: { token: string }) {
  const seesDevices = useCmsAuth().can("devices.view");
  const [data, setData] = useState<Data>(), [from, setFrom] = useState(""), [text, setText] = useState(""), [single, setSingle] = useState(true);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const load = useCallback(async () => {
    try {
      const [assigned, classes, devices] = await Promise.all([api<Pick<Data, "rooms" | "overrides">>(token, "/api/tv/assignments"), api<ClassOut[]>(token, "/api/tv/classes"),
        seesDevices ? dm<Device[]>(token, "/devices").catch(() => null) : null]);
      setData({ ...assigned, classes, devices });
    } catch (e) { setMessage({ ok: false, text: (e as Error).message }); }
  }, [token, seesDevices]);
  useEffect(() => { void load(); }, [load]);
  if (!data) return <Panel title="Copy a room"><div className="empty">{message?.text ?? "Loading…"}</div></Panel>;

  const source = data.rooms.find((r) => r.roomNumber === from);
  const cls = source && data.classes.find((c) => source.tvClassId ? c.id === source.tvClassId : c.isDefault);
  const picked = pickRooms(text, data.rooms.map((r) => r.roomNumber)), targets = picked.rooms.filter((r) => r !== from);
  const own = data.overrides.filter((o) => targets.includes(data.devices?.find((d) => d.id === o.deviceId)?.roomNumber ?? ""));
  const nameOf = (id: string | null) => id ? data.classes.find((c) => c.id === id)?.name ?? "Unknown class" : "Default";
  async function copy() {
    if (!source || !confirm(`Give ${targets.length} ${targets.length === 1 ? "room" : "rooms"} the same setup as room ${from}?`)) return;
    setBusy(true); setMessage(undefined);
    try {
      const { updated } = await api<{ updated: number }>(token, "/api/tv/assignments/rooms", { method: "PUT", body: { select: { roomNumbers: targets }, tvClassId: source.tvClassId } });
      if (single) for (const o of own) await api(token, "/api/tv/assignments/tvs/" + encodeURIComponent(o.deviceId), { method: "PUT", body: { tvClassId: null } });
      setMessage({ ok: true, text: `${updated} ${updated === 1 ? "room now uses" : "rooms now use"} “${nameOf(source.tvClassId)}”.` });
      setText("");
    } catch (e) { setMessage({ ok: false, text: (e as Error).message + " Some rooms may have changed. Check Room assignments." }); }
    finally { await load(); setBusy(false); }
  }
  return <>
    {message && <p className={"notice " + (message.ok ? "notice-ok" : "notice-error")} role={message.ok ? "status" : "alert"}>{message.text}</p>}
    <Panel title="Copy a room" note={<>Rooms share the class, so a later change to it reaches all of them. To change them separately, duplicate the class under <Link href="/iptv/classes">Classes</Link> first.</>}>
      <div className="cx-pad"><div className="form-grid">
        <label className="field"><span>Copy from room</span><select className="input" value={from} onChange={(e) => setFrom(e.target.value)}><option value="">Choose a room</option>{data.rooms.map((r) => <option key={r.roomNumber} value={r.roomNumber}>{r.roomNumber} · {nameOf(r.tvClassId)}</option>)}</select>
          {cls && <small className="cx-hint">{cls.published ? "Shows “" + cls.name + "”." : "“" + cls.name + "” isn’t published yet, so these rooms would show the default."}</small>}</label>
        <label className="field"><span>To rooms</span><input className="input" value={text} placeholder="401-420, 512, 6*" onChange={(e) => setText(e.target.value)} /><small className="cx-hint">Numbers, ranges, or 6* for every room starting with 6.</small></label>
        {!!own.length && <Tick label={`Also replace the class set on ${own.length} single ${own.length === 1 ? "TV" : "TVs"} in these rooms`} checked={single} onChange={setSingle} />}</div>
        {!!picked.unknown.length && <p className="notice notice-error" role="alert">No room matches {picked.unknown.join(", ")}.</p>}
        <div className="cx-actions"><span className="cx-grow" /><button type="button" className="btn btn-primary" disabled={busy || !source || !targets.length || !!picked.unknown.length} onClick={copy}>{busy ? "Copying…" : targets.length ? `Copy to ${targets.length} ${targets.length === 1 ? "room" : "rooms"}` : "Copy"}</button></div></div>
      {!!targets.length && <Table head={["Room", "Now", "After"]} empty="">{targets.slice(0, 100).map((r) => <tr key={r} style={{ cursor: "default" }}><td>{r}</td><td>{nameOf(data.rooms.find((v) => v.roomNumber === r)!.tvClassId)}</td><td>{source ? nameOf(source.tvClassId) : "—"}</td></tr>)}</Table>}
      {targets.length > 100 && <p className="cx-hint cx-pad">And {targets.length - 100} more.</p>}
    </Panel>
    <Panel title="The TV maker’s own clone file"><p className="cx-pad">Picture, volume limits and menu locks live in a file from the TV maker. Load it by USB, or with the maker’s own tool. This server doesn’t send it to TVs. Note the approved file for each model under <Link href="/iptv/models">Models and firmware</Link>.</p></Panel>
  </>;
}
