import { useState } from "react";
import type { Forward, Workload } from "../../lib/containers";
import type { ServiceZone } from "../../lib/workload-plan";
import Drawer from "../Drawer";
import { NetworkProposal } from "../ImageReview";
import s from "../serviceCatalog.module.css";

export type Template = Pick<Workload,"name"|"memory"|"cpu"|"persistent"|"image"> & {
  blocked?:boolean; serviceZone?: ServiceZone|null; revision:string; networks:string[]; bindings:string[];
  services: {label:string; target:number; protocol:Forward["protocol"]}[];
};
export default function NewContainer({templates, busy, error, cancel, create}: {
  templates: Template[]; busy:boolean; error:string; cancel:()=>void; create:(spec:object)=>void;
}) {
  const [index, select] = useState(0);
  const base = templates[index];
  const [network, setNetwork] = useState(base.networks[0]);
  const [ports, setPorts] = useState<Record<number,string>>({});
  const [bind, setBind] = useState(base.bindings[0]);
  // Its network and address are chosen afterwards, and the gateway's policies decide who reaches it.
  const later = network === "console", connected = network !== "none" && !later;
  const forwards = connected ? base.services.flatMap(({target,protocol},i) =>
    ports[i] ? [{target, protocol, host:Number(ports[i]), bind}] : []) : [];
  const conflict = new Set(forwards.map(f=>f.protocol+f.host)).size !== forwards.length;
  return <Drawer title="New container" onClose={cancel}><form className={s.editor} onSubmit={event=>{
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (busy || conflict || base.blocked) return;
    create({template:base.name, revision:base.revision, name:data.get("name"),
      cpu:Number(data.get("cpu")), memory:Number(data.get("memory")), network,
      ip:connected ? String(data.get("ip") || "").trim() : "", forwards});
  }}>
    <p>Choose a reviewed image. You can check the settings before starting it.</p>
    <fieldset disabled={busy}>
      <label>Service template<select value={index} onChange={e=>{
        const i = Number(e.target.value);
        select(i); setNetwork(templates[i].networks[0]); setPorts({}); setBind(templates[i].bindings[0]);
      }}>{templates.map((t,i)=><option key={t.name} value={i}>{t.name}</option>)}</select></label>
      <label>Container name<input name="name" placeholder="pms-east" required maxLength={40} pattern="[a-z][a-z0-9\\-]{0,39}" title="Start with a lowercase letter. Use lowercase letters, numbers and hyphens." /></label>
      <label>Memory (MiB)<input key={"mem"+index} name="memory" type="number" required min={32} max={base.memory} defaultValue={base.memory}/></label>
      <label>CPU cores<input key={"cpu"+index} name="cpu" type="number" required min={.1} max={base.cpu} step="any" defaultValue={base.cpu}/></label>
    </fieldset>
    <p>Image {base.image.slice(7,19)} · {base.persistent ? "Persistent volume" : "Temporary storage"} · Non-root</p>
    <h2>Network &amp; services</h2>
    <fieldset disabled={busy}>
      <label>Service network<select value={network} onChange={e=>{setNetwork(e.target.value);setPorts({})}}>
        {base.networks.map(n=><option key={n} value={n}>{n==="none"?"No network":n==="console"?"A container network of this gateway":n}</option>)}</select></label>
      {connected && base.serviceZone && <input type="hidden" name="ip" value={base.serviceZone.zone.address.split("/")[0]}/>}
      {connected && !base.serviceZone && <label>Static IPv4 (optional)<input name="ip" key={network} placeholder="Assign automatically" maxLength={15}/></label>}
      {connected && base.bindings.length>0 && <label>Forward on<select value={bind} onChange={e=>setBind(e.target.value)}>
        {base.bindings.map(a=><option key={a} value={a}>{a==="127.0.0.1"?"Appliance only · "+a:a}</option>)}</select></label>}
    </fieldset>
    <p>{later ? "Choose the network and address after you create it. Policies decide who can reach it." : !connected ? "No inbound or outbound connections." : "Peers on this network can reach the container directly. Leave host ports blank for internal use only."}</p>
    {base.serviceZone && <NetworkProposal key={base.revision} name={base.name} spec={base.serviceZone}/>}
    {connected && !base.serviceZone && <fieldset disabled={busy}>{base.services.map((svc,i)=><label key={i}>
      {svc.label} · {svc.protocol.toUpperCase()} {svc.target}
      {base.bindings.length>0 && <input aria-label={svc.label+" host port"} type="number" min={20000} max={29999} placeholder="Host port 20000–29999" value={ports[i]||""}
        onChange={e=>setPorts({...ports,[i]:e.target.value})}/>}
    </label>)}</fieldset>}
    {base.blocked&&<p role="alert">New containers from this image are blocked. Review image monitoring for package findings.</p>}
    {conflict && <p role="alert">Use a different host port for each service on this protocol.</p>}
    {forwards.map((f,i)=><p key={i}>{f.bind}:{f.host} → {f.target}/{f.protocol} on the appliance</p>)}
    {error && <p role="alert">{error}</p>}
    <footer><button type="button" disabled={busy} onClick={cancel}>Cancel</button>
      <button disabled={busy||conflict||base.blocked} className={s.apply}>Create stopped container</button></footer>
  </form></Drawer>;
}
