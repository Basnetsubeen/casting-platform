"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import CustomPagesEditor, { type CustomPageRow } from "../../CustomPagesEditor";
import LandingEditor from "../../LandingEditor";
import MenuEditor, { type HotelMenu } from "../../MenuEditor";
import RoomGuestEditor from "../../RoomGuestEditor";
import { revision, useCmsData } from "../../hooks/useCmsData";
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

type P = { token: string };
const when = (v: string) => new Date(v).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

export const CastingPage = ({ token }: P) => <LandingEditor backendUrl={backendUrl} token={token} />;
export const Guests = ({ token }: P) => <RoomGuestEditor backendUrl={backendUrl} token={token} />;
export const Channels = () => <div className="op-iptv"><IptvPanel /></div>;
export function Assignments({ token }: P) {
  return <AssignmentsPanel token={token} canViewDevices={useCmsAuth().can("devices.view")} />;
}
export const TvDesign = ({ token, kind }: P & { kind: "class" | "theme" }) => <TvHomePanel key={kind} token={token} kind={kind} onDirty={dirtyDesign} />;
const dirtyDesign = (dirty: boolean) => guardLeaving(dirty ? UNSAVED : null);

function LoadNotice({data}:{data:{error:string;ready:boolean;reload:()=>Promise<void>}}) {
  if(data.error) return <div className="notice notice-error" role="alert">{data.error} <button className="btn btn-sm" onClick={()=>void data.reload()}>Refresh</button></div>;
  return data.ready ? null : <p role="status">Loading records…</p>;
}

export function Menus({ token }: P) {
  const data = useCmsData<HotelMenu>(token,"menus");
  return <><LoadNotice data={data}/>{data.ready && <MenuEditor backendUrl={backendUrl} token={token} menus={data.rows} onMenusUpdated={data.reload} />}</>;
}
export function CustomPages({ token }: P) {
  const data = useCmsData<CustomPageRow>(token,"pages");
  return <><LoadNotice data={data}/>{data.ready && <CustomPagesEditor backendUrl={backendUrl} token={token} pages={data.rows} onRefresh={data.reload} />}</>;
}
type Field = [key: string, label: string, kind?: "time" | "long" | "email" | "url" | "media"];
type Row = { id: string; updatedAt:string; isActive:boolean; name?:string; category?:string; phoneNumber?:string; hours?:string; description?:string; title?:string; startTime?:string; endTime?:string; location?:string; url?:string; type?:string };
const localTime = (iso: string) => { if (!iso) return ""; const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
const valueOf = (row:Row,key:string) => String(row[key as keyof Row] ?? "");
function Records({ token, collection, one, title, empty, fields, columns }: P & { collection:"services"|"schedules"|"media"; one: string; title: string; empty: string; fields: Field[]; columns: [string, (r: Row) => React.ReactNode][] }) {
  const data=useCmsData<Row>(token,collection);
  const [editing,setEditing]=useState<Row|null>(null);
  const [form,setForm]=useState<Record<string,string>>({});
  const [visible,setVisible]=useState(true);
  const [error,setError]=useState(""), [busy,setBusy]=useState(false);
  const path="/api/"+collection;
  const close=()=>{ setEditing(null);setForm({});setVisible(true);setError(""); };
  const open=(row:Row)=>{
    setEditing(row);
    setVisible(row.isActive);
    setError("");
    setForm(Object.fromEntries(fields.map(([k,,kind])=>{
      const value=valueOf(row,k);
      return [k,kind==="time"?localTime(value):value];
    })));
  };
  const run=async (method:"DELETE"|"POST"|"PUT",row:Row|null,body?:unknown)=>{
    if(busy) return;
    setBusy(true);setError("");
    try {
      await api(token,path+(row?"/"+row.id+revision(row):""),{method,body});
      if(method!=="DELETE" || editing?.id===row?.id)close();
    } catch(e) { setError((e as Error).message); }
    finally { await data.reload();setBusy(false); }
  };
  if(!data.ready)return <LoadNotice data={data}/>;
  return <>
    <LoadNotice data={data}/>
    <Panel title={(editing?"Edit ":"New ")+one}><form className="cx-pad" onSubmit={e=>{
      e.preventDefault();
      const body=Object.fromEntries(fields.map(([k,,kind])=>{
        const v=(form[k]??"").trim();
        if(kind==="media")return [k,v||"IMAGE"];
        if(collection==="media" && k==="category")return [k,v||"General"];
        if(collection==="media" && k==="description")return [k,v];
        return [k,v?(kind==="time"?new Date(v).toISOString():v):null];
      }));
      void run(editing?"PUT":"POST",editing,{...body,isActive:visible});
    }}>
      {collection==="media" && <p className="muted">External links appear in the guest catalogue. TV galleries show images only. To play videos, audio or PDFs on a TV, upload them to the library above.</p>}
      <div className="form-grid">{fields.map(([k,label,kind])=>{
        const props={className:"input",disabled:busy,required:k===fields[0][0]||k==="startTime"||kind==="url",value:form[k]??(kind==="media"?"IMAGE":""),onChange:(e:{target:{value:string}})=>setForm(f=>({...f,[k]:e.target.value}))};
        return <label key={k} className={"field"+(kind==="long"?" span-2":"")}><span>{label}</span>
          {kind==="media"?<select {...props}>{["IMAGE","VIDEO","AUDIO","DOCUMENT"].map(t=><option key={t}>{t}</option>)}</select>:kind==="long"?<textarea rows={3} {...props} />:<input type={kind==="time"?"datetime-local":kind??"text"} {...props} />}</label>;
      })}</div>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <div className="cx-actions">
        <label className="toggle"><input type="checkbox" disabled={busy} checked={visible} onChange={e=>setVisible(e.target.checked)}/> Show to guests</label>
        <span className="cx-grow"/>{editing && <button type="button" className="btn" disabled={busy} onClick={close}>Cancel</button>}
        <button className="btn btn-primary" disabled={busy||!!data.error}>{editing?"Save":"Add "+one}</button>
      </div></form></Panel>
    <Panel title={title}><Table head={[...columns.map(([h])=>h),"Visibility",""]} empty={empty}>
      {data.rows.map(r=>{
        const name=valueOf(r,fields[0][0]);
        return <tr key={r.id} style={{cursor:"default"}}>
          {columns.map(([h,show],i)=><td key={h} style={{whiteSpace:"normal"}}>{i?show(r)||"—":<strong>{show(r)}</strong>}</td>)}
          <td><span className={"status "+(r.isActive?"status-online":"status-degraded")}>{r.isActive?"Published":"Hidden"}</span></td>
          <td><div className="cx-buttons">
            <button type="button" className="btn btn-sm" disabled={busy} aria-label={"Edit "+name} onClick={()=>open(r)}>Edit</button>
            <button type="button" className="btn btn-sm btn-danger" aria-label={"Delete "+name} disabled={busy||!!data.error} onClick={()=>{if(confirm("Delete “"+name+"”?"))void run("DELETE",r);}}>Delete</button>
          </div></td></tr>;
      })}</Table></Panel>
  </>;
}
export function Services({ token }: P) {
  return <Records token={token} collection="services" one="service" title="Hotel services" empty="No services yet. Add the spa, gym, laundry or concierge."
    fields={[["name", "Name"], ["category", "Category"], ["phoneNumber", "Phone"], ["email", "Email", "email"], ["hours", "Opening hours"], ["description", "Details", "long"]]}
    columns={[["Service", (r) => r.name], ["Category", (r) => r.category], ["Phone", (r) => r.phoneNumber], ["Hours", (r) => r.hours], ["Details", (r) => r.description]]} />;
}
export function Events({ token }: P) {
  return <Records token={token} collection="schedules" one="event" title="Hotel events" empty="No events yet."
    fields={[["title", "Name"], ["location", "Place"], ["startTime", "Starts", "time"], ["endTime", "Ends", "time"], ["description", "Details", "long"]]}
    columns={[["Event", (r) => r.title], ["Starts", (r) => when(r.startTime!)], ["Ends", (r) => r.endTime && when(r.endTime)], ["Place", (r) => r.location], ["Details", (r) => r.description]]} />;
}
export function Media({ token }: P) {
  return <><MediaLibraryPanel token={token} />
    <Records token={token} collection="media" one="media link" title="External media links" empty="No external links."
      fields={[["title","Title"],["url","Media URL","url"],["type","Media type","media"],["category","Category"],["description","Description","long"]]}
      columns={[["Title",r=>r.title],["Type",r=>r.type],["Category",r=>r.category],["Source",r=>r.url && /^https?:\/\//i.test(r.url)?<a className="btn btn-sm" href={r.url} target="_blank" rel="noreferrer">Open ↗</a>:"Unavailable"]]} />
  </>;
}

export { Announcements } from "./Campaigns";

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
    "Load, 1, 5 and 15 minutes": info.host.loadAvg.map((v) => v.toFixed(2)).join(", "),
    "Free memory": size(info.host.memory.freeBytes) + " of " + size(info.host.memory.totalBytes), "Memory this service uses": size(info.runtimeMemory.rss),
    "Casting service address": info.castingProxyConfiguredUrl,
  }).map(([k, v]) => [<dt key={k}>{k}</dt>, <dd key={k + "v"}>{v}</dd>])}</dl></Panel>
    {error && <p className="notice notice-error" role="alert">These readings are old. The server isn’t answering now.</p>}</>;
}
