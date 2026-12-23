"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import CustomPagesEditor from "../../CustomPagesEditor";
import LandingEditor from "../../LandingEditor";
import MenuEditor from "../../MenuEditor";
import RoomGuestEditor from "../../RoomGuestEditor";
import { useCmsData } from "../../hooks/useCmsData";
import { useSiteConfig, type SitePayload } from "../../hooks/useSiteConfig";
import { useSystemInfo } from "../../hooks/useSystemInfo";
import { api } from "../../lib/api";
import { backendUrl } from "../../lib/cms-config";
import { guardLeaving } from "../../lib/leave";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { Panel, Table } from "../gateway/kit";
import IptvPanel from "../iptv/IptvPanel";
import MediaLibraryPanel from "../media/MediaLibraryPanel";
import AssignmentsPanel from "../tv/AssignmentsPanel";
import TvHomePanel from "../tv/TvHomePanel";
import { UNSAVED } from "../tv/types";
import PortalDesignPanel from "../wifi/PortalDesignPanel";

type P = { token: string };
const when = (v: string) => new Date(v).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

export const CastingPage = ({ token }: P) => <LandingEditor backendUrl={backendUrl} token={token} />;
export const Guests = ({ token }: P) => <RoomGuestEditor backendUrl={backendUrl} token={token} />;
export const Channels = () => <div className="op-iptv"><IptvPanel /></div>;
export const Portals = () => <div className="portal-studio"><PortalDesignPanel /></div>;
export function Assignments({ token }: P) {
  return <AssignmentsPanel token={token} canViewDevices={useCmsAuth().can("devices.view")} />;
}
export const TvDesign = ({ token, kind }: P & { kind: "class" | "theme" }) => <TvHomePanel key={kind} token={token} kind={kind} onDirty={dirtyDesign} />;
const dirtyDesign = (dirty: boolean) => guardLeaving(dirty ? UNSAVED : null);

export function Menus({ token }: P) {
  const data = useCmsData(token);
  return <MenuEditor backendUrl={backendUrl} token={token} menus={data.menus} onMenusUpdated={data.reloadMenus} />;
}
export function CustomPages({ token }: P) {
  const data = useCmsData(token);
  return <CustomPagesEditor backendUrl={backendUrl} token={token} pages={data.pages} onRefresh={data.loadAllData} />;
}
type Field = [key: string, label: string, kind?: "time" | "long" | "email"];
type Row = { id: string } & Record<string, string | null | undefined>;
const localTime = (iso?: string | null) => { if (!iso) return ""; const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
/** A list of guest-facing records with one form that adds and edits them. The first field, and any starting time, is required. */
function Records({ token, path, one, title, empty, fields, rows, reload, columns }: P & { path: string; one: string; title: string; empty: string; fields: Field[]; rows: Row[]; reload: () => void | Promise<void>; columns: [string, (r: Row) => React.ReactNode][] }) {
  const [editing, setEditing] = useState<string | null>(null), [form, setForm] = useState<Record<string, string>>({}), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const needed = [fields[0][0], "startTime"].filter((k) => fields.some(([f]) => f === k));
  const close = () => { setEditing(null); setForm({}); };
  const open = (r: Row) => { setEditing(r.id); setForm(Object.fromEntries(fields.map(([k, , kind]) => [k, kind === "time" ? localTime(r[k]) : r[k] ?? ""]))); };
  const run = async (method: string, url: string, body?: unknown) => { setBusy(true); setError(""); try { await api(token, url, { method, body }); close(); await reload(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  return <>
    <Panel title={(editing ? "Edit " : "New ") + one}><form className="cx-pad" onSubmit={(e) => { e.preventDefault();
      const body = Object.fromEntries(fields.map(([k, , kind]) => { const v = (form[k] ?? "").trim(); return [k, v ? (kind === "time" ? new Date(v).toISOString() : v) : null]; }));
      void run(editing ? "PUT" : "POST", path + (editing ? "/" + editing : ""), body); }}>
      <div className="form-grid">{fields.map(([k, label, kind]) => { const props = { className: "input", required: needed.includes(k), value: form[k] ?? "", onChange: (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value })) };
        return <label key={k} className={"field" + (kind === "long" ? " span-2" : "")}><span>{label}</span>{kind === "long" ? <textarea rows={3} {...props} /> : <input type={kind === "time" ? "datetime-local" : kind ?? "text"} {...props} />}</label>; })}</div>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <div className="cx-actions"><span className="cx-grow" />{editing && <button type="button" className="btn" onClick={close}>Cancel</button>}<button className="btn btn-primary" disabled={busy || needed.some((k) => !form[k]?.trim())}>{editing ? "Save" : "Add " + one}</button></div></form></Panel>
    <Panel title={title}><Table head={[...columns.map(([h]) => h), ""]} empty={empty}>
      {rows.map((r) => { const name = r[fields[0][0]] ?? ""; return <tr key={r.id} style={{ cursor: "default" }}>{columns.map(([h, show], i) => <td key={h} style={{ whiteSpace: "normal" }}>{i ? show(r) || "—" : <strong>{show(r)}</strong>}</td>)}
        <td><div className="cx-buttons"><button type="button" className="btn btn-sm" aria-label={"Edit " + name} onClick={() => open(r)}>Edit</button>
          <button type="button" className="btn btn-sm btn-danger" aria-label={"Delete " + name} disabled={busy} onClick={() => { if (confirm("Delete “" + name + "”?")) void run("DELETE", path + "/" + r.id); }}>Delete</button></div></td></tr>; })}</Table></Panel>
  </>;
}
export function Services({ token }: P) {
  const data = useCmsData(token);
  return <Records token={token} path="/api/services" one="service" title="Shown to guests" empty="No services yet. Add the spa, gym, laundry or concierge." rows={data.services} reload={data.loadAllData}
    fields={[["name", "Name"], ["category", "Category"], ["phoneNumber", "Phone"], ["email", "Email", "email"], ["hours", "Opening hours"], ["description", "Details", "long"]]}
    columns={[["Service", (r) => r.name], ["Category", (r) => r.category], ["Phone", (r) => r.phoneNumber], ["Hours", (r) => r.hours], ["Details", (r) => r.description]]} />;
}
export function Events({ token }: P) {
  const data = useCmsData(token);
  return <Records token={token} path="/api/schedules" one="event" title="Shown to guests" empty="No events yet." rows={data.schedules} reload={data.loadAllData}
    fields={[["title", "Name"], ["location", "Place"], ["startTime", "Starts", "time"], ["endTime", "Ends", "time"], ["description", "Details", "long"]]}
    columns={[["Event", (r) => r.title], ["Starts", (r) => when(r.startTime!)], ["Ends", (r) => r.endTime && when(r.endTime)], ["Place", (r) => r.location], ["Details", (r) => r.description]]} />;
}
export function Media({ token }: P) {
  const data = useCmsData(token);
  return <><MediaLibraryPanel token={token} />
    {!!data.media.length && <Panel title="Media from the hotel’s database" note="Read-only here."><div className="cx-media">
      {data.media.map((m) => <figure key={m.id}>{m.type === "IMAGE" ? <img src={m.url} alt="" loading="lazy" /> : <span aria-hidden>▶</span>}<figcaption><strong>{m.title}</strong><small>{m.category} · {m.type === "IMAGE" ? "Image" : "Video"}</small></figcaption></figure>)}</div></Panel>}</>;
}

const PRIORITY: [string, string][] = [["LOW", "Low"], ["NORMAL", "Normal"], ["HIGH", "High"], ["URGENT", "Urgent"]];
export function Announcements({ token }: P) {
  const data = useCmsData(token), a = data.newAnnouncement;
  return <>
    <Panel title="New announcement"><form className="cx-pad" onSubmit={(e) => { e.preventDefault(); void data.handleAddAnnouncement(); }}>
      <div className="form-grid">
        <label className="field"><span>Title</span><input className="input" required value={a.title} onChange={(e) => data.setNewAnnouncement({ ...a, title: e.target.value })} /></label>
        <label className="field"><span>Importance</span><select className="input" value={a.priority} onChange={(e) => data.setNewAnnouncement({ ...a, priority: e.target.value })}>{PRIORITY.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <label className="field span-2"><span>Message</span><textarea className="input" rows={3} value={a.message} onChange={(e) => data.setNewAnnouncement({ ...a, message: e.target.value })} /></label>
      </div>
      {data.announcementError && <p className="notice notice-error" role="alert">{data.announcementError}</p>}
      <div className="cx-actions"><span className="cx-grow" /><button className="btn btn-primary">Show on TVs</button></div></form></Panel>
    <Panel title="Showing now"><Table head={["Title", "Message", "Importance", ""]} empty="No announcements on the TVs.">
      {data.announcements.map((v) => <tr key={v.id} style={{ cursor: "default" }}><td><strong>{v.title}</strong></td><td style={{ whiteSpace: "normal" }}>{v.message}</td><td>{PRIORITY.find(([id]) => id === v.priority)?.[1] ?? v.priority}</td>
        <td><button type="button" className="btn btn-sm btn-danger" aria-label={"Remove " + v.title} onClick={() => { if (confirm("Remove “" + v.title + "” from every TV?")) void data.handleDeleteAnnouncement(v.id); }}>Remove</button></td></tr>)}</Table></Panel>
  </>;
}

type Model = NonNullable<SitePayload["tvInventory"]>[number];
export function Models({ token }: P) {
  const site = useSiteConfig(token);
  const [touched, setTouched] = useState(false);
  useEffect(() => { guardLeaving(touched ? UNSAVED : null); return () => guardLeaving(null); }, [touched]);
  const rows = site.payload.tvInventory ?? [];
  const set = (next: Model[]) => { setTouched(true); site.setPayload((old) => ({ ...old, tvInventory: next })); };
  const field = (i: number, key: "modelCode" | "cloneZipName" | "firmwareNote", label: string, placeholder = "") =>
    <td><input className="input" aria-label={label + " " + (i + 1)} placeholder={placeholder} value={rows[i][key] ?? ""} onChange={(e) => set(rows.map((r, j) => j === i ? { ...r, [key]: e.target.value } : r))} /></td>;
  if (!site.loaded) return <p className="muted">Loading…</p>;
  return <Panel title="Approved models" note={<>A reference list for whoever installs TVs. Live status for each set is under <Link href="/iptv/tvs">TVs</Link>.</>}
    action={<button type="button" className="btn btn-sm" onClick={() => set([...rows, { vendor: "Samsung", modelCode: "" }])}>Add model</button>}>
    <Table head={["Brand", "Model", "Clone file", "Firmware note", ""]} empty="No models yet.">
      {rows.map((r, i) => <tr key={i} style={{ cursor: "default" }}><td><select className="select" aria-label={"Brand " + (i + 1)} value={r.vendor} onChange={(e) => set(rows.map((v, j) => j === i ? { ...v, vendor: e.target.value } : v))}>{["Samsung", "LG", "Philips", "Sony", "Hisense", "Other"].map((v) => <option key={v}>{v}</option>)}</select></td>
        {field(i, "modelCode", "Model")}{field(i, "cloneZipName", "Clone file", "Name of the file you keep")}{field(i, "firmwareNote", "Firmware note")}
        <td><button type="button" className="btn btn-sm btn-danger" aria-label={"Remove model " + (i + 1)} onClick={() => set(rows.filter((_, j) => j !== i))}>Remove</button></td></tr>)}</Table>
    <div className="cx-actions cx-pad"><span role="status">{site.saveMessage}</span><span className="cx-grow" /><button type="button" className="btn btn-primary" disabled={!touched || site.saving} onClick={() => void site.save().then((ok) => { if (ok) setTouched(false); })}>{site.saving ? "Saving…" : "Save"}</button></div>
  </Panel>;
}

const size = (n: number) => n < 1024 ** 3 ? (n / 1024 ** 2).toFixed(0) + " MB" : (n / 1024 ** 3).toFixed(1) + " GB";
export const uptime = (s: number) => s >= 86_400 ? Math.floor(s / 86_400) + " d " + Math.floor((s % 86_400) / 3600) + " h" : Math.floor(s / 3600) + " h " + Math.floor((s % 3600) / 60) + " min";
export function Server({ token }: P) {
  const { info, error } = useSystemInfo(token);
  if (!info) return <p className={error ? "notice notice-error" : "muted"} role={error ? "alert" : undefined}>{error ? "The server isn’t answering." : "Loading…"}</p>;
  return <><Panel title="Server"><dl className="facts cx-pad">{Object.entries({
    Release: info.release, "Running for": uptime(info.process.uptimeSeconds), Name: info.host.hostname, System: info.host.platform + ", Node " + info.process.node,
    "Load, 1, 5 and 15 minutes": info.host.loadAvg.map((v) => v.toFixed(2)).join(" · "),
    "Free memory": size(info.host.memory.freeBytes) + " of " + size(info.host.memory.totalBytes), "Memory this service uses": size(info.runtimeMemory.rss),
    "Casting service address": info.castingProxyConfiguredUrl,
  }).map(([k, v]) => [<dt key={k}>{k}</dt>, <dd key={k + "v"}>{v}</dd>])}</dl></Panel>
    {error && <p className="notice notice-error" role="alert">These readings are old. The server isn’t answering now.</p>}</>;
}
