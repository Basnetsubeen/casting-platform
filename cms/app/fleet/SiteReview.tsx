"use client";

import { useState } from "react";
import type { SiteRight } from "../lib/permissions";
import { useRelay } from "./SiteWifi";

type Item = { id: string; title: string; detail: string; at: number; level: "critical" | "warning"; settled: boolean; facts: { label: string; value: string }[]; choices: { id: string; label: string; does: string; danger?: boolean }[] };
type Answer = { items: Item[]; missing: string[] };

/** What this hotel blocked by itself and leaves to a person. Held staff sign-ins stay at the hotel. */
export function SiteReview({ token, hotel, rights }: { token: string; hotel: string; rights: SiteRight[] }) {
  const relay = useRelay(token, hotel), [answer, setAnswer] = useState<Answer>();
  if (!rights.includes("site.review")) return null;
  const run = async (label: string, request: object) => { const r = await relay.run(label, request); if (r?.state === "completed" && r.data) setAnswer(r.data as Answer); };
  return <section className="fl-panel fs-access" aria-label="Waiting for a decision" aria-busy={!!relay.busy}>
    <h2>Waiting for a decision</h2>
    <p className="fl-note">Devices this hotel blocked by itself, new devices asking to join, and repairs that didn’t work. They stay blocked until someone decides.</p>
    <div className="fl-flex fs-row"><button className="fl-btn" disabled={!!relay.busy} onClick={() => run("list", { action: "review.list" })}>{relay.busy === "list" ? "Asking the hotel…" : answer ? "Refresh" : "Show what is waiting"}</button></div>
    {relay.note && <p className={relay.note.ok ? "fl-note" : "fl-warning"} role="status">{relay.note.text}</p>}
    {!!answer?.missing.length && <p className="fl-warning" role="alert">The hotel can’t read {answer.missing.join(" and ")} right now, so something may be missing.</p>}
    {!!answer?.items.length && <><div className="fl-scroll"><table>
      <thead><tr><th>What</th><th>Details</th><th>Since</th><th>Decide</th></tr></thead>
      <tbody>{answer.items.map((i) => <tr key={i.id}>
        <td><strong>{i.title}</strong><small>{i.settled ? "Someone decided to keep it out." : i.detail}</small></td>
        <td>{i.facts.map((f) => <small key={f.label}>{f.label}: {f.value.split("\n").join(", ")}</small>)}</td>
        <td>{new Date(i.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</td>
        <td><div className="fl-actions">{i.choices.map((c) => <button key={c.id} className="fl-btn" disabled={!!relay.busy} title={c.does}
          onClick={() => confirm(`${i.title}\n\n${c.label}? ${c.does}`) && run(i.id, { action: "review.decide", item: i.id, choice: c.id, note: "" })}>{c.label}</button>)}</div></td>
      </tr>)}</tbody>
    </table></div><small>Only the last 4 characters of a device address leave the hotel. Held staff sign-ins are answered at the hotel.</small></>}
  </section>;
}
