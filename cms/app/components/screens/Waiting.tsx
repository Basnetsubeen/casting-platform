"use client";

import { useEffect, useState } from "react";
import { useAct } from "../../hooks/useAct";
import type { Device, DeviceAction } from "../../hooks/useDeviceManager";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import { Panel, Pick, Table } from "../gateway/kit";
import Said from "../Said";
import { when } from "../wifi/shared";

type Task = { id: string; deviceName: string; roomNumber: string | null; label: string; runAt: string; expiresAt: string; state: "WAITING" | "RUNNING" | "DONE" | "FAILED" | "EXPIRED"; tries: number; message: string | null; createdBy: string; doneAt: string | null };
const STATE: Record<Task["state"], [string, string]> = { WAITING: ["status-degraded", "Waiting"], RUNNING: ["status-degraded", "Being sent"], DONE: ["status-online", "Done"], FAILED: ["status-offline", "Failed"], EXPIRED: ["", "TV never came on"] };
const GROUPS: Record<string, [string, (d: Device) => boolean]> = { off: ["TVs that are off now", (d) => d.state.status === "offline"], all: ["Every TV and Chromecast", () => true] };

/** TV and IPTV → Waiting actions: do something when a TV is next on, or at a quiet hour. */
export default function Waiting() {
  const { token, can } = useCmsAuth();
  const { act, busy, version, said } = useAct();
  const tasks = usePoll<Task[]>("/api/device-tasks?v=" + version, 15_000), devices = usePoll<Device[]>("/api/dm/devices", 60_000);
  const [who, setWho] = useState("off"), [action, setAction] = useState(""), [at, setAt] = useState(""), [hours, setHours] = useState("24"), [offers, setOffers] = useState<DeviceAction[] | undefined>();
  const chosen = (devices ?? []).filter((d) => (GROUPS[who] ? GROUPS[who][1](d) : d.id === who));
  // One TV of each kind says what its kind can do. The server checks every TV again and skips those that can't.
  const kinds = [...new Map(chosen.map((d) => [d.platform + d.castBuiltIn, d.id])).values()].join();
  useEffect(() => {
    setOffers(undefined);
    if (!token || !kinds) return;
    let on = true;
    Promise.all(kinds.split(",").map((id) => api<DeviceAction[]>(token, `/api/dm/devices/${id}/actions`).catch(() => []))).then((all) => on && setOffers([...new Map(all.flat().filter((a) => !a.args).map((a) => [a.key, a])).values()]));
    return () => { on = false; };
  }, [token, kinds]);
  const what = offers?.find((a) => a.key === action);
  const add = () => {
    if (chosen.length > 1 && !confirm(`${what!.label} on ${chosen.length} devices${at ? " from " + when(new Date(at).toISOString()) : ""}?`)) return;
    void act<{ added: number; skipped: number }>("POST", "/api/device-tasks", { ids: chosen.map((d) => d.id), action, runAt: at ? new Date(at).toISOString() : null, hours: Number(hours) }, (r) => `Added for ${r.added}.${r.skipped ? ` ${r.skipped} can’t do this and were left out.` : ""}`);
  };
  const open = tasks?.filter((t) => t.state === "WAITING" || t.state === "RUNNING") ?? [], done = tasks?.filter((t) => t.doneAt) ?? [], wait = tasks === null ? "Can’t be read right now." : tasks ? "" : "Loading…";
  const cells = (t: Task) => <><td><strong>{t.deviceName}</strong>{t.roomNumber && <small className="cx-hint">Room {t.roomNumber}</small>}</td><td>{t.label}</td></>;
  return <>
    <Said said={said} />
    {can("devices.control") && <Panel title="Add an action" note="It is sent once to each TV, as soon as the TV is on in the time you give it."><form className="cx-pad" onSubmit={(e) => { e.preventDefault(); add(); }}>
      <div className="form-grid">
        <Pick label="On" value={who} onChange={setWho} options={[...Object.entries(GROUPS).map(([k, [label, f]]): [string, string] => [k, `${label} (${devices?.filter(f).length ?? "…"})`]), ...(devices ?? []).map((d): [string, string] => [d.id, d.name])]} />
        <Pick label="Do" value={what ? action : ""} onChange={setAction} none={!chosen.length ? "No device chosen" : !offers ? "Loading…" : offers.length ? "Choose an action" : "Nothing to choose"} options={(offers ?? []).map((a) => [a.key, a.label])} hint={offers && !offers.length && chosen.length ? "The platform can check these TVs but not control them. Remote actions need a Chromecast, or an Android TV that allows them." : what?.description} />
        <label className="field"><span>Not before (optional)</span><input className="input" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /><small className="cx-hint">Leave empty to start now.</small></label>
        <Pick label="Give up after" value={hours} onChange={setHours} options={[["2", "2 hours"], ["12", "12 hours"], ["24", "1 day"], ["72", "3 days"], ["168", "7 days"]]} />
      </div>
      {what?.disruptive && <p className="cx-hint">This interrupts anyone watching. Choose a quiet hour.</p>}
      <div className="cx-actions"><span className="cx-grow" /><button className="btn btn-primary" disabled={busy || !what || !chosen.length}>Add for {chosen.length} {chosen.length === 1 ? "device" : "devices"}</button></div></form></Panel>}
    <Panel title={`Waiting (${open.length})`}><Table head={["Device", "Action", "From", "Gives up", "Asked by", ""]} empty={wait || "Nothing is waiting."}>{open.map((t) => <tr key={t.id} style={{ cursor: "default" }}>{cells(t)}<td>{when(t.runAt)}{t.message && <small className="cx-hint">Tried {t.tries} of 3. {t.message}</small>}</td><td>{when(t.expiresAt)}</td><td>{t.createdBy.replace(/^console:/, "")}</td>
      <td>{t.state === "RUNNING" ? "Being sent" : can("devices.control") && <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => act("DELETE", "/api/device-tasks/" + t.id, undefined, "Removed.")}>Remove</button>}</td></tr>)}</Table></Panel>
    <Panel title="Finished in the last 30 days"><Table head={["Device", "Action", "Finished", "Result"]} empty={wait || "Nothing has run yet."}>{done.slice(0, 200).map((t) => <tr key={t.id} style={{ cursor: "default" }}>{cells(t)}<td>{when(t.doneAt!)}</td><td style={{ whiteSpace: "normal" }}><span className={"status " + STATE[t.state][0]}>{STATE[t.state][1]}</span>{t.message && <small className="cx-hint">{t.message}</small>}</td></tr>)}</Table></Panel>
  </>;
}
