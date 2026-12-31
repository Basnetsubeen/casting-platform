"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useCastSessions } from "../../hooks/useCastSessions";
import { dm, useDevices } from "../../hooks/useDeviceManager";
import { api } from "../../lib/api";
import { castSteps, tvSteps } from "../../lib/support";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { StatusLabel } from "../DevicesWorkspace";
import { Panel, Table } from "../gateway/kit";

type Content = { classes: Parameters<typeof tvSteps>[0]["classes"]; rooms: { roomNumber: string; tvClassId: string | null }[]; overrides: { deviceId: string; tvClassId: string }[]; channels: Parameters<typeof tvSteps>[0]["channels"]; stale: boolean };
const WORD = { pass: ["check-ok", "✓", "Passed"], fail: ["check-fail", "✕", "Problem"], none: ["", "–", "Not known"] } as const;

/** One room, checked in the order a technician would: is it there, does it answer, is it set up, can the guest use it. */
export default function RoomCheck({ token, kind }: { token: string; kind: "cast" | "tv" }) {
  const { can } = useCmsAuth();
  const router = useRouter();
  const room = useSearchParams().get("room") ?? "";
  const { devices, error, loaded, reload } = useDevices(token);
  const { sessions, error: sessionError } = useCastSessions(kind === "cast" && can("system.view") ? token : null);
  const [text, setText] = useState(room), [busy, setBusy] = useState(""), [message, setMessage] = useState<{ ok: boolean; text: string }>(), [content, setContent] = useState<Content>();
  const seesContent = kind === "tv" && can("content.manage");
  useEffect(() => setText(room), [room]);
  useEffect(() => { setMessage(undefined); }, [room]);
  const loadContent = useCallback(async () => {
    const [classes, assigned, lineup] = await Promise.all([api<Content["classes"]>(token, "/api/tv/classes").catch(() => null),
      api<Pick<Content, "rooms" | "overrides">>(token, "/api/tv/assignments").catch(() => null), api<{ probeStale: boolean; channels: Content["channels"] }>(token, "/api/admin/iptv/channels").catch(() => null)]);
    setContent({ classes: assigned && classes, rooms: assigned?.rooms ?? [], overrides: assigned?.overrides ?? [], channels: lineup?.channels ?? null, stale: lineup?.probeStale ?? true });
  }, [token]);
  useEffect(() => { if (seesContent) void loadContent(); }, [seesContent, loadContent]);

  const known = useMemo(() => [...new Set([...devices.map((d) => d.roomNumber), ...(content?.rooms ?? []).map((r) => r.roomNumber)].filter((v): v is string => !!v))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), [devices, content]);
  const fits = useCallback((d: (typeof devices)[number]) => kind === "cast" ? d.platform === "chromecast" || d.castBuiltIn : d.kind !== "cast-dongle", [kind]);
  const here = devices.filter((d) => d.roomNumber?.toLowerCase() === room.toLowerCase() && fits(d));
  const steps = kind === "cast" ? castSteps(here, can("system.view") && !sessionError ? sessions.filter((s) => s.roomNumber.toLowerCase() === room.toLowerCase()) : null)
    : tvSteps({ devices: here, roomClass: content?.rooms.find((r) => r.roomNumber.toLowerCase() === room.toLowerCase())?.tvClassId ?? null, overrides: content?.overrides ?? [], classes: content?.classes ?? null, channels: content?.channels ?? null, stale: content?.stale ?? true });
  const first = steps.find((s) => s.ok === false);
  const trouble = devices.filter((d) => fits(d) && (d.state.status === "offline" || d.state.status === "degraded"));

  async function run(name: string, work: () => Promise<string>) {
    setBusy(name); setMessage(undefined);
    try { setMessage({ ok: true, text: await work() }); await reload(); if (seesContent) await loadContent(); }
    catch (e) { setMessage({ ok: false, text: (e as Error).message }); }
    finally { setBusy(""); }
  }
  const check = () => run("check", async () => { await Promise.all(here.map((d) => dm(token, "/devices/" + d.id + "/diagnostics", { method: "POST" }))); return "Checked again just now."; });
  const restart = () => confirm(`Restart ${here.map((d) => d.name).join(" and ")}? The guest’s screen goes dark for about a minute.`) && run("restart", async () => {
    const { results } = await dm<{ results: { ok: boolean; message: string }[] }>(token, "/devices/bulk", { method: "POST", body: { ids: here.map((d) => d.id), action: "reboot" } });
    const bad = results.find((r) => !r.ok);
    if (bad) throw Error("The restart didn’t work: " + bad.message);
    return "Restarting. Check again in about two minutes.";
  });
  const what = kind === "cast" ? "Chromecast" : "TV";

  return <>
    {can("system.view") && <div><Link className="btn btn-sm" href={"/rooms/troubleshoot" + (room ? "?room=" + encodeURIComponent(room) : "")}>Guest troubleshooting ↗</Link></div>}
    <Panel title="Which room?"><form className="cx-room" onSubmit={(e) => { e.preventDefault(); router.replace("?room=" + encodeURIComponent(text.trim())); }}>
      <input className="input" list="cx-rooms" aria-label="Room number" placeholder="Room number" value={text} onChange={(e) => setText(e.target.value)} />
      <datalist id="cx-rooms">{known.map((r) => <option key={r} value={r} />)}</datalist>
      <button className="btn btn-primary" disabled={!text.trim()}>Check room</button></form></Panel>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    {message && <p className={"notice " + (message.ok ? "notice-ok" : "notice-error")} role={message.ok ? "status" : "alert"}>{message.text}</p>}
    {room && loaded && !error && !known.some((r) => r.toLowerCase() === room.toLowerCase()) && <p className="notice">No device is set to room {room}. Check the number.</p>}
    {room && loaded && !error && <Panel title={"Room " + room} note={first ? <>Start here: {first.detail}</> : steps.every((s) => s.ok) ? "Everything checked is working." : "No problem found. Some steps couldn’t be checked."}
      action={!!here.length && can("devices.control") && <div className="cx-buttons"><button type="button" className="btn btn-sm" disabled={!!busy} onClick={check}>{busy === "check" ? "Checking…" : "Check again"}</button>
        <button type="button" className="btn btn-sm" disabled={!!busy} onClick={restart}>{busy === "restart" ? "Restarting…" : "Restart " + what}</button></div>}>
      <ol className="checks cx-pad">{steps.map((s) => { const [tone, mark, word] = WORD[s.ok === null ? "none" : s.ok ? "pass" : "fail"]; return <li key={s.id} className={"check " + tone}>
        <span className="check-mark" aria-hidden>{mark}</span><span><strong>{s.label}</strong><span className="visually-hidden"> {word}</span></span>
        <span className="check-detail">{s.detail}</span>{s.hint && <span className="check-hint">{s.hint}</span>}{s.href && <span className="check-hint"><Link href={s.href}>{s.link}</Link></span>}</li>; })}</ol>
    </Panel>}
    <Panel title={(kind === "cast" ? "Chromecasts" : "TVs") + " that need attention"}><Table head={["Status", "Device", "Room", "Problem", ""]} empty={!loaded ? "Loading…" : error ? "Not known." : devices.some(fits) ? "None. All of them answer." : "None added yet."}>
      {trouble.map((d) => <tr key={d.id} style={{ cursor: "default" }}><td><StatusLabel status={d.state.status} /></td><td>{d.name}</td><td>{d.roomNumber ?? "—"}</td><td style={{ whiteSpace: "normal" }}>{d.state.checks.find((c) => c.ok === false)?.detail ?? "Doesn’t answer"}</td>
        <td>{d.roomNumber && <Link className="btn btn-sm" href={"?room=" + encodeURIComponent(d.roomNumber)}>Check room</Link>}</td></tr>)}</Table></Panel>
  </>;
}
