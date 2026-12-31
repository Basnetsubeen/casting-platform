"use client";

import { Express } from "./Express";
import { useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import { Panel, Table } from "../gateway/kit";
import { money, when, type Charge } from "./shared";

const STATE: Record<Charge["state"], [tone: string, text: string]> = {
  WAITING: ["status-degraded", "Waiting to be sent"], SENDING: ["status-degraded", "Being sent"], POSTED: ["status-online", "On the bill"], REFUSED: ["status-offline", "Refused by the property system"],
  MANUAL: ["status-degraded", "Add it by hand"], UNSURE: ["status-offline", "Check the bill"], CANCELLED: ["", "Cancelled"],
};
const TODO: Charge["state"][] = ["MANUAL", "REFUSED", "UNSURE"];

/** Guest gateway → Room charges: Wi-Fi, room orders and films guests bought, and whether it reached their bill. */
export default function ChargesPanel() {
  const { token } = useCmsAuth();
  const [version, setVersion] = useState(0), [error, setError] = useState(""), [busy, setBusy] = useState(false), [find, setFind] = useState("");
  const charges = usePoll<Charge[]>("/api/wifi/charges?v=" + version, 15_000);
  const act = async (c: Charge, what: string, ask?: string) => {
    if (ask && !confirm(ask)) return;
    setBusy(true);
    try { await api(token!, `/api/wifi/charges/${c.id}/${what}`, { method: "POST" }); setError(""); } catch (e) { setError((e as Error).message); }
    setVersion((v) => v + 1);
    setBusy(false);
  };
  const row = (c: Charge, actions: boolean) => <tr key={c.id} style={{ cursor: "default" }}><td><strong>{c.roomNumber}</strong></td><td>{c.planName}<small className="cx-hint">{[c.areaName, c.promo && "promotion " + c.promo].filter(Boolean).join(", ")}</small></td>
    <td className="cx-num">{money(c.amountCents, c.currency)}</td><td>{when(c.createdAt)}</td><td style={{ whiteSpace: "normal" }}><span className={"status " + STATE[c.state][0]}>{STATE[c.state][1]}</span>{c.message && <small className="cx-hint">{c.message}</small>}{c.doneBy && <small className="cx-hint">By {c.doneBy}</small>}</td>
    {actions && <td><div className="cx-buttons">
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => act(c, "done")}>It’s on the bill</button>
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => act(c, "send", c.state === "UNSURE" ? `Send it again? Room ${c.roomNumber} is charged twice if the first one did arrive. Check the bill first.` : undefined)}>Send again</button>
      <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => act(c, "cancel", `Cancel this charge for room ${c.roomNumber}? The guest keeps what they bought.`)}>Cancel</button></div></td>}</tr>;
  const q = find.trim(), todo = charges?.filter((c) => TODO.includes(c.state)) ?? [], rest = charges?.filter((c) => !TODO.includes(c.state) && (!q || c.roomNumber === q)) ?? [];
  const waiting = charges === null ? "Can’t be read right now." : charges ? "" : "Loading…";
  return <>
    <Express />
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    <Panel title="Needs you" note="A charge is never sent twice by itself. When the property system doesn’t confirm one, check the guest’s bill and say what you found.">
      <Table head={["Room", "Item", "Amount", "When", "State", ""]} empty={waiting || "Nothing to do. Every charge has reached its bill."}>{todo.map((c) => row(c, true))}</Table></Panel>
    <Panel title="All charges" action={<input type="search" className="input" aria-label="Room number" placeholder="Room number" value={find} onChange={(e) => setFind(e.target.value)} />}>
      <Table head={["Room", "Item", "Amount", "When", "State"]} empty={waiting || (q ? "No charges for this room." : "Nothing bought yet.")}>{rest.slice(0, 200).map((c) => row(c, false))}</Table></Panel>
  </>;
}
