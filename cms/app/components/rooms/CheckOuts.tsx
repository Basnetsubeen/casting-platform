"use client";

import Link from "next/link";
import { useAct } from "../../hooks/useAct";
import { usePoll } from "../console/bits";
import { Panel, Table } from "../gateway/kit";
import Said from "../Said";
import { money, when } from "../wifi/shared";

type State = "asked" | "started" | "done" | "refused" | "unsent" | "unsure" | "late";
type Row = { id: string; room: string; askedAt: string; balanceCents: number; currency: string; state: State; message: string | null; handledBy: string | null; needsYou: boolean };
const SAY: Record<State, [text: string, tone: string]> = {
  asked: ["Asking the property system", ""], started: ["Under way", ""], done: ["Checked out", "status-online"], refused: ["Refused", "status-degraded"], unsent: ["Property system didn’t answer", "status-degraded"],
  unsure: ["Not confirmed", "status-offline"], late: ["Not finished", "status-offline"],
};

/** Rooms and devices → Orders and bills → Check-outs: guests who checked out on the TV, and those who need a hand. */
export default function CheckOuts() {
  const { act, busy, version, said } = useAct();
  const data = usePoll<{ mode: "off" | "view" | "checkout"; rows: Row[] }>("/api/ops/check-outs?v=" + version, 10_000);
  if (!data) return <section className="panel"><div className="empty" role={data === null ? "alert" : undefined}>{data === null ? "Check-outs can’t be read right now." : "Loading…"}</div></section>;
  const waiting = data.rows.filter((r) => r.needsYou);
  const table = (rows: Row[], empty: string, help: boolean) => <Table head={["Room", "Asked", "Bill", "Result", ...(help ? [""] : [])]} empty={empty}>{rows.map((r) => <tr key={r.id} style={{ cursor: "default" }}>
    <td><strong>{r.room}</strong></td><td>{when(r.askedAt)}</td><td className="cx-num">{money(r.balanceCents, r.currency)}</td>
    <td style={{ whiteSpace: "normal" }}><span className={"status " + SAY[r.state][1]}>{SAY[r.state][0]}</span>{r.state === "refused" && r.message && <span className="cx-hint"> The guest was told: {r.message}</span>}{r.handledBy && <span className="cx-hint"> Settled by {r.handledBy}</span>}</td>
    {help && <td><button type="button" className="btn btn-sm" disabled={busy} onClick={() => void act("POST", `/api/ops/check-outs/${r.id}/handled`, undefined, "Settled.")}>Settled</button></td>}</tr>)}</Table>;
  return <>
    <Said said={said} />
    {data.mode !== "checkout" && <p className="notice" role="status">{data.mode === "view" ? "Guests can see their bill on the TV, but not check out." : "Guests can’t see their bill on the TV."} Change it under <Link href="/system/pms">Property system</Link>.</p>}
    {waiting.length > 0 && <Panel title={`Needs you (${waiting.length})`} note="Look these rooms up in the property system. The guest was told to ask reception.">{table(waiting, "", true)}</Panel>}
    <Panel title="Last 7 days" note="A check-out counts as done when the property system says the guest has left.">{table(data.rows.filter((r) => !r.needsYou), "Nobody has checked out on the TV yet.", false)}</Panel>
  </>;
}
