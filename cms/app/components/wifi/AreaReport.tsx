"use client";

import { useState } from "react";
import { usePoll } from "../console/bits";
import { Panel, Table } from "../gateway/kit";
import { money } from "./shared";

type Row = { id: string | null; name: string; signIns: number; devices: number; purchases: number; cents: number };
type Report = { currency: string; areas: (Row & { online: number })[]; plans: Row[]; attention: number };
const share = (n: number, all: number) => <div className="cx-share"><span>{n.toLocaleString()}</span><i style={{ width: (all ? (100 * n) / all : 0) + "%" }} aria-hidden /></div>;

/** Guest gateway → Areas and plans: where guests sign in, what they choose and what it earned. */
export default function AreaReport() {
  const [days, setDays] = useState(7), report = usePoll<Report>("/api/wifi/areas/report?days=" + days, 60_000);
  const most = (rows?: Row[]) => Math.max(0, ...(rows ?? []).map((r) => r.signIns)), empty = report === null ? "Can’t be read right now." : report ? "No sign-ins in this time." : "Loading…";
  const cells = (r: Row, all: number) => <><td>{share(r.signIns, all)}</td><td className="cx-num">{r.devices.toLocaleString()}</td><td className="cx-num">{r.purchases.toLocaleString()}</td><td className="cx-num">{money(r.cents, report!.currency)}</td></>;
  return <>
    <Panel title="By area" note="Income is the price guests agreed to. Cancelled and refused charges are left out." action={<select className="input" aria-label="Time" value={days} onChange={(e) => setDays(Number(e.target.value))}>{[1, 7, 30, 90].map((d) => <option key={d} value={d}>{d === 1 ? "Last 24 hours" : "Last " + d + " days"}</option>)}</select>}>
      <Table head={["Area", "Online now", "Sign-ins", "Devices", "Plans bought", "Income"]} empty={empty}>
        {(report?.areas ?? []).map((r) => <tr key={r.id ?? "rest"} style={{ cursor: "default" }}><td><strong>{r.name}</strong></td><td className="cx-num">{r.online}</td>{cells(r, most(report?.areas))}</tr>)}</Table></Panel>
    <Panel title="By plan"><Table head={["Plan", "Sign-ins", "Devices", "Bought", "Income"]} empty={empty}>
      {(report?.plans ?? []).map((r) => <tr key={r.id} style={{ cursor: "default" }}><td><strong>{r.name}</strong></td>{cells(r, most(report?.plans))}</tr>)}</Table></Panel>
  </>;
}
