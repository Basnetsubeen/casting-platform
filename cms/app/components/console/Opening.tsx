"use client";

import { Printer } from "lucide-react";
import Link from "next/link";
import { propertyName } from "../../lib/cms-config";
import { Panel, Table } from "../gateway/kit";
import { usePoll } from "./bits";

type State = "good" | "part" | "bad" | "unknown" | "unused";
type Check = { id: string; area: string; name: string; state: State; now: string; fix: string; href: string };
type Data = { ready: boolean | null; say: string; todo: number; unknown: number; checks: Check[] };
const STATE: Record<State, [string, string]> = { bad: ["To finish", "status-offline"], unknown: ["Not checked", ""], part: ["Can be better", "status-degraded"], good: ["Done", "status-online"], unused: ["Not used", ""] };
const ORDER = Object.keys(STATE) as State[], still = { cursor: "default" } as const;

/** System → Ready to open. */
export default function Opening() {
  const r = usePoll<Data>("/api/ops/opening", 30_000);
  if (!r) return <section className="panel"><div className="empty">{r === null ? <p role="alert">The hotel can’t be checked right now.</p> : "Checking every part…"}</div></section>;
  const count = (s: State) => r.checks.filter((c) => c.state === s).length;
  return <div className="mr">
    <div className="mr-tools"><p className="cx-hint">Read from this server now. Print it when the hotel is handed over.</p>
      <button type="button" className="btn btn-primary" onClick={() => window.print()}><Printer size={16} aria-hidden /> Print or save as PDF</button></div>
    <header className="mr-head"><h2>{propertyName}: opening check</h2><p>{new Date().toLocaleDateString(undefined, { dateStyle: "long" })}</p></header>
    <Panel title={r.say} note={r.ready ? "Every check that matters was made and passed." : "Finish what stops the opening and check what isn’t known. The rest can wait."}>
      <div className="rt-top rt-one"><div className="rt-score"><div className="rt-bar" aria-hidden="true">{([["good", count("good")], ["part", count("part")], ["bad", count("bad")], ["unknown", count("unknown")]] as const).map(([k, n]) => !!n && <i key={k} data-is={k} style={{ flexGrow: n }} />)}</div>
        <small>{ORDER.filter(count).map((s) => `${STATE[s][0]}: ${count(s)}`).join(", ")}</small></div></div>
      <ul className="op-parts">{[...new Set(r.checks.map((c) => c.area))].map((a) => { const mine = r.checks.filter((c) => c.area === a && c.state !== "unused"), done = mine.filter((c) => c.state === "good").length;
        return !!mine.length && <li key={a}><span>{a}</span><div className="rt-bar" aria-hidden="true">{(["good", "part", "bad", "unknown"] as const).map((k) => { const n = mine.filter((c) => c.state === k).length; return !!n && <i key={k} data-is={k} style={{ flexGrow: n }} />; })}</div><small>{done} of {mine.length} done</small></li>; })}</ul>
    </Panel>
    {[...new Set(r.checks.map((c) => c.area))].map((a) => <Panel key={a} title={a}><Table head={["State", "Check", "Now", "What to do"]} empty="">
      {r.checks.filter((c) => c.area === a).sort((x, y) => ORDER.indexOf(x.state) - ORDER.indexOf(y.state)).map((c) => <tr key={c.id} style={still}>
        <td><span className={"status " + STATE[c.state][1]}>{STATE[c.state][0]}</span></td><td><Link href={c.href}>{c.name}</Link></td><td style={{ whiteSpace: "normal" }}>{c.now}</td>
        <td style={{ whiteSpace: "normal" }}>{c.state === "good" || c.state === "unused" ? <span className="muted">Nothing</span> : c.fix}</td></tr>)}
    </Table></Panel>)}
  </div>;
}
