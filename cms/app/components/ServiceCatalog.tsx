"use client";

import { useState, useEffect } from "react";
import { Boxes, Building2, RadioTower, KeyRound, RefreshCw } from "lucide-react";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { api } from "../lib/api";
import {ServiceNetwork} from "./ServiceNetwork";
import {ImageReview,NetworkProposal} from "./ImageReview";
import type {ServiceZone} from "../lib/workload-plan";
import s from "./serviceCatalog.module.css";

const entries = {
  radius: { name: "FreeRADIUS", sub: "Network authentication", icon: KeyRound, check: "RADIUS, Status-Server" },
  snmp: { name: "SNMPv3", sub: "Container monitoring", icon: RadioTower, check: "SNMPv3, Authenticated uptime" },
  pms: { name: "PMS adapter", sub: "Hotel system integration", icon: Building2, check: "PMS, Local status API" },
};
type Service = {
  service: keyof typeof entries;
  state: string;
  detail?: string;
  starts?: number;
  checked?: string;
  since?: string;
  enabled?: boolean;
};
const endpoint = "/api/ops/services";
const date = (v?: string) =>
  v
    ? new Date(v).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : "—";
export default function ServiceCatalog() {
  const { user, token } = useCmsAuth();
  const [items, set] = useState<Service[]>(),
    [refresh, update] = useState(0),
    [busy, wait] = useState(false);
  const [error, fail] = useState(""),
    [message, tell] = useState("");
  const [change, confirm] = useState<{ id: Service["service"]; action: string }>();
  const admin = user?.role === "ADMINISTRATOR";
  useEffect(() => {
    if (!token) return;
    let active = true,
      timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const rows = await api<Service[]>(token!, endpoint);
        if (active) {
          set(rows);
          fail("");
        }
      } catch (e) {
        if (active) {
          fail((e as Error).message);
          set(undefined);
        }
      } finally {
        if (active) timer = setTimeout(load, 5000);
      }
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [token, refresh]);
  async function submit() {
    if (!change || !token || busy) return;
    wait(true);
    tell("");
    try {
      const row = await api<Service>(token, endpoint + "/" + change.id + "/" + change.action, { method: "POST" });
      tell(entries[change.id].name + ", " + change.action + " accepted. " + row.detail);
    } catch (e) {
      tell((e as Error).message);
    } finally {
      wait(false);
      confirm(undefined);
      update((i) => i + 1);
    }
  }
  return (
    <section className={s.root}>
      <header>
        <Boxes size={32} />
        <div>
          <p>Local appliance, checks refresh every 5 seconds</p>
        </div>
        <button disabled={busy} onClick={() => update((i) => i + 1)}>
          <RefreshCw size={16} /> Refresh
        </button>
      </header>
      {error ? <p role="alert">{error}</p> : !items ? <p>Checking service sockets…</p> : null}
      {message && <p role="status">{message}</p>}
      {items?.map((row) => {
        const { service: id, state } = row,
          { icon: Icon, name, sub, check } = entries[id];
        return (
          <article key={id} aria-label={name}>
            <div className={s.title}>
              <i>
                <Icon />
              </i>
              <div>
                <h2>{name}</h2>
                <p>{sub}</p>
              </div>
              <strong data-state={state}>{state}</strong>
            </div>
            <div className={s.details}>
              <div>
                <small>{check}</small>
                {row.detail ?? "Service socket unavailable"}
              </div>
              <div>
                <small>Checked</small>
                {date(row.checked)}
              </div>
              <div>
                <small>Started</small>
                {date(row.since)}
              </div>
              <div>
                <small>Starts</small>
                {row.starts ?? "—"}
              </div>
            </div>
            {admin&&<ServiceNetwork service={id} name={id}/>}
            {state === "unavailable" ? (
              <p>Check installation and the private control volume.</p>
            ) : (
              admin && (
                <footer>
                  {change?.id === id ? (
                    <>
                      <span>
                        {change.action === "stop"
                          ? "This service will stay off across reboots."
                          : change.action === "restart"
                            ? "In-flight requests may be interrupted."
                            : "The next check will verify readiness."}
                      </span>
                      <button disabled={busy} onClick={() => confirm(undefined)}>
                        Cancel
                      </button>
                      <button disabled={busy} className={s.apply} onClick={() => void submit()}>
                        Confirm {change.action}
                      </button>
                    </>
                  ) : (
                    ["start", "restart", "stop"].map((action) => (
                      <button
                        key={action}
                        disabled={!!change || busy || (action === "start" ? row.enabled : !row.enabled)}
                        title={action === "start" && row.enabled ? "Already enabled" : undefined}
                        onClick={() => {
                          confirm({ id, action });
                          tell("");
                        }}
                      >
                        {action[0].toUpperCase() + action.slice(1)}
                      </button>
                    ))
                  )}
                </footer>
              )
            )}
          </article>
        );
      })}
      <p>
        {admin
          ? "Actions control the service inside each container. Changes are audited."
          : "Only administrators can change services."}{" "}
        Checks measure local readiness. External connections need site configuration.
      </p>
      <CustomContainers />
    </section>
  );
}

type Workload = {
  serviceZone?: ServiceZone|null;
  name: string;
  image: string;
  state: string;
  health: string;
  network: string;
  memory: number;
  cpu: number;
  persistent: boolean;
  ip?:string; forwards?:Forward[]; managed?:boolean;
};
const customEndpoint = "/api/ops/workloads";

type Forward = {bind:string; host:number; target:number; protocol:"tcp"|"udp"};
type Template = Pick<Workload,"name"|"memory"|"cpu"|"persistent"|"image"> & {
  blocked?:boolean; serviceZone?: ServiceZone|null; revision:string; networks:string[]; bindings:string[];
  services: {label:string; target:number; protocol:Forward["protocol"]}[];
};
function ContainerForm({templates, busy, cancel, create}: {
  templates: Template[]; busy:boolean; cancel:()=>void; create:(spec:object)=>void;
}) {
  const [index, select] = useState(0);
  const base = templates[index];
  const [network, setNetwork] = useState(base.networks[0]);
  const [ports, setPorts] = useState<Record<number,string>>({});
  const [bind, setBind] = useState(base.bindings[0]);
  const connected = network !== "none";
  const forwards = connected ? base.services.flatMap(({target,protocol},i) =>
    ports[i] ? [{target, protocol, host:Number(ports[i]), bind}] : []) : [];
  const conflict = new Set(forwards.map(f=>f.protocol+f.host)).size !== forwards.length;
  return <form className={s.editor} onSubmit={event=>{
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (busy || conflict || base.blocked) return;
    create({template:base.name, revision:base.revision, name:data.get("name"),
      cpu:Number(data.get("cpu")), memory:Number(data.get("memory")), network,
      ip:connected ? String(data.get("ip") || "").trim() : "", forwards});
  }}>
    <h2>New custom container</h2>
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
        {base.networks.map(n=><option key={n} value={n}>{n==="none"?"Isolated · no network":n}</option>)}</select></label>
      {connected && base.serviceZone && <input type="hidden" name="ip" value={base.serviceZone.zone.address.split("/")[0]}/>}
      {connected && !base.serviceZone && <label>Static IPv4 (optional)<input name="ip" key={network} placeholder="Assign automatically" maxLength={15}/></label>}
      {connected && base.bindings.length>0 && <label>Forward on<select value={bind} onChange={e=>setBind(e.target.value)}>
        {base.bindings.map(a=><option key={a} value={a}>{a==="127.0.0.1"?"Appliance only · "+a:a}</option>)}</select></label>}
    </fieldset>
    <p>{!connected ? "No inbound or outbound connections." : "Peers on this network can reach the container directly. Leave host ports blank for internal use only."}</p>
    {base.serviceZone && <NetworkProposal key={base.revision} name={base.name} spec={base.serviceZone}/>}
    {connected && !base.serviceZone && <fieldset disabled={busy}>{base.services.map((svc,i)=><label key={i}>
      {svc.label} · {svc.protocol.toUpperCase()} {svc.target}
      {base.bindings.length>0 && <input aria-label={svc.label+" host port"} type="number" min={20000} max={29999} placeholder="Host port 20000–29999" value={ports[i]||""}
        onChange={e=>setPorts({...ports,[i]:e.target.value})}/>}
    </label>)}</fieldset>}
    {base.blocked&&<p role="alert">New containers from this image are blocked. Review image monitoring for package findings.</p>}
    {conflict && <p role="alert">Use a different host port for each service on this protocol.</p>}
    {forwards.map((f,i)=><p key={i}>{f.bind}:{f.host} → {f.target}/{f.protocol} on the appliance</p>)}
    <footer><button type="button" disabled={busy} onClick={cancel}>Cancel</button>
      <button disabled={busy||conflict||base.blocked} className={s.apply}>Create stopped container</button></footer>
  </form>;
}
function CustomContainers() {
  const [templates, list] = useState<Template[]>([]);
  const [editing, edit] = useState(false);
  const [notice, notify] = useState("");
  const [catalogError, warn] = useState(false);
  const { user, token } = useCmsAuth();
  const [rows, setRows] = useState<Workload[] | null>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [version, refresh] = useState(0);
  const [selection, choose] = useState<{ name: string; action: string }>();
  const admin = user?.role === "ADMINISTRATOR";
  useEffect(() => {
    if (!token || busy) return;
    let gone = false;
    const load = async () => {
      try {
        const data = await api<Workload[]>(token, customEndpoint);
        if (!gone) setRows(data);
        if (admin && !editing) {
          try {
            const options = await api<Template[]>(token, customEndpoint + "/templates");
            if (!gone) { list(options); warn(false); }
          } catch { if (!gone) { list([]); warn(true); } }
        }
      } catch {
        if (!gone) setRows(null);
      }
    };
    void load();
    const timer = setInterval(load, 30000);
    return () => { gone = true; clearInterval(timer); };
  }, [token, busy, version, admin, editing]);

  async function create(spec:object) {
    if (!token || busy) return;
    setBusy(true); setError(""); notify("");
    try {
      setRows(await api<Workload[]>(token, customEndpoint, {method:"POST",body:spec}));
      edit(false); notify("Container created. Select Start to run its services.");
    } catch(e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  async function submit() {
    if (!token || !selection || busy) return;
    setBusy(true);
    setError(""); notify("");
    try {
      setRows(await api<Workload[]>(token, customEndpoint + "/" + selection.name + "/" + selection.action, {method:"POST"}));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); choose(undefined); }
  }

  return (
    <>
      <header>
        <Boxes size={28} />
        <div><h2>Custom containers</h2><p>Approved appliance images, updates every 30 seconds</p></div>
        <button disabled={busy} onClick={() => refresh(v => v + 1)}>Refresh</button>
        {admin && <button className={s.apply} disabled={busy || !!selection || editing || !rows || !templates.length}
          onClick={()=>{edit(true);notify("");setError("")}}>Create container</button>}
      </header>
      {notice && <p role="status">{notice}</p>}
      {admin && !editing && <ImageReview version={version} refresh={()=>{list([]);refresh(v=>v+1)}}/>}
      {admin && rows && !templates.length && <p role="status">{catalogError ? "Template catalog unavailable. Check the manager version." : "A site administrator must approve a template before creating a container."}</p>}
      {editing && templates.length>0 && <ContainerForm templates={templates} busy={busy} create={create} cancel={()=>{edit(false);setError("")}}/>}
      {error && <p role="alert">{error}</p>}
      {rows === null ? <p className="notice" role="status">Custom containers are unavailable. Check the appliance workload manager, then refresh.</p>
        : !rows ? <p>Checking custom containers…</p>
        : !rows.length && <p>No custom containers registered.</p>}
      {admin && <details className={s.instructions}>
        <summary>Advanced host profiles and persistent storage</summary>
        <p>For reusable images, install a reviewed policy in <code>/srv/casting/workloads/templates</code> on the appliance. For a single profile, load a trusted Linux image. Set its full image ID, resources and service identity in a local JSON profile. Then run <code>casting-workloads approve profile.json</code> as root and refresh this list.</p>
        <p>Only approved profiles can be deployed here. Virtual disks such as vSZ require a separate hypervisor.</p>
      </details>}
      {rows?.map(row => {
        const running = ["running","restarting"].includes(row.state);
        const actions = row.state === "approved" ? (row.managed ? ["deploy","remove"] : ["deploy"]) :
          ["exited","created"].includes(row.state) || running ? ["start","restart","stop","remove"] : [];
        return <article key={row.name} aria-label={row.name}>
          <div className={s.title}><h2>{row.name}</h2><strong data-state={row.health === "none" ? row.state : row.health}>
            {row.state}{row.health !== "none" && ", " + row.health}</strong></div>
          <div className={s.details}>
            <div><small>Image ID</small><code title={row.image}>{row.image.slice(7,19)}</code></div>
            <div><small>Network</small>{row.network} {row.ip}</div>
            <div><small>Limits</small>{row.cpu} CPU, {row.memory} MiB</div>
            <div><small>Storage</small>{row.persistent ? "Persistent" : "Temporary"}</div>
          </div>
          {admin && <ServiceNetwork name={row.name} fixed={row.serviceZone?.zone} network={row.network}/>}
          {admin && row.serviceZone && <NetworkProposal name={row.name} spec={row.serviceZone}/>}
          {row.network !== "none" && !row.serviceZone && <p>Network name · hotel-addon-{row.name}</p>}
          {row.forwards?.map(f=><p key={f.protocol+f.host}>{f.bind}:{f.host} → {f.target}/{f.protocol}</p>)}
          {row.state === "blocked" && <p role="alert">Container identity mismatch. Inspect the host before making changes.</p>}
          {admin && actions.length > 0 && <footer>
            {selection?.name === row.name ? <>
              <span>{selection.action === "remove" ? (row.managed ? "Delete this container and its settings. Retain any data volume." : "Keep the profile and named data volume.") : "Apply to " + row.name + "?"}</span>
              <button disabled={busy} onClick={() => choose(undefined)}>Cancel</button>
              <button disabled={busy} className={s.apply} onClick={() => void submit()}>Confirm {selection.action}</button>
            </> : actions.map(action => <button key={action} disabled={busy || !!selection || editing || (action !== "deploy" && (["start","remove"].includes(action) ? running : !running))}
              onClick={() => choose({name:row.name,action})}>{action === "deploy" ? "Deploy and start" : action[0].toUpperCase() + action.slice(1)}</button>)}
          </footer>}
        </article>;
      })}
    </>
  );
}
