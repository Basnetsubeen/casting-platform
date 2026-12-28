"use client";

import { useState, useEffect } from "react";
import { Boxes, Building2, RadioTower, KeyRound, RefreshCw } from "lucide-react";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { api } from "../lib/api";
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
                    (row.enabled ? ["restart", "stop"] : ["start"]).map((action) => (
                      <button
                        key={action}
                        disabled={!!change || busy}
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
  name: string;
  image: string;
  state: string;
  health: string;
  network: string;
  memory: number;
  cpu: number;
  persistent: boolean;
};
const customEndpoint = "/api/ops/workloads";

function CustomContainers() {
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
      } catch {
        if (!gone) setRows(null);
      }
    };
    void load();
    const timer = setInterval(load, 30000);
    return () => { gone = true; clearInterval(timer); };
  }, [token, busy, version]);

  async function submit() {
    if (!token || !selection || busy) return;
    setBusy(true);
    setError("");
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
      </header>
      {error && <p role="alert">{error}</p>}
      {rows === null ? <p className="notice" role="status">Custom containers are unavailable. Check the appliance workload manager, then refresh.</p>
        : !rows ? <p>Checking custom containers…</p>
        : !rows.length && <p>No custom containers registered.</p>}
      {admin && <details className={s.instructions}>
        <summary>Register a container image</summary>
        <p>On the appliance, load a trusted Linux AMD64 image. Set its full image ID, resources and service identity in a local JSON profile. Then run <code>casting-workloads approve profile.json</code> as root and refresh this list.</p>
        <p>Only approved profiles can be deployed here. Virtual disks such as vSZ require a separate hypervisor.</p>
      </details>}
      {rows?.map(row => {
        const actions = row.state === "approved" ? ["deploy"] :
          ["exited","created"].includes(row.state) ? ["start", "remove"] :
          ["running","restarting"].includes(row.state) ? ["restart","stop"] : [];
        return <article key={row.name} aria-label={row.name}>
          <div className={s.title}><h2>{row.name}</h2><strong data-state={row.health === "none" ? row.state : row.health}>
            {row.state}{row.health !== "none" && ", " + row.health}</strong></div>
          <div className={s.details}>
            <div><small>Image ID</small><code title={row.image}>{row.image.slice(7,19)}</code></div>
            <div><small>Network</small>{row.network}</div>
            <div><small>Limits</small>{row.cpu} CPU, {row.memory} MiB</div>
            <div><small>Storage</small>{row.persistent ? "Persistent" : "Temporary"}</div>
          </div>
          {row.state === "blocked" && <p role="alert">Container identity mismatch. Inspect the host before making changes.</p>}
          {admin && actions.length > 0 && <footer>
            {selection?.name === row.name ? <>
              <span>{selection.action === "remove" ? "Keep the profile and named data volume." : "Apply to " + row.name + "?"}</span>
              <button disabled={busy} onClick={() => choose(undefined)}>Cancel</button>
              <button disabled={busy} className={s.apply} onClick={() => void submit()}>Confirm {selection.action}</button>
            </> : actions.map(action => <button key={action} disabled={busy || !!selection}
              onClick={() => choose({name:row.name,action})}>{action[0].toUpperCase() + action.slice(1)}</button>)}
          </footer>}
        </article>;
      })}
    </>
  );
}
