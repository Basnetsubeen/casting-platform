"use client";

import Link from "next/link";
import { TrendPanel, type View } from "../charts";
import { usePoll } from "../console/bits";
import type { Service } from "../../lib/gateway";
import { Panel, Table } from "../gateway/kit";

type State = "good" | "part" | "bad" | "unknown";
type Check = { id: string; area: string; name: string; state: State; now: string; fix: string; href: string; gain: number };
export type RatingData = { score: number | null; grade: string | null; unknown: number; checks: Check[]; fix: Check[]; policies: { index: number; kind: string; text: string; fix?: { do: "off" } | { do: "remove" } | { do: "limit"; days: number; services: Service[]; other: string[] } }[] };
const STATE: Record<State, [string, string]> = { good: ["Good", "status-online"], part: ["Partly", "status-degraded"], bad: ["Fix this", "status-offline"], unknown: ["Not known", ""] };
const still = { cursor: "default" } as const;
export const useRating = (on = true) => usePoll<RatingData>(on ? "/api/security/rating" : null, 60_000);

/** The score and what lifts it most. */
export function Score({ r, short }: { r: RatingData; short?: boolean }) {
  const bad = r.checks.filter((c) => c.state === "bad").length, part = r.checks.filter((c) => c.state === "part").length, good = r.checks.filter((c) => c.state === "good").length;
  return <div className="rt-top">
    <div className="rt-score"><strong>{r.score ?? "—"}</strong><span>{r.score === null ? "Too little could be checked for a score" : <>out of 100<b>Grade {r.grade}</b></>}</span>
      <div className="rt-bar" role="img" aria-label={`${good} good, ${part} partly, ${bad} to fix, ${r.unknown} not known`}>{([["good", good], ["part", part], ["bad", bad], ["unknown", r.unknown]] as const).map(([k, n]) => !!n && <i key={k} data-is={k} style={{ flexGrow: n }} />)}</div>
      <small>{good} good, {part} partly, {bad} to fix{r.unknown ? `, ${r.unknown} not known` : ""}</small></div>
    <div className="rt-fix"><h3>{r.fix.length ? "Do these first" : "Nothing to fix"}</h3>{r.fix.length ? <ol>{r.fix.slice(0, short ? 3 : 5).map((c) => <li key={c.id}><Link href={c.href}>{c.name}</Link><span>{c.fix}</span>{!!c.gain && <b>+{c.gain}</b>}</li>)}</ol> : <p className="cx-hint">Everything that could be checked is good.</p>}</div>
  </div>;
}

/** Security → Security rating. */
const VIEW: View[] = [{ id: "rating", label: "Security rating", lines: [["Rating", "rating"]] }];
export default function Rating() {
  const r = useRating();
  if (!r) return <section className="panel"><div className="empty">{r === null ? <p role="alert">The rating can’t be read right now.</p> : "Checking every part…"}</div></section>;
  const areas = [...new Set(r.checks.map((c) => c.area))];
  return <>
    <Panel title="Security rating" note="Checks that matter more weigh more. What can’t be read is left out of the score, and never counted as safe."><Score r={r} /></Panel>
    <TrendPanel title="Rating over time" views={VIEW} />
    {areas.map((a) => { const mine = r.checks.filter((c) => c.area === a); return <Panel key={a} title={a} note={`${mine.filter((c) => c.state === "good").length} of ${mine.length} are good.`}><Table head={["State", "Check", "Now", "What to do"]} empty="">
      {mine.map((c) => <tr key={c.id} style={still}><td><span className={"status " + STATE[c.state][1]}>{STATE[c.state][0]}</span></td><td><Link href={c.href}>{c.name}</Link></td><td style={{ whiteSpace: "normal" }}>{c.now}</td>
        <td style={{ whiteSpace: "normal" }}>{c.state === "good" ? <span className="muted">Nothing</span> : c.state === "unknown" ? <span className="muted">Check that the service behind it is running</span> : <>{c.fix}{!!c.gain && <span className="muted"> Adds {c.gain}.</span>}</>}</td></tr>)}</Table></Panel>; })}
  </>;
}
