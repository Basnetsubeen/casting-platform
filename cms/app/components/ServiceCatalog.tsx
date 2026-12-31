"use client";

import Link from "next/link";
import { useState, useEffect } from "react";
import { Boxes, Building2, RadioTower, KeyRound, RefreshCw } from "lucide-react";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { api } from "../lib/api";
import {ServiceNetwork} from "./ServiceNetwork";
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
      <p>Your own containers are under <Link href="/network/containers">Network, Containers</Link>.</p>
    </section>
  );
}
