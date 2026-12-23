"use client";

import { useState, useEffect, useCallback } from "react";
import { Activity, Cable, Download, Upload, RefreshCw, Route, ShieldCheck, History, Save, Plus, ArrowRight, Network } from "lucide-react";
import { api } from "../lib/api";
import GatewayTools from "./GatewayTools";
import s from "./gateway.module.css";

const roles = {
  WAN: "WAN uplink",
  HOTSPOT: "Guest Wi-Fi",
  CORPORATE: "Staff network",
  MGMT: "Management port",
  IPTV: "IPTV / Cast",
  VLAN_TRUNK: "IPTV trunk",
  PMS: "PMS",
  LAN: "Private LAN",
  SPARE: "Unused",
};
type Role = keyof typeof roles;
type Port = {
  portId: string;
  interfaceName: string;
  role: Role;
  mode: "ACCESS" | "TRUNK";
  vlanIds: number[];
  tags?: { id: number; subnet: string; pool?: { start: string; end: string; lease: number } }[];
  uplink?: { target: string; port: number; weight: number; tier: number };
  qos?: { downKbps: number; upKbps: number; priorityKbps: number };
  preAuthHttps?: string[];
  preAuthSites?: string[];
  subnet?: string;
  internet?: boolean;
  staticWan?: { address: string; gateway: string; dns: string[] };
  pool?: { start: string; end: string; lease: number };
};
type Plan = {
  version: 2;
  ports: Port[];
  guestDns?: { servers?: string[]; names?: { name: string; address: string }[] };
  addressLists?: { name: string; entries: string[] }[];
  routes: { alternate?: string; destination: string; gateway: string; metric: number; portId: string }[];
  rules: {
    destinationList?: string;
    action: "accept" | "drop";
    from: string;
    to: string;
    port: number;
    protocol: "tcp" | "udp";
  }[];
  forwards?: { name: string; protocol: "tcp" | "udp"; port: number; to: string; toPort: number; sources?: string[] }[];
};
type State = {
  sampledAt: number;
  uplinks?: {
    links: {
      id: string;
      healthy: boolean;
      active: boolean;
      latency: number | null;
      successes: number;
      failures: number;
      checked: number;
    }[];
    lastChange: number;
    error: string | null;
  };
  draft: null | { id: string; actor: string; time: number; stale: boolean; plan: Plan };
  simulation: boolean;
  legacy: boolean;
  config: Plan;
  base: string;
  pending: null | { id: string; actor: string; deadline: number };
  ports: {
    counters?: { rx: number; tx: number; drops: number } | null;
    portId: string;
    mac: string;
    state: string;
    speed: string;
    present: boolean;
  }[];
  history: { time: number; actor: string; changes: string[]; event: string }[];
};
type Preview = { changes: string[]; files: { filename: string; content: string }[]; firewall: string };
const tabs = [
  ["Interfaces", Cable],
  ["Routing", Route],
  ["Firewall", ShieldCheck],
  ["History", History],
  ["Live topology", Network],
  ["Troubleshoot", Activity],
] as const;
const endpoint = "/api/network/gateway";
const label = (p: Port) => p.portId.replace("port", "Port ") + " · " + roles[p.role];
const describe = (p: Port) =>
  p.subnet ||
  p.staticWan?.address ||
  (p.role === "WAN" ? "DHCP" : p.role === "MGMT" ? "10.254.254.0/24" : p.tags ? "VLAN " + p.vlanIds.join(", ") : "Unassigned");
function address(subnet: string, offset: number) {
  const [ip, bits] = subnet.split("/");
  const n =
    ip.split(".").reduce((total, v) => total * 256 + Number(v), 0) +
    (offset < 0 ? 2 ** (32 - Number(bits)) + offset : offset);
  return [24, 16, 8, 0].map((i) => (n >>> i) & 255).join(".");
}
function assign(d: Plan, p: Port, role: Role) {
  if (role === p.role) return;
  const holder = ["CORPORATE", "PMS", "MGMT"].includes(role) ? d.ports.find((v) => v.role === role) : undefined;
  const move = (v: Port, id: string) => ({ ...v, portId: id, interfaceName: id });
  if (holder) {
    const swap = (id: string) => (id === holder.portId ? p.portId : id === p.portId ? holder.portId : id);
    d.ports = d.ports.map((v) =>
      v === p ? move(holder, p.portId) : v === holder ? move(p, holder.portId) : v,
    );
    d.routes.forEach((r) => (r.portId = swap(r.portId)));
    d.rules.forEach((r) => {
      r.from = swap(r.from);
      r.to = swap(r.to);
    });
    return;
  }
  const port: Port = { portId: p.portId, interfaceName: p.portId, role, mode: "ACCESS", vlanIds: [] };
  let octet = ({ PMS: 50, HOTSPOT: 20, IPTV: 30, LAN: 60, CORPORATE: 40 } as Partial<Record<Role, number>>)[
    role
  ];
  const occupied = d.ports
    .filter((v) => v !== p)
    .flatMap((v) => [v.subnet, ...(v.tags ?? []).map((t) => t.subnet)]);
  while (octet && octet < 254 && occupied.includes("10.10." + octet + ".0/24")) octet++;
  if (octet) port.subnet = "10.10." + octet + ".0/24";
  if (role === "VLAN_TRUNK") {
    port.mode = "TRUNK";
    let id = 30;
    while (
      id < 254 &&
      (occupied.includes("10.10." + id + ".0/24") || d.ports.some((v) => v.vlanIds.includes(id)))
    )
      id++;
    port.tags = [{ id, subnet: "10.10." + id + ".0/24" }];
    port.vlanIds = [id];
  }
  if (["CORPORATE", "HOTSPOT", "IPTV", "LAN"].includes(role))
    port.internet = ["CORPORATE", "HOTSPOT"].includes(role);
  d.ports[d.ports.indexOf(p)] = port;
  const wans = d.ports.filter((v) => v.role === "WAN");
  for (const w of wans) {
    if (wans.length === 1) delete w.uplink;
    else {
      w.staticWan ??= { address: "", gateway: "", dns: [""] };
      w.uplink ??= { target: "", port: 443, tier: 1, weight: 1 };
    }
  }
}
// People paste addresses from the browser bar or write *.example.com. The name alone already covers its subdomains.
const site = (x: string) => x.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^\*\./, "");
function setDns(d: Plan, change: (dns: NonNullable<Plan["guestDns"]>) => void) {
  const dns = d.guestDns ?? {};
  change(dns);
  if (!dns.servers?.length) delete dns.servers;
  if (!dns.names?.length) delete dns.names;
  if (Object.keys(dns).length) d.guestDns = dns;
  else delete d.guestDns;
}
function Field({
  title,
  value,
  change,
  hint,
}: {
  title: string;
  value: string | number;
  change: (v: string) => void;
  hint?: string;
}) {
  return (
    <label>
      {title}
      <input
        value={value}
        type={typeof value === "number" ? "number" : "text"}
        spellCheck={false}
        placeholder={hint}
        onChange={(e) => change(e.target.value)}
      />
    </label>
  );
}
type Reach = { address: string; sent: number; received: number; averageMs: number | null; hops: (string | null)[] };
function ConnectionTest({ token }: { token: string }) {
  const [target, setTarget] = useState(""),
    [busy, work] = useState(false),
    [error, fail] = useState(""),
    [result, show] = useState<Reach>();
  const run = async () => {
    work(true);
    fail("");
    show(undefined);
    try {
      show(await api<Reach>(token, endpoint + "/reach", { method: "POST", body: { target: site(target).split("/")[0] } }));
    } catch (e) {
      fail((e as Error).message);
    } finally {
      work(false);
    }
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run();
      }}
    >
      <h2>Test connection</h2>
      <p>Checks from the gateway itself, not from a guest device. Nothing on the network is changed.</p>
      <div className={s.row} style={{ alignItems: "flex-end" }}>
        <Field title="Address or website" value={target} hint="example.com" change={setTarget} />
        <button className={s.primary} disabled={busy || !target.trim()}>
          {busy ? "Testing…" : "Test"}
        </button>
      </div>
      <div role="status">
        {error && <p className={s.warn}>{error}</p>}
        {result && (
          <>
            <p>
              <strong>
                {result.received
                  ? result.received + " of " + result.sent + " replies" +
                    (result.averageMs ? " · " + Math.round(result.averageMs * 10) / 10 + " ms average" : "")
                  : "No reply"}
              </strong>{" "}
              · {result.address}
            </p>
            {!result.received && <p>Some hosts ignore these checks, so this alone does not prove a fault.</p>}
            <h3>Route</h3>
            {result.hops.length ? (
              <ol>
                {result.hops.map((hop, i) => (
                  <li key={i}>{hop ?? "No answer from this router"}</li>
                ))}
              </ol>
            ) : (
              <p>No router on the way answered.</p>
            )}
          </>
        )}
      </div>
    </form>
  );
}
export default function GatewayPanel({
  token,
  onDirty,
}: {
  token: string;
  onDirty: (dirty: boolean) => void;
}) {
  const [state, set] = useState<State>(),
    [plan, edit] = useState<Plan>(),
    [tab, select] = useState(0),
    [chosen, choose] = useState(0),
    [busy, work] = useState(false),
    [msg, tell] = useState(""),
    [preview, review] = useState<Preview>(),
    [now, tick] = useState(Date.now);
  const load = useCallback(async () => {
    work(true);
    tell("");
    try {
      const result = await api<State>(token, endpoint);
      set(result);
      edit(result.config);
      review(undefined);
      tick(Date.now());
    } catch (e) {
      tell((e as Error).message);
    } finally {
      work(false);
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);
  const pending = state?.pending;
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => {
      tick(Date.now());
      if (Date.now() > pending.deadline + 2500 && !busy) void load();
    }, 1000);
    return () => clearInterval(timer);
  }, [pending, busy, load]);
  const sameDraft =
    !!state?.draft && !state.draft.stale && JSON.stringify(plan) === JSON.stringify(state.draft.plan);
  const dirty = !!state && JSON.stringify(plan) !== JSON.stringify(state.config);
  const unsaved = dirty && !sameDraft;
  useEffect(() => {
    if (!unsaved) return;
    onDirty(true);
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      onDirty(false);
      window.removeEventListener("beforeunload", warn);
    };
  }, [unsaved, onDirty]);
  useEffect(() => {
    if (pending || preview) document.getElementById("gateway-review")?.scrollIntoView({ block: "center" });
  }, [pending, preview]);
  if (!state || !plan)
    return (
      <div className={s.root}>
        {busy ? (
          "Reading gateway…"
        ) : (
          <>
            <p role="alert">{msg || "Waiting for gateway"}</p>
            <button onClick={load}>Retry connection</button>
          </>
        )}
      </div>
    );
  const draft = state.draft;
  const ready = plan.ports.length >= 3;
  const idx = Math.min(chosen, plan.ports.length - 1),
    p = plan.ports[idx];
  const info = state.ports.find((v) => v.portId === p?.portId);
  const update = (change: (d: Plan, v: Port) => void) => {
    const d = structuredClone(plan);
    change(d, d.ports[idx]);
    edit(d);
    review(undefined);
    tell("");
  };
  const send = async (action: "saveDraft" | "deleteDraft" | "preview" | "apply" | "confirm" | "revert") => {
    if (action === "saveDraft" && draft && !confirm("Replace the shared draft saved by " + draft.actor + "?"))
      return;
    if (
      action === "deleteDraft" &&
      !confirm("Delete this saved draft? The active network will stay unchanged.")
    )
      return;
    tell("");
    work(true);
    try {
      const body = {
        action,
        base: state.base,
        plan: pending || action === "deleteDraft" ? undefined : plan,
        changeId: pending?.id,
        draftId: action === "saveDraft" || action === "deleteDraft" ? draft?.id : undefined,
      };
      if (action === "preview") review(await api<Preview>(token, endpoint, { method: "POST", body }));
      else {
        const result = await api<State>(token, endpoint, { method: "POST", body });
        set(result);
        if (action === "saveDraft") edit(result.draft!.plan);
        else if (action !== "deleteDraft" || sameDraft) edit(result.config);
        review(undefined);
        tick(Date.now());
        if (action === "apply") select(0);
        if (action === "confirm" || action === "revert") select(3);
      }
    } catch (e) {
      tell((e as Error).message);
    } finally {
      work(false);
    }
  };
  const exportSettings = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(state.config, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "gateway-settings-" + new Date().toLocaleDateString("en-CA") + ".json";
    a.click();
    URL.revokeObjectURL(url);
  };
  // The gateway checks a file before it reaches the screen. It opens as unsaved edits, and nothing is applied.
  const importSettings = async (file: File) => {
    if (unsaved && !confirm("Replace unsaved edits with this file?")) return;
    tell("");
    work(true);
    try {
      const imported: Plan | null = await file.text().then(JSON.parse).catch(() => null);
      if (!Array.isArray(imported?.ports)) throw Error("This is not a gateway settings file.");
      const result = await api<Preview>(token, endpoint, {
        method: "POST",
        body: { action: "preview", base: state.base, plan: imported },
      });
      edit(imported);
      select(0);
      review(result);
    } catch (e) {
      tell(file.name + " was not opened. " + (e as Error).message);
    } finally {
      work(false);
    }
  };
  const available = plan.ports.filter((v) => v.role !== "HOTSPOT" && (v.staticWan || v.subnet));
  const management = plan.ports.find((v) => v.role === "CORPORATE");
  const targets = plan.ports.filter((v) => ["IPTV", "PMS", "LAN"].includes(v.role));
  const wan = plan.ports.find((v) => v.role === "WAN");
  const outgoing = plan.ports.filter((v) => v.internet);
  const canBlock = !!wan && outgoing.length > 0;
  const canAllow = !!management && targets.length > 0;
  const seconds = pending ? Math.max(0, Math.ceil((pending.deadline - now) / 1000)) : 0;
  return (
    <div className={s.root}>
      <div className={s.bar}>
        <strong>
          {state.simulation ? "Local simulator · No hardware changes" : "Appliance · Physical interfaces"}
        </strong>
        <div className={s.row}>
          <button disabled={busy} onClick={exportSettings}>
            <Download size={15} />
            Export
          </button>
          <button disabled={busy || !!pending} onClick={() => document.getElementById("gateway-file")?.click()}>
            <Upload size={15} />
            Import
          </button>
          <input
            id="gateway-file"
            type="file"
            accept=".json,application/json"
            aria-label="Gateway settings file"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void importSettings(file);
            }}
          />
          <button
            disabled={busy}
            onClick={() => {
              if (!unsaved || confirm("Discard unsaved edits and read the gateway again?")) void load();
            }}
          >
            <RefreshCw size={15} />
            Reload
          </button>
        </div>
      </div>
      {!ready && (
        <div className={s.warn} role="alert">
          At least three mapped Ethernet ports are required. Check the port map on the server, then reload.
        </div>
      )}
      {!pending && draft && (
        <div className={s.draft}>
          <div>
            <strong>
              {draft.stale
                ? "Draft out of date"
                : sameDraft
                  ? "Editing saved draft"
                  : "Saved draft available"}
            </strong>
            <p>
              {draft.actor} · {new Date(draft.time).toLocaleString()}
            </p>
            <p>
              {draft.stale
                ? "The active configuration or port list changed. Start from the current settings."
                : "Shared on this gateway. Saving a draft leaves the active network unchanged."}
            </p>
          </div>
          <div className={s.row}>
            {!sameDraft && !draft.stale && (
              <button
                disabled={busy}
                onClick={() => {
                  if (unsaved && !confirm("Replace unsaved edits with the saved draft?")) return;
                  edit(draft.plan);
                  select(0);
                  review(undefined);
                  tell("");
                }}
              >
                Open draft
              </button>
            )}
            <button disabled={busy} onClick={() => send("deleteDraft")}>
              Delete draft
            </button>
          </div>
        </div>
      )}
      {pending && (
        <div id="gateway-review" className={s.warn} role="status">
          <b>{seconds ? "Confirm connectivity within " + seconds + "s" : "Checking automatic rollback…"}</b>
          <p>
            Started by {pending.actor}. Verify management access and guest sign-in before keeping the change.
          </p>
          <div className={s.row}>
            <button disabled={busy || !seconds} className={s.primary} onClick={() => send("confirm")}>
              Confirm &amp; save
            </button>
            <button disabled={busy} onClick={() => send("revert")}>
              Revert now
            </button>
          </div>
        </div>
      )}
      {tab !== 4 && (
        <div className={s.rack}>
          <div className={s.row}>
            <Network size={18} />
            <b>Ethernet</b>
            <span>
              {plan.ports.length} ports · {plan.ports.filter((v) => v.role !== "SPARE").length} assigned
            </span>
          </div>
          <div className={s.ports}>
            {plan.ports.map((v, i) => (
              <button
                key={v.portId}
                aria-pressed={tab === 0 && i === idx}
                onClick={() => {
                  select(0);
                  choose(i);
                }}
              >
                <small>{v.portId.replace("port", "PORT 0")}</small>
                <svg viewBox="0 0 88 44" width="74" aria-hidden>
                  <path fill="#0b1622" stroke="#7496a9" strokeWidth="2" d="M10 5h68v27H60v7H28v-7H10Z" />
                  {Array.from({ length: 8 }, (_, n) => (
                    <path key={n} stroke="#d5ae66" strokeWidth="3" d={"M" + (23 + n * 6) + " 7v10"} />
                  ))}
                  <circle
                    cx="17"
                    cy="26"
                    r="2.5"
                    fill={
                      state.simulation
                        ? "#e8b466"
                        : state.ports.find((port) => port.portId === v.portId)?.state === "up"
                          ? "#4bd4a6"
                          : "#8f9aaa"
                    }
                  />
                </svg>
                <strong>{roles[v.role]}</strong>
                <span>{describe(v)}</span>
              </button>
            ))}
          </div>
          {state.ports.some((v) => !v.present) && (
            <p>
              Not detected ·{" "}
              {state.ports
                .filter((v) => !v.present)
                .map((v) => v.portId)
                .join(", ")}
            </p>
          )}
        </div>
      )}
      <nav className={s.tabs}>
        {tabs.map(([name, Icon], i) => (
          <button key={name} aria-pressed={tab === i} onClick={() => select(i)}>
            <Icon size={16} />
            {name}
          </button>
        ))}
      </nav>
      {tab === 4 && (
        <Topology
          token={token}
          initial={state}
          open={(id) => {
            choose(
              Math.max(
                0,
                plan.ports.findIndex((v) => v.portId === id),
              ),
            );
            select(0);
          }}
        />
      )}
      {tab === 5 && (
        <>
          <ConnectionTest token={token} />
          <GatewayTools token={token} ports={state.config.ports.filter((p) => p.role !== "SPARE").map((p) => ({ id: p.portId, label: label(p) }))} />
        </>
      )}
      <fieldset disabled={busy || !!pending}>
        {tab === 0 && p && (
          <>
            <div className={s.bar}>
              <h2>{label(p)}</h2>
              <span>
                {info?.state} {info?.speed && info.speed + " Mbps"} {info?.mac}
              </span>
            </div>
            <div className={s.grid}>
              <label>
                Port service
                <select
                  value={p.role}
                  onChange={(e) => update((d, v) => assign(d, v, e.target.value as Role))}
                >
                  {Object.entries(roles).map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              {p.role === "WAN" && (
                <>
                  <label>
                    Address mode
                    <select
                      disabled={!!p.uplink}
                      value={p.staticWan ? "static" : "dhcp"}
                      onChange={(e) =>
                        update((d, v) => {
                          if (e.target.value === "static")
                            v.staticWan = { address: "", gateway: "", dns: [""] };
                          else delete v.staticWan;
                        })
                      }
                    >
                      <option value="dhcp">Automatic · DHCP</option>
                      <option value="static">Static IPv4</option>
                    </select>
                  </label>
                  {p.staticWan && (
                    <>
                      <Field
                        title="WAN address / prefix"
                        value={p.staticWan.address}
                        hint="192.0.2.10/24"
                        change={(x) => update((d, v) => (v.staticWan!.address = x))}
                      />
                      <Field
                        title="Upstream gateway"
                        value={p.staticWan.gateway}
                        change={(x) => update((d, v) => (v.staticWan!.gateway = x))}
                      />
                      <Field
                        title="DNS servers · comma separated"
                        value={p.staticWan.dns.join(",")}
                        change={(x) =>
                          update((d, v) => (v.staticWan!.dns = x.split(",").map((t) => t.trim())))
                        }
                      />
                    </>
                  )}
                </>
              )}
              {p.uplink && (
                <>
                  <Field
                    title="Health target IPv4"
                    hint="Reachable through this provider"
                    value={p.uplink.target}
                    change={(x) => update((_, v) => (v.uplink!.target = x))}
                  />
                  {(["port", "tier", "weight"] as const).map((key, i) => (
                    <Field
                      key={key}
                      title={["TCP probe port", "Priority tier (1–4)", "Traffic weight (1–100)"][i]}
                      value={p.uplink![key]}
                      change={(x) => update((_, v) => (v.uplink![key] = Number(x)))}
                    />
                  ))}
                </>
              )}
              {p.subnet !== undefined && (
                <Field
                  title="IPv4 subnet"
                  value={p.subnet}
                  hint="10.10.50.0/24"
                  change={(x) => update((d, v) => (v.subnet = x))}
                />
              )}
            </div>
            {p.uplink && (
              <p>
                Set a static address and a reliable TCP target on every WAN. Healthy links in the lowest
                numbered tier share traffic by weight. Two failed checks take a link out of service. Three
                successes bring it back.
              </p>
            )}
            {p.subnet && (
              <p>
                Gateway <b>{address(p.subnet, 1)}</b>
                {p.role === "HOTSPOT" &&
                  " · Portal DHCP " +
                    (p.pool?.start ?? address(p.subnet, 10)) +
                    " – " +
                    (p.pool?.end ?? address(p.subnet, -6))}
              </p>
            )}
            {p.role === "MGMT" && (
              <p>
                For a laptop at the device. It opens <b>http://10.254.254.1</b> and this console, and nothing
                else. It has no internet and can’t reach guests.
              </p>
            )}
            {p.role === "PMS" && (
              <p>
                Isolated property management link. Set the PMS server address in Operations → PMS and
                integrations.
              </p>
            )}
            {p.tags && (
              <>
                {p.tags.map((tag, i) => (
                  <div key={i} className={s.row}>
                    <Field
                      title="VLAN ID"
                      value={tag.id}
                      change={(x) =>
                        update((d, v) => {
                          v.vlanIds[i] = Number(x);
                          v.tags![i].id = Number(x);
                        })
                      }
                    />
                    <Field
                      title="IPTV subnet"
                      value={tag.subnet}
                      change={(x) => update((d, v) => (v.tags![i].subnet = x))}
                    />
                    <label className={s.check}>
                      <input
                        type="checkbox"
                        checked={!!tag.pool}
                        onChange={(e) =>
                          update((_, v) => {
                            const t = v.tags![i];
                            if (e.target.checked)
                              t.pool = {
                                start: address(t.subnet, 2),
                                end: address(t.subnet, -2),
                                lease: 86400,
                              };
                            else delete t.pool;
                          })
                        }
                      />
                      Serve DHCP on VLAN {tag.id}
                    </label>
                    {tag.pool &&
                      (["start", "end", "lease"] as const).map((k) => (
                        <Field
                          key={k}
                          title={k === "lease" ? "Lease (seconds)" : "Pool " + k}
                          value={tag.pool![k]}
                          change={(x) =>
                            update((_, v) => {
                              const pool = v.tags![i].pool!;
                              if (k === "lease") pool.lease = Number(x);
                              else pool[k] = x;
                            })
                          }
                        />
                      ))}
                    <button
                      disabled={p.tags!.length === 1}
                      onClick={() =>
                        update((d, v) => {
                          v.tags!.splice(i, 1);
                          v.vlanIds.splice(i, 1);
                        })
                      }
                    >
                      Remove VLAN
                    </button>
                  </div>
                ))}
                <button
                  onClick={() =>
                    update((d, v) => {
                      const id = v.vlanIds.at(-1)! + 1;
                      v.vlanIds.push(id);
                      v.tags!.push({ id, subnet: "" });
                    })
                  }
                >
                  <Plus size={14} />
                  Add VLAN
                </button>
              </>
            )}
            {p.role === "HOTSPOT" && (
              <>
                <p>
                  Match <b>{p.subnet}</b> in{" "}
                  <a href="/config#wifi-portal" target="_blank" rel="noopener">
                    Wi-Fi portal → Network-specific pages
                  </a>{" "}
                  to set this network’s design and sign-in options. Unmatched networks use the hotel default.
                </p>
                <label className={s.check}>
                  <input
                    type="checkbox"
                    checked={!!p.qos}
                    onChange={(e) =>
                      update((_, v) => {
                        if (e.target.checked)
                          v.qos = { downKbps: 100000, upKbps: 20000, priorityKbps: 25000 };
                        else delete v.qos;
                      })
                    }
                  />
                  Share a bandwidth budget (QoS)
                </label>
                {p.qos && (
                  <>
                    <div className={s.grid}>
                      {(["downKbps", "upKbps", "priorityKbps"] as const).map((key, i) => (
                        <Field
                          key={key}
                          title={
                            ["Download budget (kbps)", "Upload budget (kbps)", "Priority plan from (kbps)"][i]
                          }
                          value={p.qos![key]}
                          change={(x) => update((_, v) => (v.qos![key] = Number(x)))}
                        />
                      ))}
                    </div>
                    <p>
                      Signed-in devices share this port’s limits. Plans at or above the download threshold get
                      first use of spare capacity in both directions. Each device keeps its plan ceiling.
                    </p>
                  </>
                )}
                <Field
                  title="Websites guests can open before sign-in"
                  hint="login.example.com, pay.example.com"
                  value={p.preAuthSites?.join(", ") ?? ""}
                  change={(x) =>
                    update((_, v) => {
                      if (x.trim()) v.preAuthSites = x.split(",").map(site);
                      else delete v.preAuthSites;
                    })
                  }
                />
                <p>
                  Optional. For a payment page, an app sign-in or the hotel’s own site. Each name includes its
                  subdomains, and only secure pages (HTTPS) open. Other sites on the same shared server also
                  become reachable, so list exact names.
                </p>
                <Field
                  title="Pre-login HTTPS passthrough"
                  hint="Public IPv4 hosts, comma separated"
                  value={p.preAuthHttps?.join(",") ?? ""}
                  change={(x) =>
                    update((_, v) => {
                      if (x.trim()) v.preAuthHttps = x.split(",").map((a) => a.trim());
                      else delete v.preAuthHttps;
                    })
                  }
                />
                <p>
                  Optional. Guests can reach TCP 443 on these dedicated public IPs before sign-in without plan
                  limits. Avoid shared hosting. WAN firewall blocks still apply.
                </p>
              </>
            )}
            {["LAN", "IPTV", "CORPORATE", "HOTSPOT"].includes(p.role) && (
              <>
                <label className={s.check}>
                  <input
                    type="checkbox"
                    checked={!!p.pool}
                    onChange={(e) =>
                      update((d, v) => {
                        if (e.target.checked)
                          v.pool = {
                            start: address(p.subnet!, 10),
                            end: address(p.subnet!, -6),
                            lease: 86400,
                          };
                        else delete v.pool;
                      })
                    }
                  />
                  {p.role === "HOTSPOT"
                    ? "Customise portal DHCP range and lease"
                    : "Serve DHCP on this network"}
                </label>
                {p.pool && (
                  <div className={s.grid}>
                    {(["start", "end", "lease"] as const).map((k) => (
                      <Field
                        key={k}
                        title={k === "lease" ? "Lease seconds" : "Pool " + k}
                        value={p.pool![k]}
                        change={(x) =>
                          update((d, v) => {
                            if (k === "lease") v.pool!.lease = Number(x);
                            else v.pool![k] = x;
                          })
                        }
                      />
                    ))}
                  </div>
                )}
              </>
            )}
            <p>
              Select WAN or Guest Wi-Fi on an unused port to add another network. Staff network, PMS and the
              management port swap ports when reassigned. Internet blocks cover all WANs.
            </p>
          </>
        )}
        {tab === 1 && (
          <>
            <h2>Static routes</h2>
            <p>
              For equal-cost load balancing, add a second router on the same link. Both routers must be
              reachable. This does not monitor router health.
            </p>
            <p>WAN supplies the default route. Choose a directly connected next hop for remote networks.</p>
            {plan.routes.map((r, i) => (
              <div key={i} className={s.row}>
                <Field
                  title="Destination CIDR"
                  value={r.destination}
                  change={(x) => update((d) => (d.routes[i].destination = x))}
                />
                <label>
                  Interface
                  <select
                    value={r.portId}
                    onChange={(e) => update((d) => (d.routes[i].portId = e.target.value))}
                  >
                    {!available.some((v) => v.portId === r.portId) && (
                      <option value={r.portId}>Reselect port</option>
                    )}
                    {available.map((v) => (
                      <option value={v.portId} key={v.portId}>
                        {label(v)}
                      </option>
                    ))}
                  </select>
                </label>
                <Field
                  title="Next hop"
                  value={r.gateway}
                  change={(x) => update((d) => (d.routes[i].gateway = x))}
                />
                <Field
                  title="Second next hop (optional)"
                  value={r.alternate ?? ""}
                  change={(x) =>
                    update((d) => {
                      if (x) d.routes[i].alternate = x;
                      else delete d.routes[i].alternate;
                    })
                  }
                />
                <Field
                  title="Metric"
                  value={r.metric}
                  change={(x) => update((d) => (d.routes[i].metric = Number(x)))}
                />
                <button onClick={() => update((d) => d.routes.splice(i, 1))}>Remove route</button>
              </div>
            ))}
            <button
              disabled={!available.length}
              onClick={() =>
                update((d) =>
                  d.routes.push({ portId: available[0].portId, destination: "", gateway: "", metric: 100 }),
                )
              }
            >
              <Plus size={15} />
              Add route
            </button>
            <h2 style={{ marginTop: 28 }}>Guest DNS</h2>
            <p>
              Guests look up websites through this gateway. Leave the servers empty to use the internet line’s
              own. Changing DNS restarts the guest network for a few seconds.
            </p>
            <Field
              title="DNS servers (up to 3)"
              hint="9.9.9.9, 149.112.112.112"
              value={plan.guestDns?.servers?.join(", ") ?? ""}
              change={(x) =>
                update((d) =>
                  setDns(d, (dns) => (dns.servers = x.trim() ? x.split(",").map((a) => a.trim()) : [])),
                )
              }
            />
            <h3>Hotel names</h3>
            <p>Point a name at a server inside the hotel, such as a TV or booking system.</p>
            {plan.guestDns?.names?.map((n, i) => (
              <div key={i} className={s.row}>
                <Field
                  title="Name"
                  hint="tv.hotel.example"
                  value={n.name}
                  change={(x) => update((d) => (d.guestDns!.names![i].name = site(x)))}
                />
                <Field
                  title="Address"
                  hint="10.50.0.5"
                  value={n.address}
                  change={(x) => update((d) => (d.guestDns!.names![i].address = x.trim()))}
                />
                <button onClick={() => update((d) => setDns(d, (dns) => dns.names!.splice(i, 1)))}>
                  Remove name
                </button>
              </div>
            ))}
            <button
              onClick={() =>
                update((d) => setDns(d, (dns) => (dns.names ??= []).push({ name: "", address: "" })))
              }
            >
              <Plus size={15} />
              Add hotel name
            </button>
          </>
        )}
        {tab === 2 && (
          <>
            <h2>Firewall &amp; internet access</h2>
            <p>
              New connections between networks are blocked by default. Guest traffic requires portal sign-in.
              WAN administration is closed in the new configuration.
            </p>
            <div className={s.grid}>
              {plan.ports
                .filter((v) => v.internet !== undefined)
                .map((v) => (
                  <label key={v.portId} className={s.check}>
                    <input
                      type="checkbox"
                      checked={v.internet}
                      onChange={(e) =>
                        update(
                          (d) => (d.ports.find((x) => x.portId === v.portId)!.internet = e.target.checked),
                        )
                      }
                    />
                    {label(v)} <ArrowRight size={15} /> WAN
                  </label>
                ))}
            </div>
            <h3>Destination address lists</h3>
            <p>
              Group IPv4 hosts and subnets for reuse. Separate them with commas. Allow rules can only target
              addresses on the selected network.
            </p>
            {plan.addressLists?.map((list, i) => (
              <div key={i} className={s.row}>
                <Field
                  title="List name"
                  hint="PMS_servers"
                  value={list.name}
                  change={(x) =>
                    update((d) => {
                      if (list.name)
                        for (const rule of d.rules)
                          if (rule.destinationList === list.name) rule.destinationList = x;
                      d.addressLists![i].name = x;
                    })
                  }
                />
                <Field
                  title="Addresses or networks"
                  hint="10.15.0.2,10.15.0.8/30"
                  value={list.entries.join(",")}
                  change={(x) =>
                    update((d) => {
                      d.addressLists![i].entries = x.split(",").map((v) => v.trim());
                    })
                  }
                />
                <button
                  disabled={plan.rules.some((r) => r.destinationList === list.name)}
                  onClick={() => update((d) => d.addressLists!.splice(i, 1))}
                >
                  Remove list
                </button>
              </div>
            ))}
            <button
              onClick={() =>
                update((d) => {
                  (d.addressLists ??= []).push({ name: "", entries: [] });
                })
              }
            >
              Add address list
            </button>
            <h3>Service exceptions</h3>
            <p>
              Open a destination service from management, or block a service on an internet link. Established
              sessions continue.
            </p>
            {plan.rules.map((r, i) => {
              const allow = r.action === "accept";
              const options = (list: Port[], id: string) => (
                <>
                  {!list.some((v) => v.portId === id) && <option value={id}>Reselect port</option>}
                  {list.map((v) => (
                    <option key={v.portId} value={v.portId}>
                      {label(v)}
                    </option>
                  ))}
                </>
              );
              return (
                <div key={i} className={s.row}>
                  <strong>{allow ? "Allow" : "Block"}</strong>
                  <label>
                    Source
                    <select
                      value={r.from}
                      onChange={(e) => update((d) => (d.rules[i].from = e.target.value))}
                    >
                      {options(allow ? (management ? [management] : []) : outgoing, r.from)}
                    </select>
                  </label>
                  <label>
                    Destination
                    <select value={r.to} onChange={(e) => update((d) => (d.rules[i].to = e.target.value))}>
                      {options(allow ? targets : wan ? [wan] : [], r.to)}
                    </select>
                  </label>
                  <label>
                    Protocol
                    <select
                      value={r.protocol}
                      onChange={(e) => update((d) => (d.rules[i].protocol = e.target.value as "tcp" | "udp"))}
                    >
                      <option value="tcp">TCP</option>
                      <option value="udp">UDP</option>
                    </select>
                  </label>
                  <Field
                    title="Service port"
                    value={r.port}
                    change={(x) => update((d) => (d.rules[i].port = Number(x)))}
                  />
                  <label>
                    Destinations
                    <select
                      value={r.destinationList ?? ""}
                      onChange={(e) =>
                        update((d) => {
                          if (e.target.value) d.rules[i].destinationList = e.target.value;
                          else delete d.rules[i].destinationList;
                        })
                      }
                    >
                      <option value="">Entire target network</option>
                      {plan.addressLists?.map(
                        (l, j) =>
                          l.name && (
                            <option key={j} value={l.name}>
                              {l.name}
                            </option>
                          ),
                      )}
                    </select>
                  </label>
                  <label>
                    Service preset
                    <select
                      value=""
                      onChange={(e) => {
                        if (!e.target.value) return;
                        const [protocol, port] = e.target.value.split("/");
                        update((d) => Object.assign(d.rules[i], { protocol, port: Number(port) }));
                      }}
                    >
                      <option value="">Choose service…</option>
                      {Object.entries({
                        HTTPS: "tcp/443",
                        HTTP: "tcp/80",
                        DNS: "udp/53",
                        NTP: "udp/123",
                        SNMP: "udp/161",
                        RADIUS: "udp/1812",
                        RTSP: "tcp/554",
                        SSH: "tcp/22",
                      }).map(([name, v]) => (
                        <option key={name} value={v}>
                          {name} · {v}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button onClick={() => update((d) => d.rules.splice(i, 1))}>Remove rule</button>
                </div>
              );
            })}
            <div className={s.row}>
              <button
                disabled={!canAllow}
                onClick={() =>
                  update((d) =>
                    d.rules.push({
                      from: management!.portId,
                      to: targets[0].portId,
                      protocol: "tcp",
                      port: 443,
                      action: "accept",
                    }),
                  )
                }
              >
                Allow service
              </button>
              <button
                disabled={!canBlock}
                onClick={() =>
                  update((d) =>
                    d.rules.push({
                      from: outgoing[0].portId,
                      to: wan!.portId,
                      protocol: "tcp",
                      port: 25,
                      action: "drop",
                    }),
                  )
                }
              >
                Block service
              </button>
            </div>
            <h3>Port forwarding</h3>
            <p>
              Lets the internet reach one device, such as a camera recorder. Remote support doesn’t need this. The
              device must keep the same address and can’t be on the guest network.
            </p>
            {plan.forwards?.map((f, i) => (
              <div key={i} className={s.row}>
                <Field title="Name" hint="Cameras" value={f.name} change={(x) => update((d) => (d.forwards![i].name = x))} />
                <label>
                  Protocol
                  <select
                    value={f.protocol}
                    onChange={(e) => update((d) => (d.forwards![i].protocol = e.target.value as "tcp" | "udp"))}
                  >
                    <option value="tcp">TCP</option>
                    <option value="udp">UDP</option>
                  </select>
                </label>
                <Field title="Outside port" value={f.port} change={(x) => update((d) => (d.forwards![i].port = Number(x)))} />
                <Field
                  title="Device address"
                  hint="10.10.40.10"
                  value={f.to}
                  change={(x) => update((d) => (d.forwards![i].to = x.trim()))}
                />
                <Field title="Device port" value={f.toPort} change={(x) => update((d) => (d.forwards![i].toPort = Number(x)))} />
                <Field
                  title="Allowed from"
                  hint="203.0.113.8,198.51.100.0/24"
                  value={f.sources?.join(",") ?? ""}
                  change={(x) =>
                    update((d) => {
                      if (x.trim()) d.forwards![i].sources = x.split(",").map((v) => v.trim());
                      else delete d.forwards![i].sources;
                    })
                  }
                />
                <button
                  onClick={() =>
                    update((d) => {
                      d.forwards!.splice(i, 1);
                      if (!d.forwards!.length) delete d.forwards;
                    })
                  }
                >
                  Remove
                </button>
                {!f.sources?.length && (
                  <p className={s.warn}>Anyone on the internet can try this port. Add the addresses you connect from.</p>
                )}
              </div>
            ))}
            {plan.ports.filter((p) => p.role === "WAN").length === 1 ? (
              <button
                onClick={() =>
                  update((d) => {
                    (d.forwards ??= []).push({ name: "", protocol: "tcp", port: 8443, to: "", toPort: 443 });
                  })
                }
              >
                <Plus size={15} />
                Forward a port
              </button>
            ) : (
              <p>Port forwarding works with one internet port. This hotel has more.</p>
            )}
          </>
        )}
        {tab === 3 && (
          <>
            <h2>Recent gateway changes</h2>
            {!state.history.length && <p>No changes recorded yet.</p>}
            {state.history.map((h, i) => (
              <details key={i}>
                <summary>
                  {new Date(h.time).toLocaleString()} · {h.actor} · {h.event}
                </summary>
                {h.changes.map((line, j) => (
                  <p key={j}>{line}</p>
                ))}
              </details>
            ))}
          </>
        )}
      </fieldset>
      {msg && (
        <p className={s.warn} role="alert">
          {msg}
        </p>
      )}
      {!pending && (
        <>
          <div className={s.bar}>
            <span role="status">
              {sameDraft
                ? "Draft saved · Network unchanged"
                : dirty
                  ? "Unsaved changes"
                  : state.legacy
                    ? "Review current settings before applying"
                    : "Active configuration saved"}
            </span>
            <div className={s.row}>
              <button
                disabled={!dirty || busy}
                onClick={() => {
                  edit(state.config);
                  review(undefined);
                  tell("");
                }}
              >
                {sameDraft ? "View active" : "Discard edits"}
              </button>
              <button disabled={busy || !ready || !unsaved} onClick={() => send("saveDraft")}>
                <Save size={15} /> Save draft
              </button>
              <button
                className={s.primary}
                disabled={busy || !ready || (!dirty && !state.legacy)}
                onClick={() => send("preview")}
              >
                Review changes
              </button>
            </div>
          </div>
          {preview && (
            <div id="gateway-review" className={s.review}>
              <h3>Review gateway configuration</h3>
              {preview.changes.map((v, i) => (
                <p key={i}>{v}</p>
              ))}
              <details>
                <summary>Generated interface and routing files</summary>
                {preview.files.map((f) => (
                  <pre key={f.filename}>{f.filename + "\n" + f.content}</pre>
                ))}
              </details>
              <details>
                <summary>Generated firewall rules</summary>
                <pre>{preview.firewall}</pre>
              </details>
              <p>
                {state.simulation
                  ? "This applies only to the isolated simulator."
                  : "This can disconnect the property. Verify local console access and the new management address first."}{" "}
                Verify connectivity and select Confirm &amp; save within two minutes to keep these settings
                after restart. Unconfirmed changes revert automatically.
              </p>
              <button className={s.primary} disabled={busy} onClick={() => send("apply")}>
                {state.simulation ? "Apply to simulator" : "Apply to appliance"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Topology({ initial, token, open }: { initial: State; token: string; open: (port: string) => void }) {
  const [[current, previous], samples] = useState<[State, State?]>([initial]);
  const [stale, lost] = useState(false);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await api<State>(token, endpoint);
        if (!stopped) {
          samples(([last]) => [result, last]);
          lost(false);
        }
      } catch {
        if (!stopped) lost(true);
      }
      if (!stopped) timer = setTimeout(poll, 4000);
    }
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [token]);
  const branch = (p: Port) => {
    const port = current.ports.find((v) => v.portId === p.portId);
    const old = previous?.ports.find((v) => v.portId === p.portId);
    const link = current.uplinks?.links.find((v) => v.id === p.portId);
    const age = current.sampledAt - (link?.checked ?? 0);
    const status = (() => {
      if (stale) return "Stale";
      if (current.simulation) return "Simulation";
      if (!port?.present) return "Absent";
      if (port.state !== "up") return port.state;
      if (!p.uplink) return "Up";
      if (current.uplinks?.error) return "Route error";
      if (!link || age > 10000) return "Awaiting check";
      if (link.active) return link.failures ? "Degraded" : "Routing";
      if (link.healthy) return "Standby";
      return link.successes ? "Recovering" : "Down";
    })();
    function rate(direction: "rx" | "tx") {
      if (stale || !previous || !port?.counters || !old?.counters || port.mac !== old.mac) return "–";
      const difference = port.counters[direction] - old.counters[direction];
      const elapsed = current.sampledAt - previous.sampledAt;
      return elapsed > 500 && difference >= 0 ? ((difference * 8) / elapsed / 1000).toFixed(2) : "–";
    }
    return (
      <button key={p.portId} className={s.branch} onClick={() => open(p.portId)}>
        <span className={s.bar}>
          <strong>{label(p)}</strong>
          <b data-good={!stale && ["Routing", "Up", "Standby"].includes(status)}>{status}</b>
        </span>
        <span>
          {describe(p)} {port?.speed && " · " + port.speed + " Mbps"}
        </span>
        {p.uplink && (
          <span>
            Tier {p.uplink.tier} · Weight {p.uplink.weight} · {p.uplink.target}:{p.uplink.port}
            {!stale && link?.latency != null && age <= 10000 ? " · " + link.latency + " ms" : ""}
          </span>
        )}
        {p.role === "HOTSPOT" && p.subnet && (
          <span>
            Portal · {address(p.subnet, 1)}
            <br />
            DHCP · {p.pool?.start ?? address(p.subnet, 10)} – {p.pool?.end ?? address(p.subnet, -6)}
          </span>
        )}
        {p.qos && (
          <span>
            Budget ↓ {p.qos.downKbps / 1000} ↑ {p.qos.upKbps / 1000} Mbps
          </span>
        )}
        {p.tags?.map((t) => (
          <span key={t.id}>
            ↳ VLAN {t.id} · {t.subnet}
          </span>
        ))}
        {port?.mac && <span>{port.mac}</span>}
        {port?.counters && !current.simulation && (
          <span>
            RX {rate("rx")} · TX {rate("tx")} Mbps · {port.counters.drops} drops
          </span>
        )}
      </button>
    );
  };
  return (
    <section className={s.map}>
      <div className={s.bar}>
        <h2>Active network</h2>
        <span>
          {current.sampledAt && new Date(current.sampledAt).toLocaleTimeString()} ·{" "}
          {stale ? "Updates paused · retrying" : "Refreshes every 4 s"}
        </span>
      </div>
      <p>
        {current.simulation ? "Simulator · Physical traffic and health probes are unavailable. " : ""}Select a
        port to edit. Unsaved changes stay outside this map.
      </p>
      {current.uplinks?.error && <p role="alert">{current.uplinks.error}</p>}
      {current.uplinks &&
        current.uplinks.links.length > 0 &&
        !current.simulation &&
        !stale &&
        !current.uplinks.error && (
          <div className={s.paths} role="status">
            {current.uplinks.links.some((l) => l.active) ? (
              <strong>
                {current.uplinks.links.filter((l) => l.active).length} routing ·{" "}
                {current.uplinks.links.filter((l) => !l.active && l.healthy).length} standby
              </strong>
            ) : (
              <strong role="alert">No healthy WAN path</strong>
            )}
            {!!current.uplinks.lastChange && (
              <span>Last route change · {new Date(current.uplinks.lastChange).toLocaleString()}</span>
            )}
          </div>
        )}
      <div className={s.links}>{current.config.ports.filter((p) => p.role === "WAN").map(branch)}</div>
      <div className={s.hub}>
        <Network size={19} /> Aurora gateway · {current.config.routes?.length ?? 0} static routes ·{" "}
        {current.config.rules?.length ?? 0} custom rules
      </div>
      <div className={s.links}>
        {current.config.ports.filter((p) => p.role !== "WAN" && p.role !== "SPARE").map(branch)}
      </div>
    </section>
  );
}
