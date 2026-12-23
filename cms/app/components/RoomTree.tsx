"use client";

import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import { byFloor } from "../lib/rooms";
import { propertyName } from "../lib/cms-config";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { KIND_LABEL, timeAgo, type Device } from "../hooks/useDeviceManager";
import { StatusLabel } from "./DevicesWorkspace";

type Room = { roomNumber: string; tablet: { lastSeen: string | null; model: string | null; system: string | null } | null };

/** This hotel, then floors, rooms and the devices in each room. */
export default function RoomTree({ token, devices, onOpen }: { token: string; devices: Device[]; onOpen: (id: string) => void }) {
  const seesTablets = useCmsAuth().can("guests.manage");
  const [rooms, setRooms] = useState<Room[]>([]);
  const [error, setError] = useState(false);
  const [q, setQ] = useState("");
  useEffect(() => {
    if (!seesTablets) return;
    const load = () => api<Room[]>(token, "/api/ops/tablets").then((r) => { setRooms(r); setError(false); }, () => setError(true));
    void load();
    const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
  }, [token, seesTablets]);

  const needle = q.trim().toLowerCase();
  const floors = useMemo(() => {
    const all = new Map<string, { number: string; tablet: Room["tablet"]; devices: Device[] }>();
    for (const r of rooms) all.set(r.roomNumber, { number: r.roomNumber, tablet: r.tablet?.lastSeen ? r.tablet : null, devices: [] });
    for (const d of devices) {
      const number = d.roomNumber ?? "No room";
      if (!all.has(number)) all.set(number, { number, tablet: null, devices: [] });
      all.get(number)!.devices.push(d);
    }
    const shown = [...all.values()].filter((r) => !needle || [r.number, ...r.devices.flatMap((d) => [d.name, d.brand, d.model, d.serial, d.mac])].some((v) => v?.toLowerCase().includes(needle)));
    return byFloor(shown, (r) => r.number);
  }, [rooms, devices, needle]);
  const trouble = (d: Device) => d.state.status === "offline" || d.state.status === "degraded";

  return (
    <section className="panel">
      <div className="toolbar">
        <strong>{propertyName}</strong>
        <label className="search"><input type="search" placeholder="Find a room or device" aria-label="Find a room or device" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      </div>
      {error && <p className="notice notice-error" style={{ margin: 16 }} role="alert">iPads can&apos;t be loaded right now. TVs are still shown.</p>}
      {floors.length === 0 && <div className="empty">{needle ? "Nothing matches." : "Rooms appear here once they have a device."}</div>}
      {floors.map((f) => {
        const faults = f.rooms.flatMap((r) => r.devices).filter(trouble).length;
        return (
          <details key={f.label} className="tree-floor" open={needle ? true : undefined}>
            <summary>{f.label} <span className="muted">{f.rooms.length} {f.rooms.length === 1 ? "room" : "rooms"}</span>{faults > 0 && <span className="ev-warn">{faults} need attention</span>}</summary>
            {f.rooms.map((r) => (
              <details key={r.number} className="tree-room" open={needle ? true : undefined}>
                <summary>{/^\d/.test(r.number) ? `Room ${r.number}` : r.number} <span className="muted">
                  {r.devices.length + (r.tablet ? 1 : 0) || "No"} {r.devices.length + (r.tablet ? 1 : 0) === 1 ? "device" : "devices"}</span>
                  {r.devices.some(trouble) && <span className="ev-warn">Needs attention</span>}
                </summary>
                <ul>
                  {r.devices.map((d) => (
                    <li key={d.id}><button type="button" onClick={() => onOpen(d.id)}>
                      <StatusLabel status={d.state.status} />
                      <span><strong>{d.name}</strong><span className="muted">{[KIND_LABEL[d.kind], d.brand, d.model, d.firmware && `firmware ${d.firmware}`].filter(Boolean).join(" · ")}</span></span>
                    </button></li>
                  ))}
                  {r.tablet && <li><div>
                    <StatusLabel status={Date.now() - Date.parse(r.tablet.lastSeen!) < 100_000 ? "online" : "offline"} />
                    <span><strong>Room iPad</strong><span className="muted">{[r.tablet.model, r.tablet.system, `last seen ${timeAgo(r.tablet.lastSeen)}`].filter(Boolean).join(" · ")}</span></span>
                  </div></li>}
                </ul>
              </details>
            ))}
          </details>
        );
      })}
    </section>
  );
}
