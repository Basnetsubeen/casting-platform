"use client";

import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import Said from "../Said";
import { usePoll } from "../console/bits";
import { Panel, Pick, Table, Tick } from "../gateway/kit";
import { time } from "../security/useSecurity";
import type { Plan } from "./shared";

type Line = { id: string; state: "full" | "slow" | "steady" | "easy" | "unknown"; use: number | null; delay: number | null; usual: number | null };
export type AutoShareView = { on: boolean; floorKbps: number; keep: string[]; share: number; at: number | null; since: number | null; lines: Line[]; past: { id: string; at: number; title: string; decision: string; note: string }[] };
const SAYS: Record<Line["state"], [string, string]> = { full: ["Full", "status-offline"], slow: ["Answers slowly", "status-degraded"], steady: ["Busy, but fine", "status-online"], easy: ["Plenty of room", "status-online"], unknown: ["Not known", "status-unknown"] };
const FLOORS: [string, string][] = [2, 3, 5, 10, 15, 25].map((n) => [String(n * 1000), n + " Mbps"]);

/** Guest speeds that follow what the internet line can carry. */
export default function AutoShare({ plans, edit }: { plans: Plan[]; edit: boolean }) {
  const { act, busy, version, said } = useAct(), data = usePoll<AutoShareView>("/api/wifi/auto-share?v=" + version, 30_000), [draft, setDraft] = useState<Choice | null>(null);
  const now = draft ?? (data ? { floorKbps: data.floorKbps, keep: data.keep } : null);
  const save = async (body: { on: boolean } & Choice, done: string) => { await act("PUT", "/api/wifi/auto-share", body, done); setDraft(null); };
  return <><Said said={said} /><Panel title="Speeds that tune themselves" note="When an internet line fills up or answers slowly, guests’ top speeds step down until calls and pages work again. Then they step back up.">
    {data === null ? <div className="empty"><p role="alert">This can’t be read right now.</p></div> : !data || !now ? <div className="empty">Loading…</div> : <section className="rv-act">
      <label className="rv-switch"><input type="checkbox" role="switch" checked={data.on} disabled={busy || !edit} onChange={(e) => void save({ on: e.target.checked, floorKbps: data.floorKbps, keep: data.keep }, e.target.checked ? "Guest speeds now follow the internet lines." : "Guests have their full speeds again.")} /><strong>Tune guest speeds by itself</strong><span>{data.on ? "On" : "Off"}</span></label>
      {data.on && <p className="rv-state" role="status">{data.share < 100 ? <span className="status status-degraded">Guests get {data.share}% of their plan’s speed{data.since && `, lowered since ${time(data.since)}`}.</span> : "Everyone has their full speed now."}</p>}
      {data.lines.length ? <Table head={["Internet line", "Now", "In use", "Answers in", "Usually"]} empty="">{data.lines.map((l) => <tr key={l.id} style={{ cursor: "default" }}><td>Line {l.id.replace("port", "")}</td><td><span className={"status " + SAYS[l.state][1]}>{SAYS[l.state][0]}</span></td>
        <td>{l.use === null ? "Run a speed test first" : l.use + "%"}</td><td>{l.delay === null ? "—" : Math.round(l.delay) + " ms"}</td><td>{l.usual === null ? "Still learning" : Math.round(l.usual) + " ms"}</td></tr>)}</Table> : <p className="cx-hint">No reading from the internet lines in the last 15 minutes. Guests keep their full speed.</p>}
      {data.on && edit && <div className="form-grid">
        <Pick label="Never slower than" value={String(now.floorKbps)} options={FLOORS} onChange={(v) => setDraft({ ...now, floorKbps: +v })} hint="5 Mbps is enough for one HD film." />
        {!!plans.length && <fieldset className="field"><legend>Plans that always keep their speed</legend>{plans.map((p) => <Tick key={p.id} label={p.name} checked={now.keep.includes(p.id)} onChange={(on) => setDraft({ ...now, keep: on ? [...now.keep, p.id] : now.keep.filter((v) => v !== p.id) })} />)}</fieldset>}
      </div>}
      {draft && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save({ on: data.on, ...draft }, "Saved.")}>Save</button>}
    </section>}
    {!!data?.past.length && <Table head={["When", "What", "What it did"]} empty="">{data.past.slice(0, 5).map((p) => <tr key={p.id} style={{ cursor: "default" }}><td>{time(p.at)}</td><td>{p.title}</td><td style={{ whiteSpace: "normal" }}>{p.decision}{p.note && <small className="cx-hint">{p.note}</small>}</td></tr>)}</Table>}
  </Panel></>;
}
type Choice = { floorKbps: number; keep: string[] };
