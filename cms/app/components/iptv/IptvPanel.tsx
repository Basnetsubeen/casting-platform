"use client";

import { guardLeaving } from "../../lib/leave";
import { channelWarnings, feedRisk } from "../../lib/media-review";
import { useMemo, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Tv, Radio, ShieldOff, Activity, ArrowLeftRight, CircleHelp } from "lucide-react";
import { useFocusBar } from "../console/FocusBar";
import { GuideSync } from "./GuideSync";
import { api } from "../../lib/api";
import { useNetworkPorts } from "../../hooks/useNetworkPorts";
import { useCmsAuth } from "../../providers/CmsAuthProvider";

type PlaysOn = "all" | "lg-only-mpeg2" | "lg-only-h265" | "lg-only-unknown" | "all-converted" | "lg-only-mpeg2-off" | "lg-only-h265-off" | "unchecked";
type Health = { status: "healthy" | "unhealthy" | "unchecked"; checkedAt: string | null };
type Channel = {
  protection?: {
    serving: "primary" | "backup"; standby: "warming" | "stalled" | "recovering" | "ready";
    switches: number; restarts: number;
  };
  id: string;
  number: number;
  name: string;
  kind: "TV" | "RADIO";
  source: string;
  backupSource: string | null;
  guideId: string | null;
  category: string | null;
  isActive: boolean;
  convert: boolean;
  version: number;
  health: { primary: Health; backup: Health | null; preferred: "primary" | "backup" };
  playsOn: PlaysOn;
  /** The languages guests can choose. Only with more than one. */
  sounds?: string[];
  subtitles?: string[];
};
type Settings = { interfaceName: string | null; maxChannels: number; phoneLiveTv: boolean; maxConversions: "auto" | number; rewindMinutes?: number };
type Lineup = { channels: Channel[]; streaming: { running: number; max: number; viewers?: number; converting?: number; maxConversions?: number; autoMaxConversions?: number; encoder?: "hardware" | "software"; encoderReason?: string } | null; probeStale: boolean; interfaceName: string | null; interfaceFound: boolean | null };
type Fields = { number: number; name: string; kind: "TV" | "RADIO"; source: string; backupSource: string; guideId: string; category: string; isActive: boolean; convert: boolean };
type ImportRow = { number: number; name: string };
type Preview = { create: ImportRow[]; update: ImportRow[]; rejected: { line: number; text: string; reason: string }[] };
type PlaybackRow = { id: string; number: number; name: string; starts: number; backupStarts: number; fallbackSwitches: number; unavailable: number; recoveries?: number; lastRecovery?: { evidence: "frame" | "audio" | "clock"; elapsedMs: number; at: string } | null; lastSourceError: { source: string; reason: string; at: string } | null };

const empty: Fields = { number: 1, name: "", kind: "TV", source: "", backupSource: "", guideId: "", category: "", isActive: false, convert: true };
const LABEL = { healthy: "Healthy", unhealthy: "Unhealthy", unchecked: "Not checked" } as const;
const PLAYS_ON: Record<PlaysOn, string> = { all: "All screens", "lg-only-mpeg2": "LG only (MPEG-2 video)", "lg-only-h265": "LG only (H.265 video)", "lg-only-unknown": "LG only (unknown video)", "all-converted": "All screens (converted)", "lg-only-mpeg2-off": "LG only (MPEG-2 video, conversion off)", "lg-only-h265-off": "LG only (H.265 video, conversion off)", unchecked: "Not checked yet" };
const REASON = { tune_failed: "Tune failed", no_signal: "No signal" } as Record<string, string>;
const time = (iso: string | null) => (iso ? `, ${new Date(iso).toLocaleTimeString()}` : "");

function SourceHealth({ label, health }: { label: string; health: Health }) {
  return <div data-source={health.status}><strong>{label}</strong> {LABEL[health.status]}{time(health.checkedAt)}</div>;
}

/** Console → IPTV and radio: lineup, M3U import, XMLTV guide, probe network and playback. */
export default function IptvPanel() {
  const { token, can } = useCmsAuth();
  // The port list needs network.manage; without it the network picker just shows the saved value.
  const { ports } = useNetworkPorts(can("network.manage") ? token : null);
  const [lineup, setLineup] = useState<Lineup | null>(null);
  const [watch, setWatch] = useState(false);
  const [sampledAt, setSampledAt] = useState("");
  const [missed, setMissed] = useState(false);
  const [playback, setPlayback] = useState<PlaybackRow[] | null>(null);
  const [editing, setEditing] = useState<Channel | null>(null);

  const [fields, setFields] = useState<Fields>(empty);
  const dirty = (Object.keys(empty) as (keyof Fields)[]).some(key => fields[key] !== (editing?.[key] ?? empty[key]));
  const currentChannel = editing && lineup?.channels.find(c => c.id === editing.id);
  const conflict = editing && currentChannel?.version !== editing.version;
  useEffect(() => {
    if (!dirty) return;
    guardLeaving("Leave without saving the channel?");
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => { guardLeaving(null); window.removeEventListener("beforeunload", warn); };
  }, [dirty]);
  const [remove, setRemove] = useState<Channel | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [m3u, setM3u] = useState<{ file: File; preview: Preview } | null>(null);
  const [guideFile, setGuideFile] = useState<File | null>(null);
  const [inputs, setInputs] = useState(0);
  const manage = can("config.manage");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [maxText, setMaxText] = useState("");
  const [convText, setConvText] = useState("auto");

  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!token) return;
    const [l, p] = await Promise.all([
      api<Lineup>(token, "/api/admin/iptv/channels", { signal }),
      api<PlaybackRow[]>(token, "/api/admin/iptv/playback", { signal }),
    ]);
    if (signal?.aborted) return;
    setLineup(l);
    setPlayback(p);
    setSampledAt(new Date().toLocaleTimeString());
    setMissed(false);
    return l;
  }, [token]);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const l = await refresh();
      if (manage) { const s = await api<Settings>(token, "/api/admin/iptv/settings"); setSettings(s); setMaxText(String(s.maxChannels)); setConvText(String(s.maxConversions)); }
      return l;
    } catch (e) { setError((e as Error).message); return null; }
  }, [token, manage, refresh]);
  useEffect(() => { void load(); }, [load]);

  // Do not reload editable limits or replace a pending channel review.
  const paused = !!(busy || editing || remove || m3u);
  const loaded = Boolean(sampledAt);
  useEffect(() => {
    if (!watch || !loaded || paused || !token) return;
    let pending: AbortController | undefined;
    const poll = async () => {
      if (document.hidden || pending) return;
      const request = new AbortController();
      pending = request;
      const timeout = setTimeout(() => { request.abort(); setMissed(true); }, 8000);
      try { await refresh(request.signal); }
      catch { if (!request.signal.aborted) setMissed(true); }
      finally { clearTimeout(timeout); pending = undefined; }
    };
    const timer = setInterval(poll, 10000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
      pending?.abort();
    };
  }, [watch, loaded, paused, token, refresh]);

  const plays = new Map(playback?.map(r => [r.id, r]));
  const incidents = (id: string) => {
    const r = plays.get(id);
    return r ? r.unavailable + r.fallbackSwitches + r.backupStarts : 0;
  };
  const [reviewOnly, setReviewOnly] = useState(false);
  const coverage = useMemo(() => {
    const rows = lineup?.channels ?? [];
    const risks = new Map(rows.map(c => [c.id, feedRisk(c)]));
    const live = rows.filter(c => c.isActive);
    const flagged = live.filter(c => risks.get(c.id));
    return { risks, live, flagged, warnings: channelWarnings(rows) };
  }, [lineup?.channels]);
  const { bar, visible, clear } = useFocusBar("channels", reviewOnly ? coverage.flagged : lineup?.channels ?? [], "Channel, number, group or guide ID", c =>
    [c.number, c.name, c.category, c.guideId, c.isActive ? "visible" : "hidden"].join(" "), [
      ["TV", Tv, c => c.kind === "TV"],
      ["Radio", Radio, c => c.kind === "RADIO"],
      ["Check feed", Activity, c => c.health.primary.status === "unhealthy" || c.health.backup?.status === "unhealthy", "risk"],
      ["Standby not ready", ShieldOff, c => !!c.protection && c.protection.standby !== "ready", "risk"],
      ["No backup", ShieldOff, c => !c.backupSource, "quiet"],
      ["Unchecked", CircleHelp, c => !!lineup?.probeStale || c.health.primary.status === "unchecked" || (!!c.backupSource && (!c.health.backup || c.health.backup.status === "unchecked")), "quiet"],
      ["Playback events", ArrowLeftRight, c => incidents(c.id) > 0, "risk"],
    ], ["groups", c => c.category ?? undefined]);
  const form = useRef<HTMLFormElement>(null);
  if (!token) return null;

  // Any failure, including a 409, shows the server's message and reloads the lineup.
  // `reset` closes the edit form and the remove confirm; only channel saves and removes pass it.
  async function run(action: () => Promise<string | void>, done: string, reset = false) {
    setBusy(true); setError(""); setNotice("");
    try {
      setNotice((await action()) || done);
      if (reset) { setEditing(null); setRemove(null); setFields(empty); }
    } catch (e) { setError((e as Error).message); }
    finally {
      // Never advance an editor or removal confirmation to a version the operator has not reviewed.
      await load();
      setRemove(null);
      setBusy(false);
    }
  }

  function edit(c: Channel | null) {
    if (dirty && !confirm("Discard the unsaved channel edits?")) return false;
    setEditing(c);
    setFields(c ? { ...c, backupSource: c.backupSource ?? "", guideId: c.guideId ?? "", category: c.category ?? "" } : empty);
    setRemove(null); setError(""); setNotice("");
    return true;
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (conflict || busy) return;
    const { number, name, kind, source, backupSource, guideId, category, isActive, convert } = fields;
    const body = { number, name, kind, source, backupSource: backupSource.trim() || null, guideId: guideId.trim() || null, category: category.trim() || null, isActive, ...(kind === "TV" ? { convert } : {}) };
    void run(async () => {
      if (editing) await api(token!, `/api/admin/iptv/channels/${editing.id}`, { method: "PUT", body: { ...body, version: editing.version } });
      else await api(token!, "/api/admin/iptv/channels", { method: "POST", body });
    }, editing ? "Channel saved." : "Channel added.", true);
  }

  // The import and guide routes take the file's raw bytes, with the file format as the content type.
  const upload = <T,>(path: string, contentType: string, file: File) =>
    api<T>(token!, path, { method: path.includes("guide") ? "PUT" : "POST", body: file, contentType });

  async function previewM3u(file: File | undefined) {
    setM3u(null); setError(""); setNotice("");
    if (!file) return;
    try { setM3u({ file, preview: await upload<Preview>("/api/admin/iptv/import?apply=0", "application/x-mpegurl", file) }); }
    catch (e) { setError((e as Error).message); }
  }

  function importM3u() {
    if (!m3u) return;
    const n = m3u.preview.create.length + m3u.preview.update.length;
    void run(async () => {
      await upload("/api/admin/iptv/import?apply=1", "application/x-mpegurl", m3u.file);
      setM3u(null); setInputs((i) => i + 1);
      return `Imported ${n} channels. New channels are hidden until you show them.`;
    }, "");
  }

  function sendGuide(event: FormEvent) {
    event.preventDefault();
    if (!guideFile) return;
    void run(async () => {
      const r = await upload<{ programmes: number; guideChannels: number; skipped: number }>("/api/admin/iptv/guide", "application/xml", guideFile);
      setGuideFile(null); setInputs((i) => i + 1);
      return `Imported ${r.programmes} ${r.programmes === 1 ? "programme" : "programmes"} for ${r.guideChannels} ${r.guideChannels === 1 ? "guide ID" : "guide IDs"}.${r.skipped ? ` Skipped ${r.skipped}.` : ""}`;
    }, "");
  }

  const channels = lineup?.channels;
  const groups = [...new Set((channels ?? []).flatMap((c) => c.category ?? []))].sort();
  const current = lineup?.interfaceName ?? "";
  // The probe can only join on an interface with an IPv4 address: WAN, CORPORATE, IPTV and the TV VLANs. Never guest ones.
  const options = [
    ...ports.filter((p) => p.role === "WAN" || p.role === "CORPORATE" || p.role === "IPTV").map((p) => p.portId),
    ...ports.filter((p) => p.role === "VLAN_TRUNK" && p.portId !== "port8").flatMap((p) => [...p.vlanIds].sort((a, b) => a - b).map((id) => `vlan${id}`)),
  ];
  const missing = current && !options.includes(current);
  const found = lineup?.interfaceFound;

  return (
    <section className="wf-iptv">
      <p className="muted">Turn on Live TV in a TV class to show this lineup to guests.</p>
      <div aria-live="polite">
        {error && <p className="notice notice-error" role="alert">{error}</p>}
        {notice && <p className="notice notice-ok" role="status">{notice}</p>}
        {lineup?.probeStale && <p className="notice notice-error" role="status">Channel health checks aren&apos;t running.</p>}
      </div>
      {lineup && (() => {
        const st = lineup.streaming;
        if (!st) return <p role="status">The streaming service isn&apos;t answering.</p>;
        return (
          <>
            <p role="status">{`Streaming ${st.running} of ${st.max} channels${st.viewers === undefined ? "" : ` to ${st.viewers} ${st.viewers === 1 ? "viewer" : "viewers"}`}.`}{st.converting !== undefined && ` Converting ${st.converting} of ${st.maxConversions ?? 0}${st.encoder ? ` (${st.encoder})` : ""}.`}</p>
            {st.encoder === "software" && st.encoderReason && <p className="muted">{st.encoderReason}</p>}
          </>
        );
      })()}
      {missed && <p className="notice notice-error" role="status">Last refresh failed. The readings below may be out of date.</p>}
      <div className="wf-reading"><h2>Channel lineup</h2>
        {sampledAt && <span className="muted">Checked {sampledAt}</span>}
        <label className="wf-auto"><input type="checkbox" checked={watch} onChange={e => setWatch(e.target.checked)} />
          {watch && paused ? "Auto-refresh paused" : "Refresh every 10 seconds"}
        </label>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={async () => { setError(""); setBusy(true); await load(); setBusy(false); }}>Reload lineup</button>
      </div>
      {lineup && <details className="op-review" open={reviewOnly || undefined}>
        <summary><ShieldOff size={19} aria-hidden /> Backup diversity
          <span>{coverage.flagged.length} to review · {coverage.live.length} visible channels</span>
        </summary>
        <p>{coverage.flagged.filter(c => !c.backupSource).length} missing backups · {coverage.flagged.filter(c => c.backupSource).length} shared or unverified endpoints.
          Different addresses can still share a headend or uplink. Verify the physical paths and check standby health separately.</p>
        <div className="cx-buttons">
          <button type="button" className="btn" aria-pressed={reviewOnly} onClick={() => { clear(); setReviewOnly(!reviewOnly); }} disabled={!reviewOnly && !coverage.flagged.length}>
            {reviewOnly ? "Show full lineup" : "Review backup gaps"}
          </button>
        </div>
      </details>}
      {reviewOnly && <button type="button" className="btn btn-sm" onClick={() => setReviewOnly(false)}>Clear backup filter ×</button>}
      {lineup && bar}
      {lineup && <div className="wf-reading">
        <span>Events in the past hour include unavailable channels, backup starts and switches.</span>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => form.current?.querySelector("input")?.focus()}>{editing ? "Return to edit" : "Go to add channel"}</button>
      </div>}
      {!!channels?.length && !visible.length && <p className="empty">No channels match.</p>}
      {!lineup && !error && <p role="status">Loading…</p>}
      {channels?.length === 0 && <p className="empty">No channels yet.</p>}
      {!!visible.length && (
        <div className="table-wrap">
          <table className="dtable">
            <thead><tr><th scope="col">Number</th><th scope="col">Channel</th><th scope="col">Type</th><th scope="col">Visibility</th><th scope="col">Plays on</th><th scope="col">Source health</th><th scope="col">Actions</th></tr></thead>
            <tbody>
              {visible.map(({row: c}) => (
                <tr key={c.id}>
                  <td><b className="wf-number">{c.number}</b></td>
                  <td><strong>{c.name}</strong>{incidents(c.id) > 0 && <small className="wf-event">Last hour · {plays.get(c.id)?.unavailable} unavailable · {plays.get(c.id)?.fallbackSwitches} switches · {plays.get(c.id)?.backupStarts} backup starts</small>}<div className="muted">{c.source}{c.backupSource && `, backup ${c.backupSource}`}</div>{c.category && <div className="muted">Group: {c.category}</div>}{c.guideId && <div className="muted">Guide ID: {c.guideId}</div>}{c.isActive && coverage.risks.get(c.id) && <div className="status status-degraded">{coverage.risks.get(c.id)}</div>}{coverage.warnings.get(c.id)?.map((t) => <div key={t} className="status status-degraded">{t}</div>)}</td>
                  <td>{c.kind === "TV" ? "TV" : "Radio"}</td>
                  <td>{c.isActive ? "Visible" : "Hidden"}</td>
                  <td title={c.playsOn === "all-converted" && lineup?.streaming?.encoder ? `Converted on the appliance (${lineup.streaming.encoder})` : undefined}>{PLAYS_ON[c.playsOn] ?? PLAYS_ON.unchecked}{c.sounds && <div className="muted">Sound: {c.sounds.join("; ")}</div>}{c.subtitles && <div className="muted">Subtitles: {c.subtitles.join("; ")}</div>}</td>
                  <td>
                    {lineup?.probeStale && <strong>Last known reading</strong>}
                    {c.protection && <details className="wf-protection" data-ready={c.protection.standby === "ready"}>
                      <summary>Playing {c.protection.serving} · standby {c.protection.standby}</summary>
                      <p>Since tuning · {c.protection.switches} {c.protection.switches === 1 ? "switch" : "switches"} · {c.protection.restarts} worker {c.protection.restarts === 1 ? "restart" : "restarts"}</p>
                      <p>{c.protection.standby === "ready" ? "The alternate feed is producing segments." :
                        "Playback has reduced protection. Check the alternate feed if this persists."}</p>
                    </details>}
                    <SourceHealth label="Primary" health={c.health.primary} />
                    {c.health.backup && <SourceHealth label="Backup" health={c.health.backup} />}
                    {!c.protection && !lineup?.probeStale && c.health.preferred === "backup" && <span role="status">Serving backup to new viewers</span>}
                  </td>
                  <td>
                    <button type="button" className="btn btn-sm" disabled={busy} aria-label={`Edit ${c.name}`} onClick={() => { if (!edit(c)) return; requestAnimationFrame(() => { form.current?.querySelector("input")?.focus(); form.current?.scrollIntoView({block: "center"}); }); }}>Edit</button>{" "}
                    <button type="button" className="btn btn-sm btn-danger" disabled={busy || dirty} aria-label={`Remove ${c.name}`} onClick={() => setRemove(c)}>Remove</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {remove && (
        <div role="group" aria-label="Confirm channel removal" className="notice notice-error">
          <p>Remove {remove.name} from the lineup?</p>
          <button type="button" className="btn btn-sm btn-danger" disabled={dirty || busy} onClick={() => void run(() => api(token, `/api/admin/iptv/channels/${remove.id}?version=${remove.version}`, { method: "DELETE" }), "Channel removed.", true)}>Remove channel</button>{" "}
          <button type="button" className="btn btn-sm" onClick={() => setRemove(null)}>Keep channel</button>
        </div>
      )}

      <form ref={form} onSubmit={save}>
        <fieldset disabled={busy || !lineup} className="form-grid">
          <legend>{editing ? `Edit ${editing.name}` : "Add a channel"}</legend>
          <label className="field"><span>Channel number</span><input className="input" type="number" min={1} max={9999} required value={Number.isNaN(fields.number) ? "" : fields.number} onChange={(e) => setFields({ ...fields, number: e.target.valueAsNumber })} /></label>
          <label className="field"><span>Name</span><input className="input" required maxLength={80} value={fields.name} onChange={(e) => setFields({ ...fields, name: e.target.value })} /></label>
          <label className="field"><span>Type</span><select className="select" value={fields.kind} onChange={(e) => setFields({ ...fields, kind: e.target.value === "RADIO" ? "RADIO" : "TV" })}><option value="TV">TV</option><option value="RADIO">Radio</option></select></label>
          <label className="field"><span>Group (optional)</span><input className="input" list="channel-groups" maxLength={40} placeholder="News" value={fields.category} onChange={(e) => setFields({ ...fields, category: e.target.value })} /><datalist id="channel-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist></label>
          <label className="field"><span>Guide ID</span><input className="input" maxLength={128} value={fields.guideId} onChange={(e) => setFields({ ...fields, guideId: e.target.value })} /></label>
          <label className="field"><span>Multicast address</span><input className="input" required maxLength={2048} placeholder="udp://239.1.1.5:1234" value={fields.source} onChange={(e) => setFields({ ...fields, source: e.target.value })} /></label>
          <label className="field"><span>Backup address</span><input className="input" maxLength={2048} placeholder="udp://239.1.1.5:1234" value={fields.backupSource} onChange={(e) => setFields({ ...fields, backupSource: e.target.value })} /></label>
          {fields.kind === "TV" && <label className="toggle"><input type="checkbox" checked={fields.convert} onChange={(e) => setFields({ ...fields, convert: e.target.checked })} /><span>Convert for Samsung, Android TV and phones</span></label>}
          <label className="toggle"><input type="checkbox" checked={fields.isActive} onChange={(e) => setFields({ ...fields, isActive: e.target.checked })} /><span>Show in the guest lineup</span></label>
          <div>
            {conflict && <p role="alert" className="notice notice-error">
              {currentChannel ? "This channel changed. Review the latest version before saving." : "This channel was removed. Your edits are still shown."}
              {currentChannel && <button type="button" className="btn" onClick={() => edit(currentChannel)}>Load latest version</button>}
            </p>}
            {dirty && <span className="cx-hint">Unsaved channel changes</span>}
            <button className="btn btn-primary" type="submit" disabled={!!conflict}>{editing ? "Save channel" : "Add channel"}</button>{" "}
            {(editing || dirty) && <button className="btn" type="button" onClick={() => edit(null)}>Cancel edit</button>}
          </div>
        </fieldset>
      </form>

      {manage && <GuideSync token={token}/>}
      <fieldset disabled={busy} className="form-grid">
        <legend>Import M3U</legend>
        <p className="muted">Channels with a number already in the lineup are updated. New channels start hidden. Nothing is deleted.</p>
        <label className="field"><span>M3U file</span><input key={inputs} className="input" type="file" accept=".m3u,.m3u8,audio/x-mpegurl,application/x-mpegurl" onChange={(e) => void previewM3u(e.target.files?.[0])} /></label>
        {m3u && (
          <div>
            <p>{m3u.preview.create.length} new, {m3u.preview.update.length} updated, {m3u.preview.rejected.length} skipped.</p>
            {m3u.preview.rejected.length > 0 && (
              <ul>{m3u.preview.rejected.map((r, i) => <li key={i}>Line {r.line}: {r.reason}<div className="muted">{r.text}</div></li>)}</ul>
            )}
            {m3u.preview.create.length + m3u.preview.update.length > 0 && (
              <button type="button" className="btn btn-primary" onClick={importM3u}>Import {m3u.preview.create.length + m3u.preview.update.length} channels</button>
            )}
          </div>
        )}
      </fieldset>

      <form onSubmit={sendGuide}>
        <fieldset disabled={busy} className="form-grid">
          <legend>Upload guide (XMLTV)</legend>
          <p className="muted">Set a guide ID on each channel first. A good upload replaces the whole guide. Files can be up to 8 MB.</p>
          <label className="field"><span>XMLTV file</span><input key={inputs} className="input" type="file" accept=".xml,.xmltv,application/xml,text/xml" onChange={(e) => setGuideFile(e.target.files?.[0] ?? null)} /></label>
          <button type="submit" className="btn" disabled={!guideFile}>Upload guide</button>
        </fieldset>
      </form>

      {manage && lineup && (
        <fieldset disabled={busy} className="form-grid">
          <legend>Health check network</legend>
          <label className="field">
            <span>Network interface</span>
            <select className="select" value={current} onChange={(e) => void run(async () => { await api(token, "/api/admin/iptv/settings", { method: "PUT", body: { interfaceName: e.target.value || null } }); }, "Saved.")}>
              <option value="">Not set</option>
              {missing && <option disabled value={current}>{current}, Check assignment</option>}
              {options.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          </label>
          <p className="muted">{!current ? "Pick the network that carries the multicast streams." : found === null || found === undefined ? "Interface status unknown." : found ? "Interface found." : "Interface not found."}</p>
        </fieldset>
      )}

      {manage && settings && (
        <form onSubmit={(e) => { e.preventDefault(); void run(async () => { setSettings(await api<Settings>(token, "/api/admin/iptv/settings", { method: "PUT", body: { interfaceName: settings.interfaceName, maxChannels: Number(maxText), phoneLiveTv: settings.phoneLiveTv, rewindMinutes: settings.rewindMinutes ?? 0, maxConversions: convText === "auto" ? "auto" : Number(convText) } })); }, "Saved."); }}>
          <fieldset disabled={busy} className="form-grid">
            <legend>Streaming to TVs and phones</legend>
            <label className="field"><span>Channels streaming at once</span><input className="input" type="number" min={1} max={64} required value={maxText} onChange={(e) => setMaxText(e.target.value)} /></label>
            <label className="field"><span>Converted channels at once</span><select className="input" value={convText} onChange={(e) => setConvText(e.target.value)}><option value="auto">{lineup?.streaming?.autoMaxConversions === undefined ? "Automatic" : `Automatic (${lineup.streaming.autoMaxConversions})`}</option>{Array.from({ length: 33 }, (_, n) => <option key={n} value={String(n)}>{n}</option>)}</select></label>
            <label className="field"><span>Pause and go back</span><select className="input" value={settings.rewindMinutes ?? 0} onChange={(e) => setSettings({ ...settings, rewindMinutes: Number(e.target.value) })}><option value={0}>Off</option>{[5, 15, 30].map((n) => <option key={n} value={n}>Up to {n} minutes</option>)}</select><small className="muted">For Samsung and Android TVs and phones. Kept in memory, so busy hotels may get less.</small></label>
            <label className="toggle"><input type="checkbox" checked={settings.phoneLiveTv} onChange={(e) => setSettings({ ...settings, phoneLiveTv: e.target.checked })} /><span>Live TV on guests&apos; phones</span></label>
            <div><button className="btn btn-primary" type="submit">Save streaming settings</button></div>
          </fieldset>
        </form>
      )}

      <h3>Playback (last hour)</h3>
      <p>Recovery time starts when the player retries. A moving clock alone cannot confirm sound.</p>
      {playback?.length === 0 && <p className="empty">No visible channels.</p>}
      {!!playback?.length && (
        <div className="table-wrap">
          <table className="dtable">
            <thead><tr><th scope="col">Channel</th><th scope="col">Starts</th><th scope="col">On backup</th><th scope="col">Switched to backup</th><th scope="col">Unavailable</th><th scope="col">Player recoveries</th><th scope="col">Last source error</th></tr></thead>
            <tbody>
              {playback.map((r) => (
                <tr key={r.id}>
                  <td>{r.number} {r.name}</td><td>{r.starts}</td><td>{r.backupStarts}</td><td>{r.fallbackSwitches}</td><td>{r.unavailable}</td>
                  <td>{r.lastRecovery ? <>{r.recoveries} · latest {(r.lastRecovery.elapsedMs / 1000).toFixed(2)} s
                    <br /><small>{{frame:"Picture presented",audio:"Audio decoded",clock:"Clock advanced only"}[r.lastRecovery.evidence]}{time(r.lastRecovery.at)}</small></> : "—"}</td>
                  <td>{r.lastSourceError ? `${r.lastSourceError.source === "backup" ? "Backup" : "Primary"}, ${REASON[r.lastSourceError.reason] ?? r.lastSourceError.reason}${time(r.lastSourceError.at)}` : "None"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
