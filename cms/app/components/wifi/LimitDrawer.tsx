"use client";

import { useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { Pick, Text, Tick } from "../gateway/kit";
import SaveDrawer from "./SaveDrawer";
import { toKbps, when, type DeviceRule } from "./shared";

const DAY = 86_400_000;
const FOR = { "1": "1 day", "7": "1 week", "30": "30 days", "": "Until someone removes it" } as const;
const num = (v: number | null | undefined, per: number) => (v == null ? "" : String(v / per));

/** Limits that stay with one device, or with many at once, when the guest signs in again. */
export default function LimitDrawer({ macs, name, rule, onClose, onSaved }: { macs: string[]; name: string; rule?: DeviceRule | null; onClose: () => void; onSaved: () => void }) {
  const { token } = useCmsAuth();
  const many = macs.length > 1;
  const [mode, setMode] = useState<"limit" | "unlimited" | "blocked">(rule?.blocked ? "blocked" : rule?.unlimited ? "unlimited" : "limit");
  const [label, setLabel] = useState(rule?.label ?? ""), [down, setDown] = useState(num(rule?.downKbps, 1000)), [up, setUp] = useState(num(rule?.upKbps, 1000)), [gb, setGb] = useState(num(rule?.dataMb, 1000)), [lasts, setLasts] = useState<keyof typeof FOR | "same">(rule ? (rule.until ? "same" : "") : "30");
  const choice = (v: typeof mode, title: string, text: string) => <label className="cx-tick span-2"><input type="radio" name="mode" checked={mode === v} onChange={() => setMode(v)} /><span>{title}<small className="cx-hint">{text}</small></span></label>;
  return <SaveDrawer title={"Limits for " + name} onClose={onClose}
    remove={rule ? { ask: `Remove the limits from ${name}? It goes back to its plan.`, run: async () => { await api(token!, "/api/wifi/device-rules/clear", { method: "POST", body: { macs } }); onSaved(); } } : undefined}
    save={async () => {
      const limits = mode === "limit";
      await api(token!, "/api/wifi/device-rules", { method: "POST", body: {
        macs, blocked: mode === "blocked", unlimited: mode === "unlimited", ...(many ? {} : { label }),
        downKbps: limits && down ? toKbps(down) : null, upKbps: limits && up ? toKbps(up) : null, dataMb: limits && gb ? Math.round(Number(gb) * 1000) : null,
        ...(lasts === "same" ? {} : { until: lasts ? new Date(Date.now() + Number(lasts) * DAY).toISOString() : null }),
      } });
      onSaved();
    }}>
    <div className="form-grid">
      {choice("limit", "Set its own limits", "They stay when the guest signs in again.")}
      {mode === "limit" && <>
        <label className="field"><span>Download (Mbps)</span><input className="input" type="number" min={0.1} step={0.1} value={down} placeholder="As the plan" onChange={(e) => setDown(e.target.value)} /></label>
        <label className="field"><span>Upload (Mbps)</span><input className="input" type="number" min={0.1} step={0.1} value={up} placeholder="As the plan" onChange={(e) => setUp(e.target.value)} /></label>
        <label className="field span-2"><span>Data before it slows down (GB)</span><input className="input" type="number" min={0.01} step={0.01} value={gb} placeholder="As the plan" onChange={(e) => setGb(e.target.value)} />
          <small className="cx-hint">Counted for {many ? "each device" : "this device"} alone, per day or stay as its plan does.</small></label>
      </>}
      {choice("unlimited", "Lift every limit", "No data allowance and no busy hours. It keeps its plan’s speed.")}
      {choice("blocked", "Block", "It is signed out and can’t sign in again.")}
      {!many && <Text label="Name for staff" wide value={label} placeholder="Bar till" hint="Leave out guests’ names." onChange={setLabel} />}
      <Pick label="Keep for" wide value={lasts} options={[...(rule?.until ? [["same", "As now, until " + when(rule.until)] as [string, string]] : []), ...(["1", "7", "30", ""] as const).filter(Boolean).map((k): [string, string] => [k, FOR[k]])]} none={FOR[""]} onChange={(v) => setLasts(v as typeof lasts)}
        hint="Many phones change their hardware address between stays, so a limit is only sure for the current one." />
    </div>
  </SaveDrawer>;
}
