"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { Open, Panel, Table } from "../gateway/kit";
import AutoShare from "./AutoShare";
import BusyHours from "./BusyHours";
import LimitDrawer from "./LimitDrawer";
import { bytes, mbps, when, type BusyWindow, type DeviceRule, type Plan } from "./shared";

const ruleText = (r: DeviceRule) => r.blocked ? "Blocked" : r.unlimited ? "No limits" : [r.downKbps && mbps(r.downKbps) + " down", r.upKbps && mbps(r.upKbps) + " up", r.dataMb && bytes(r.dataMb * 1e6)].filter(Boolean).join(", ") || "Name only";

/** Guest gateway → Limits: busy hours for everyone, and what single devices may do. */
export default function FairUsePanel() {
  const { token, can } = useCmsAuth();
  const [fair, setFair] = useState<{ busy: BusyWindow[]; standard: BusyWindow[] } | null>(null), [rules, setRules] = useState<DeviceRule[] | null>(null), [plans, setPlans] = useState<Plan[]>([]), [error, setError] = useState("");
  const [device, setDevice] = useState<DeviceRule | null>(null);
  const load = useCallback(async () => {
    if (!token) return;
    try {
      const [hours, list, all] = await Promise.all([api<NonNullable<typeof fair>>(token, "/api/wifi/fair-use"), api<DeviceRule[]>(token, "/api/wifi/device-rules"), api<Plan[]>(token, "/api/wifi/plans")]);
      setFair(hours); setRules(list); setPlans(all); setError("");
    } catch (e) { setError((e as Error).message); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);
  return <>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    {can("network.manage") && <AutoShare plans={plans} edit />}
    <BusyHours list={fair && fair.busy} above={fair?.standard.map((w) => ({ from: "Head office", w }))} plans={plans} note="Slow plans down when everyone is online, so one room can’t take the whole line."
      save={can("network.manage") ? async (busy) => { await api(token!, "/api/wifi/fair-use", { method: "PUT", body: { busy } }); await load(); } : undefined} />
    <Panel title="Single devices" note="Add one from Online now. A device whose limits end goes back to its plan.">
      <Table head={["Device", "Limits", "Until", "Set by"]} empty={rules ? "No device has its own limits." : "Loading…"}>
        {(rules ?? []).map((r) => <tr key={r.mac} onClick={() => setDevice(r)}><td><Open onClick={() => setDevice(r)}>{r.label || r.mac}</Open>{r.label && <small className="cx-hint mono">{r.mac}</small>}</td>
          <td><span className={r.blocked ? "status status-offline" : undefined}>{ruleText(r)}</span></td><td>{r.until ? when(r.until) : "Removed by hand"}</td><td>{r.updatedBy}</td></tr>)}
      </Table>
    </Panel>
    {device && <LimitDrawer macs={[device.mac]} name={device.label || device.mac} rule={device} onClose={() => setDevice(null)} onSaved={load} />}
  </>;
}
