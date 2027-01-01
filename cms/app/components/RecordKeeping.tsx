"use client";

import { useState } from "react";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { api } from "../lib/api";
import { usePoll } from "./console/bits";
import { Panel, Pick } from "./gateway/kit";

type Keep = { guests: number; staff: number };
const TIMES = [90, 180, 365, 730, 1095, 1825, 2555, 3650];
const name = (days: number) => days % 365 ? `${days} days` : days === 365 ? "1 year" : `${days / 365} years`;
const options = (now: number): [string, string][] => [...new Set([...TIMES, now])].sort((a, b) => a - b).map((d) => [String(d), name(d)]);
const since = (at: string | null) => at ? `The oldest is from ${new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" })}.` : "There are none yet.";

/** How long guest and staff records stay before the hotel forgets them. */
export default function RecordKeeping() {
  const { token } = useCmsAuth(), [version, again] = useState(0), [edit, setEdit] = useState<Partial<Keep>>({}), [said, say] = useState(""), [busy, lock] = useState(false);
  const data = usePoll<Keep & { oldest: { guests: string | null; staff: string | null } }>("/api/ops/record-keeping?v=" + version, 300_000);
  if (data === undefined) return null;
  if (!data) return <Panel title="How long records are kept"><p className="empty">This can’t be read right now.</p></Panel>;
  const next = { guests: edit.guests ?? data.guests, staff: edit.staff ?? data.staff }, changed = next.guests !== data.guests || next.staff !== data.staff;
  async function save() {
    if ((next.guests < data!.guests || next.staff < data!.staff) && !confirm("Records older than this are deleted from tomorrow. They can’t be brought back. Save?")) return;
    lock(true); say("");
    try { await api(token!, "/api/ops/record-keeping", { method: "PUT", body: next }); setEdit({}); again((n) => n + 1); say("Saved."); }
    catch (e) { say((e as Error).message); } finally { lock(false); }
  }
  return <Panel title="How long records are kept" note="Older records are deleted once a day. Orders, films and Wi-Fi charges stay, because they are bookkeeping."
    action={<button className="btn btn-primary" disabled={!changed || busy} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</button>}>
    <div className="form-grid" style={{ padding: 16 }}>
      <Pick label="Guest records" value={String(next.guests)} options={options(data.guests)} onChange={(v) => setEdit({ ...edit, guests: Number(v) })} hint={<>Wi-Fi and casting sign-ins, requests and messages. {since(data.oldest.guests)} Some countries ask hotels to keep Wi-Fi records for a set time, so check the rule where this hotel is.</>} />
      <Pick label="Staff changes" value={String(next.staff)} options={options(data.staff)} onChange={(v) => setEdit({ ...edit, staff: Number(v) })} hint={<>The list on this page. {since(data.oldest.staff)}</>} />
    </div>
    <p role="status" className="cx-hint" style={{ padding: said ? "0 16px 16px" : 0 }}>{said}</p>
  </Panel>;
}
