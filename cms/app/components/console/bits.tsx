"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import type { Device } from "../../hooks/useDeviceManager";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { Spark } from "../charts";
import { StatusLabel } from "../DevicesWorkspace";
import type { Place } from "../scene/View";
import { Panel, Table } from "../gateway/kit";

/** Reads an endpoint every `every` ms. Null means it couldn't be read, undefined that it hasn't been yet. */
export function usePoll<T>(path: string | null, every = 30_000) {
  const { token } = useCmsAuth();
  const [data, setData] = useState<T | null>();
  useEffect(() => {
    if (!token || !path) return;
    let on = true;
    const load = () => { api<T>(token, path).then((v) => on && setData(v), () => on && setData(null)); };
    const again = () => { if (document.visibilityState !== "hidden") load(); };
    load();
    const timer = setInterval(again, every);
    document.addEventListener("visibilitychange", again);
    return () => { on = false; clearInterval(timer); document.removeEventListener("visibilitychange", again); };
  }, [token, path, every]);
  return data;
}

export type Tone = "good" | "warn" | "bad";
/** One reading. `value` undefined is still loading, null couldn't be read. */
export function Tile({ icon, label, value, of, note, href, tone, day }: { icon?: React.ReactNode; label: string; value: number | string | null | undefined; of?: number; note?: string; href: string; tone?: Tone; /** Its last 24 hours. */ day?: (number | null)[] }) {
  return <Link className="kpi" href={href} data-tone={value == null ? undefined : tone}><div className="kpi-label">{icon}{label}</div>
    <div className="kpi-value">{value ?? "—"}{of !== undefined && value != null && <span className="muted" style={{ fontSize: 16 }}> / {of}</span>}</div>
    <div className="kpi-note">{value === null ? "Can’t be read right now" : value === undefined ? "Loading…" : note}</div><Spark values={day} /></Link>;
}

export const inTrouble = (d: Device) => d.state.status === "degraded" || d.state.status === "offline";
export function Trouble({ devices, loaded, error, more }: { devices: Device[]; loaded: boolean; error: string | null; more: string }) {
  const bad = devices.filter(inTrouble);
  return <Panel title="Needs attention" action={bad.length > 8 && <Link className="btn btn-sm" href={more}>See all {bad.length}</Link>}>
    {error ? <p className="notice notice-error cx-pad" role="alert">{error}</p> : <Table head={["Status", "Device", "Room", "Problem"]} empty={!loaded ? "Loading…" : !devices.length ? "None added yet." : devices.every((d) => d.state.status === "online") ? "Every device is online." : "No problems found. Some devices haven’t been checked yet."}>
      {bad.slice(0, 8).map((d) => <tr key={d.id} style={{ cursor: "default" }}><td><StatusLabel status={d.state.status} /></td><td><Link href={"/rooms/devices?device=" + encodeURIComponent(d.id)}>{d.name}</Link></td><td>{d.roomNumber ?? "—"}</td><td style={{ whiteSpace: "normal" }}>{d.state.checks.find((c) => c.ok === false)?.detail ?? "Doesn’t answer"}</td></tr>)}</Table>}
  </Panel>;
}

/** Where this hotel is and its weather, for the sky of the 3D hotel. A page that already knows it passes it in. */
export function usePlace(known?: Place | null): Place | null {
  const own = usePoll<{ place: Place | null }>(known === undefined ? "/api/local-info/place" : null, 600_000);
  return known === undefined ? own?.place ?? null : known;
}
