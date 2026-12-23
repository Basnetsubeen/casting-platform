"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import {
  dm,
  KIND_LABEL,
  weakWifi,
  PLATFORM_LABEL,
  STATUS_LABEL,
  timeAgo,
  useDevices,
  type ActionResult,
  type CheckResult,
  type Device,
  type DeviceAction,
  type DeviceEvent,
  type DeviceKind,
  type DeviceStatus,
  type Discovered,
  type Platform,
} from "../hooks/useDeviceManager";
import ConsoleShell, { type NavGroup } from "./ConsoleShell";
import DeviceSetup from "./DeviceSetup";
import RoomTree from "./RoomTree";
import { Icon } from "./icons";

type Section = "all" | "rooms" | "setup" | "attention" | "casting" | "discover" | "activity" | "cli";

const NAV: NavGroup[] = [
  {
    label: "Fleet",
    items: [
      { id: "all", label: "All devices", icon: "devices" },
      { id: "rooms", label: "By floor and room", icon: "layers" },
      { id: "attention", label: "Needs attention", icon: "bell" },
      { id: "casting", label: "Casting now", icon: "cast" },
    ],
  },
  {
    label: "Tools",
    items: [
      { id: "setup", label: "Device setup", icon: "plug" },
      { id: "discover", label: "Network discovery", icon: "discover", perm: "devices.manage" },
      { id: "activity", label: "Activity log", icon: "list" },
      { id: "cli", label: "Command line", icon: "terminal" },
    ],
  },
];

const ADB_LABEL: Record<string, string> = {
  authorized: "Connected",
  unauthorized: "Waiting for “Allow debugging” on the TV",
  unreachable: "Not reachable on port 5555",
  "not-installed": "adb is not installed on this server",
};

const BULK_ACTIONS: { id: string; label: string; disruptive?: boolean }[] = [
  { id: "refresh", label: "Refresh" },
  { id: "wake", label: "Wake" },
  { id: "standby", label: "Standby", disruptive: true },
  { id: "reboot", label: "Reboot", disruptive: true },
];

export function StatusLabel({ status }: { status: DeviceStatus }) {
  return <span className={`status status-${status}`}>{STATUS_LABEL[status]}</span>;
}

export default function DevicesWorkspace() {
  const { token, can } = useCmsAuth();
  const { devices, summary, error, loaded, reload } = useDevices(token);
  const [section, setSection] = useState<Section>("all");
  const [quick,setQuick]=useState<""|DeviceStatus|"weak">("");
  function choose(id:Section, status:""|DeviceStatus=""){setQuick(status);setSection(id);}
  useEffect(()=>{
    const tab=new URLSearchParams(location.search).get("section");
    if(tab==="attention"||tab==="casting"||tab==="rooms"||tab==="setup")choose(tab);
    if(tab==="online"||tab==="offline")choose("all",tab);
  },[]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [adding, setAdding] = useState<Partial<FormState> | null>(null);

  const selected = devices.find((d) => d.id === selectedId) ?? null;

  return (
    <ConsoleShell workspace="devices" nav={NAV} current={section} onSelect={(id) => choose(id as Section)}>
      <div className="page-head">
        <div>
          <h1 className="page-title">Devices</h1>
          <p className="page-sub">
            {summary
              ? `${summary.total} registered · ${summary.byStatus.online} online · last sweep ${timeAgo(summary.lastSweep)}`
              : "TVs, Cast dongles and set-top boxes on the guest network"}
          </p>
        </div>
        {can("devices.manage") && <div style={{ display: "flex", gap: 8 }}>
          <button type="button" className="btn btn-sm" onClick={() => setSection("setup")}>
            <Icon name="plug" /> Device setup
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setAdding({})}>
            <Icon name="plus" /> Add device
          </button>
        </div>}
      </div>

      {error && <p className="notice notice-error" role="alert">{error}</p>}

      {summary && (section === "all" || section === "attention" || section === "casting") && (
        <div className="kpis">
          <Kpi onClick={()=>choose("all","online")} label="Online" value={summary.byStatus.online} of={summary.total} />
          <Kpi onClick={()=>choose("all","degraded")} label="Needs attention" value={summary.byStatus.degraded} note="Reachable, a control path fails" />
          <Kpi onClick={()=>choose("all","offline")} label="Offline" value={summary.byStatus.offline} note="No answer on the network" />
          <Kpi onClick={()=>choose("casting")} label="Casting now" value={summary.casting} note="Cast receivers with an app open" />
        </div>
      )}

      {(section === "all" || section === "attention" || section === "casting") && (
        <Inventory key={section} quick={quick} onQuick={setQuick}
          token={token}
          loaded={loaded}
          devices={devices.filter((d) =>
            section === "attention"
              ? d.state.status === "degraded" || d.state.status === "offline"
              : section === "casting"
                ? Boolean(d.state.nowPlaying)
                : true,
          )}
          selectedId={selectedId}
          onOpen={setSelectedId}
          onChanged={reload}
        />
      )}
      {section === "rooms" && token && <RoomTree token={token} devices={devices} onOpen={setSelectedId} />}
      {section === "setup" && token && <DeviceSetup token={token} onChanged={reload} />}
      {section === "discover" && token && (
        <Discovery token={token} onAdd={(d) => setAdding(fromDiscovery(d))} onOpen={setSelectedId} />
      )}
      {section === "activity" && token && <ActivityLog token={token} devices={devices} />}
      {section === "cli" && <CliHelp />}

      {selected && token && (
        <DeviceDrawer
          key={selected.id}
          token={token}
          device={selected}
          onClose={() => setSelectedId(null)}
          onChanged={reload}
        />
      )}
      {adding && token && (
        <DeviceForm
          token={token}
          initial={adding}
          onClose={() => setAdding(null)}
          onSaved={(d) => {
            setAdding(null);
            reload();
            setSelectedId(d.id);
          }}
        />
      )}
    </ConsoleShell>
  );
}

function Kpi({ onClick, label, value, of, note }: { onClick:()=>void; label: string; value: number; of?: number; note?: string }) {
  return (
    <button type="button" className="kpi" onClick={onClick}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">
        {value}
        {of !== undefined && <span className="muted" style={{ fontSize: 16 }}> / {of}</span>}
      </div>
      {note && <div className="kpi-note">{note}</div>}
    </button>
  );
}

/* ——— inventory table ——— */

function Inventory({
  quick:status,onQuick:setStatus,
  token,
  loaded,
  devices,
  selectedId,
  onOpen,
  onChanged,
}: {
  token: string | null;
  quick:""|DeviceStatus|"weak";onQuick:(v:""|DeviceStatus|"weak")=>void;
  loaded: boolean;
  devices: Device[];
  selectedId: string | null;
  onOpen: (id: string) => void;
  onChanged: () => void;
}) {
  const [q, setQ] = useState("");
  const [platform, setPlatform] = useState<"" | Platform>("");

  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState<string | null>(null);
  const canControl = useCmsAuth().can("devices.control");

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return devices.filter(
      (d) =>
        (!platform || d.platform === platform) &&
        (!status || (status === "weak" ? weakWifi(d) : d.state.status === status)) &&
        (!needle || [d.name, d.ip, d.mac, d.roomNumber, d.model, d.brand, d.serial].some((v) => v?.toLowerCase().includes(needle))),
    );
  }, [devices, q, platform, status]);

  const allChecked = rows.length > 0 && rows.every((d) => checked.has(d.id));
  const toggle = (id: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function runBulk(action: (typeof BULK_ACTIONS)[number]) {
    if (!token || checked.size === 0) return;
    if (action.disruptive && !window.confirm(`${action.label} ${checked.size} device(s)? Guests in those rooms will notice.`)) return;
    setBusy(true);
    setBulkResult(null);
    try {
      const { results } = await dm<{ results: { id: string; ok: boolean; message: string }[] }>(token, "/devices/bulk", {
        method: "POST",
        body: { ids: [...checked], action: action.id },
      });
      const failed = results.filter((r) => !r.ok);
      setBulkResult(
        failed.length === 0
          ? `${action.label}: done on ${results.length} device(s).`
          : `${action.label}: ${results.length - failed.length} done, ${failed.length} failed (${failed[0].message}).`,
      );
      onChanged();
    } catch (e) {
      setBulkResult((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="toolbar">
        <label className="search">
          <Icon name="search" />
          <input
            type="search"
            placeholder="Search name, room, IP, MAC"
            aria-label="Search devices"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        <select className="select" aria-label="Platform" value={platform} onChange={(e) => setPlatform(e.target.value as Platform | "")}>
          <option value="">All platforms</option>
          {Object.entries(PLATFORM_LABEL).map(([id, label]) => (
            <option key={id} value={id}>{label}</option>
          ))}
        </select>
        <select className="select" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as DeviceStatus | "weak" | "")}>
          <option value="">Any status</option>
          {Object.entries(STATUS_LABEL).map(([id, label]) => (
            <option key={id} value={id}>{label}</option>
          ))}
          <option value="weak">Weak Wi-Fi</option>
        </select>
        {checked.size > 0 && (
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginLeft: "auto" }}>
            <span className="muted" style={{ fontSize: 13 }}>{checked.size} selected</span>
            {BULK_ACTIONS.map((a) => (
              <button key={a.id} type="button" className="btn btn-sm" disabled={busy} onClick={() => runBulk(a)}>
                {a.label}
              </button>
            ))}
          </div>
        )}
      </div>
      {bulkResult && <p className="notice" style={{ margin: "12px 16px 0" }} role="status">{bulkResult}</p>}
      <div className="table-wrap">
        <table className="dtable">
          <thead>
            <tr>
              {canControl && <th style={{ width: 36 }}>
                <input
                  type="checkbox"
                  aria-label="Select all"
                  checked={allChecked}
                  onChange={() => setChecked(allChecked ? new Set() : new Set(rows.map((d) => d.id)))}
                />
              </th>}
              <th>Status</th>
              <th>Name</th>
              <th>Room</th>
              <th>Platform</th>
              <th>Model</th>
              <th>IP address</th>
              <th>MAC</th>
              <th>Firmware</th>
              <th>Now playing</th>
              <th>Last seen</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.id} aria-selected={d.id === selectedId} onClick={() => onOpen(d.id)}>
                {canControl && <td onClick={(e) => e.stopPropagation()}>
                  <input type="checkbox" aria-label={`Select ${d.name}`} checked={checked.has(d.id)} onChange={() => toggle(d.id)} />
                </td>}
                <td><StatusLabel status={d.state.status} />{weakWifi(d) && <small style={{ display: "block" }}>Weak Wi-Fi</small>}</td>
                <td style={{ fontWeight: 500 }}>{d.name}</td>
                <td className="mono">{d.roomNumber ?? "—"}</td>
                <td>
                  {d.brand}
                  <span className="muted"> · {KIND_LABEL[d.kind]}{d.castBuiltIn && d.kind === "tv" ? ", Cast built in" : ""}</span>
                </td>
                <td>{d.model ?? <span className="muted">—</span>}</td>
                <td className="mono">{d.ip}</td>
                <td className="mono">{d.mac ?? <span className="muted">—</span>}</td>
                <td>{d.firmware ?? <span className="muted">—</span>}</td>
                <td>{d.state.nowPlaying?.title ?? <span className="muted">—</span>}</td>
                <td className="muted">{timeAgo(d.state.lastSeen)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {loaded && rows.length === 0 && (
          <div className="empty">
            {devices.length === 0
              ? "No devices registered yet. Add one by IP address, or run network discovery to find Cast devices."
              : "No devices match these filters."}
          </div>
        )}
        {!loaded && <div className="empty">Loading devices…</div>}
      </div>
    </section>
  );
}

/* ——— device drawer ——— */

type DrawerTab = "overview" | "control" | "diagnostics" | "activity";

function DeviceDrawer({
  token,
  device,
  onClose,
  onChanged,
}: {
  token: string;
  device: Device;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [tab, setTab] = useState<DrawerTab>("overview");
  const [editing, setEditing] = useState(false);
  const canControl = useCmsAuth().can("devices.control");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (editing) {
    return (
      <DeviceForm
        token={token}
        initial={toForm(device)}
        deviceId={device.id}
        onClose={() => setEditing(false)}
        onSaved={() => {
          setEditing(false);
          onChanged();
        }}
      />
    );
  }

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label={device.name}>
        <div className="drawer-head">
          <div>
            <div style={{ fontSize: 18, fontWeight: 500 }}>{device.name}</div>
            <div className="muted" style={{ fontSize: 13, marginTop: 4, display: "flex", gap: 12 }}>
              <StatusLabel status={device.state.status} />
              <span className="mono">{device.ip}</span>
              {device.roomNumber && <span>Room {device.roomNumber}</span>}
            </div>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className="drawer-tabs" role="tablist">
          {(["overview", "control", "diagnostics", "activity"] as DrawerTab[]).filter((t) => t !== "control" || canControl).map((t) => (
            <button key={t} type="button" role="tab" className="drawer-tab" aria-selected={tab === t} onClick={() => setTab(t)}>
              {t[0].toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
        <div className="drawer-body">
          {tab === "overview" && (
            <OverviewTab token={token} device={device} onEdit={() => setEditing(true)} onChanged={onChanged} onRemoved={onClose} />
          )}
          {tab === "control" && <ControlTab token={token} device={device} onChanged={onChanged} />}
          {tab === "diagnostics" && <DiagnosticsTab token={token} device={device} onChanged={onChanged} />}
          {tab === "activity" && <DeviceActivity token={token} deviceId={device.id} />}
        </div>
      </aside>
    </>
  );
}

function OverviewTab({
  token,
  device,
  onEdit,
  onChanged,
  onRemoved,
}: {
  token: string;
  device: Device;
  onEdit: () => void;
  onChanged: () => void;
  onRemoved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const { can } = useCmsAuth();
  const s = device.state;
  const failing = s.checks.filter((c) => c.ok === false);

  async function refresh() {
    setBusy(true);
    await dm(token, `/devices/${device.id}/refresh`, { method: "POST" }).catch(() => undefined);
    setBusy(false);
    onChanged();
  }

  async function remove() {
    if (!window.confirm(`Remove ${device.name} from the inventory? The device itself is not changed.`)) return;
    await dm(token, `/devices/${device.id}`, { method: "DELETE" });
    onChanged();
    onRemoved();
  }

  return (
    <>
      {failing.length > 0 && (
        <p className="notice notice-error">
          {failing[0].label}: {failing[0].detail}
          {failing[0].hint && <><br /><strong>Fix:</strong> {failing[0].hint}</>}
        </p>
      )}
      <dl className="facts">
        <dt>Platform</dt>
        <dd>{PLATFORM_LABEL[device.platform]} · {KIND_LABEL[device.kind]}</dd>
        <dt>Brand and model</dt>
        <dd>{device.brand}{device.model ? ` ${device.model}` : ""}</dd>
        <dt>Google Cast</dt>
        <dd>{device.platform === "chromecast" ? "Cast dongle" : device.castBuiltIn ? "Built in" : "Not available"}</dd>
        <dt>IP address</dt>
        <dd className="mono">{device.ip}</dd>
        <dt>MAC address</dt>
        <dd className="mono">{device.mac ?? "—"}</dd>
        <dt>Serial</dt>
        <dd className="mono">{device.serial ?? "—"}</dd>
        <dt>Firmware</dt>
        <dd>{device.firmware ?? "—"}</dd>
        <dt>Wi-Fi strength</dt>
        <dd>{s.wifiSignal == null ? "Not reported" : `${s.wifiSignal} dBm${weakWifi(device) ? " · Weak. Move the access point closer or use a wired adapter." : ""}`}</dd>
        <dt>Power</dt>
        <dd>{s.power === "on" ? "On" : s.power === "standby" ? "Standby" : "—"}</dd>
        <dt>Now playing</dt>
        <dd>{s.nowPlaying ? `${s.nowPlaying.title}${s.nowPlaying.status ? ` · ${s.nowPlaying.status}` : ""}` : "Nothing"}</dd>
        <dt>Volume</dt>
        <dd>{s.volume ? `${Math.round(s.volume.level * 100)}%${s.volume.muted ? ", muted" : ""}` : "—"}</dd>
        {s.adbState && (
          <>
            <dt>ADB</dt>
            <dd>{ADB_LABEL[s.adbState] ?? s.adbState}</dd>
          </>
        )}
        <dt>Last seen</dt>
        <dd>{timeAgo(s.lastSeen)}</dd>
        <dt>Last checked</dt>
        <dd>{timeAgo(s.lastChecked)}</dd>
        {device.notes && (
          <>
            <dt>Notes</dt>
            <dd>{device.notes}</dd>
          </>
        )}
      </dl>
      <div style={{ display: "flex", gap: 8, marginTop: 24 }}>
        {can("devices.control") && (
          <button type="button" className="btn btn-sm" onClick={refresh} disabled={busy}>
            <Icon name="refresh" /> {busy ? "Checking…" : "Check now"}
          </button>
        )}
        {can("devices.manage") && (
          <>
            <button type="button" className="btn btn-sm" onClick={onEdit}>Edit</button>
            <button type="button" className="btn btn-sm btn-danger" onClick={remove} style={{ marginLeft: "auto" }}>
              <Icon name="trash" /> Remove
            </button>
          </>
        )}
      </div>
    </>
  );
}

function ControlTab({ token, device, onChanged }: { token: string; device: Device; onChanged: () => void }) {
  const [actions, setActions] = useState<DeviceAction[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [result, setResult] = useState<{ label: string; r: ActionResult } | null>(null);
  const [args, setArgs] = useState<Record<string, string>>({});

  useEffect(() => {
    dm<DeviceAction[]>(token, `/devices/${device.id}/actions`).then(setActions, (e) => setLoadError((e as Error).message));
  }, [token, device.id]);

  async function run(a: DeviceAction) {
    if (a.disruptive && !window.confirm(`${a.label} on ${device.name}? ${a.description}`)) return;
    // An argument whose description names a default may be left empty.
    const missing = Object.entries(a.args ?? {}).filter(([k, desc]) => !args[`${a.key}.${k}`] && !/default/i.test(desc)).map(([k]) => k);
    if (missing.length) {
      setResult({ label: a.label, r: { ok: false, message: `Fill in ${missing.join(", ")} first.` } });
      return;
    }
    setRunning(a.key);
    setResult(null);
    try {
      const body = Object.fromEntries(Object.keys(a.args ?? {}).filter((k) => args[`${a.key}.${k}`]).map((k) => [k, args[`${a.key}.${k}`]]));
      const r = await dm<ActionResult>(token, `/devices/${device.id}/actions/${a.key}`, { method: "POST", body: { args: body } });
      setResult({ label: a.label, r });
      onChanged();
    } catch (e) {
      setResult({ label: a.label, r: { ok: false, message: (e as Error).message } });
    } finally {
      setRunning(null);
    }
  }

  if (loadError) return <p className="notice notice-error">{loadError}</p>;
  if (!actions) return <p className="muted">Loading controls…</p>;
  if (actions.length === 0) {
    return (
      <p className="notice">
        No remote control is available for this device yet. {device.platform === "generic"
          ? "Generic devices are monitored for reachability only."
          : "The vendor's hospitality interface isn't integrated yet; status is monitored over the network."}
      </p>
    );
  }

  const groups = actions.reduce<Record<string, DeviceAction[]>>((acc, a) => {
    (acc[a.adapter] ??= []).push(a);
    return acc;
  }, {});
  const adapterLabel: Record<string, string> = { cast: "Google Cast", adb: "Android (ADB)", vendor: "Vendor" };

  return (
    <>
      {result && (
        <div className={`notice ${result.r.ok ? "notice-ok" : "notice-error"}`} role="status">
          <strong>{result.label}:</strong> {result.r.message}
          {result.r.output && result.r.contentType === "image/png" && (
            // eslint-disable-next-line @next/next/no-img-element
            <img alt={`Screen of ${device.name}`} src={`data:image/png;base64,${result.r.output}`} style={{ display: "block", width: "100%", marginTop: 12, borderRadius: 8 }} />
          )}
          {result.r.output && result.r.contentType !== "image/png" && <pre className="output">{result.r.output}</pre>}
        </div>
      )}
      {Object.entries(groups).map(([adapter, list]) => (
        <section key={adapter} style={{ marginBottom: 24 }}>
          <h3 style={{ margin: "0 0 12px", fontSize: 14, fontWeight: 600 }}>{adapterLabel[adapter] ?? adapter}</h3>
          <div className="action-grid">
            {list.filter((a) => !a.args).map((a) => (
              <button
                key={a.key}
                type="button"
                className={`btn btn-sm${a.id === "reboot" ? " btn-danger" : ""}`}
                title={a.description}
                disabled={running !== null}
                onClick={() => run(a)}
              >
                {running === a.key ? "Working…" : a.label}
              </button>
            ))}
          </div>
          {list.filter((a) => a.args).map((a) => (
            <div key={a.key} style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: 8, marginTop: 12 }}>
              {Object.entries(a.args!).map(([k, desc]) => (
                <label key={k} className="field" style={{ flex: "1 1 160px" }}>
                  <span style={{ fontSize: 13 }}>{desc[0].toUpperCase() + desc.slice(1)}</span>
                  <input
                    className="input"
                    style={{ height: 32, padding: "0 10px" }}
                    value={args[`${a.key}.${k}`] ?? ""}
                    onChange={(e) => setArgs((prev) => ({ ...prev, [`${a.key}.${k}`]: e.target.value }))}
                  />
                </label>
              ))}
              <button type="button" className="btn btn-sm" disabled={running !== null} onClick={() => run(a)}>
                {running === a.key ? "Working…" : a.label}
              </button>
            </div>
          ))}
        </section>
      ))}
    </>
  );
}

function DiagnosticsTab({ token, device, onChanged }: { token: string; device: Device; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<{ checks: CheckResult[]; summary: string; nextStep?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setReport(await dm(token, `/devices/${device.id}/diagnostics`, { method: "POST" }));
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [token, device.id, onChanged]);

  const checks = report?.checks ?? device.state.checks;
  const canRun = useCmsAuth().can("devices.control");

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 16 }}>
        <div>
          <div style={{ fontWeight: 500 }}>{report ? report.summary : "Last automatic check"}</div>
          <div className="muted" style={{ fontSize: 13 }}>
            Network reachability, control ports and pairing, checked in order
          </div>
        </div>
        {canRun && (
          <button type="button" className="btn btn-primary btn-sm" onClick={run} disabled={busy}>
            {busy ? "Running…" : "Run diagnostics"}
          </button>
        )}
      </div>
      {error && <p className="notice notice-error">{error}</p>}
      {report?.nextStep && (
        <p className="notice"><strong>Next step:</strong> {report.nextStep}</p>
      )}
      {checks.length === 0 ? (
        <p className="muted">Not checked yet.</p>
      ) : (
        <ul className="checks">
          {checks.map((c) => (
            <li key={c.id} className={`check ${c.ok === true ? "check-ok" : c.ok === false ? "check-fail" : ""}`}>
              <span className="check-mark" aria-hidden>{c.ok === true ? "✓" : c.ok === false ? "✕" : "–"}</span>
              <span style={{ fontWeight: 500 }}>
                {c.label}
                <span className="visually-hidden">{c.ok === true ? " passed" : c.ok === false ? " failed" : " skipped"}</span>
              </span>
              {c.detail && <span className="check-detail">{c.detail}</span>}
              {c.ok === false && c.hint && <span className="check-hint">{c.hint}</span>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function DeviceActivity({ token, deviceId }: { token: string; deviceId: string }) {
  const [events, setEvents] = useState<DeviceEvent[] | null>(null);
  useEffect(() => {
    dm<DeviceEvent[]>(token, `/devices/${deviceId}/events?limit=100`).then(setEvents, () => setEvents([]));
  }, [token, deviceId]);
  if (!events) return <p className="muted">Loading…</p>;
  if (events.length === 0) return <p className="muted">No activity yet.</p>;
  return <EventList events={events} />;
}

function EventList({ events, names }: { events: DeviceEvent[]; names?: Map<string, string> }) {
  return (
    <ul className="events">
      {events.map((e) => (
        <li key={e.id}>
          <span className="muted mono" title={new Date(e.at).toLocaleString()}>
            {new Date(e.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
          </span>
          <span className={e.level === "warn" ? "ev-warn" : e.level === "error" ? "ev-error" : undefined}>
            {names && e.deviceId && names.get(e.deviceId) && <strong>{names.get(e.deviceId)}: </strong>}
            {e.message}
          </span>
        </li>
      ))}
    </ul>
  );
}

/* ——— add / edit form ——— */

type FormState = {
  name: string;
  roomNumber: string;
  kind: DeviceKind;
  platform: Platform;
  brand: string;
  model: string;
  ip: string;
  mac: string;
  castBuiltIn: boolean;
  castId: string;
  notes: string;
};

const EMPTY_FORM: FormState = {
  name: "",
  roomNumber: "",
  kind: "tv",
  platform: "android-tv",
  brand: "",
  model: "",
  ip: "",
  mac: "",
  castBuiltIn: true,
  castId: "",
  notes: "",
};

function toForm(d: Device): Partial<FormState> {
  return {
    name: d.name,
    roomNumber: d.roomNumber ?? "",
    kind: d.kind,
    platform: d.platform,
    brand: d.brand,
    model: d.model ?? "",
    ip: d.ip,
    mac: d.mac ?? "",
    castBuiltIn: d.castBuiltIn,
    notes: d.notes ?? "",
  };
}

function fromDiscovery(d: Discovered): Partial<FormState> {
  // Plain Chromecasts report "Chromecast"/"Chromecast Ultra"; everything else answering Cast
  // mDNS (Google TV dongles, TVs with Cast built in) is an Android TV device.
  const dongle = /^Chromecast( Ultra)?$/i.test(d.model ?? "");
  return {
    name: d.name,
    ip: d.ip,
    model: d.model ?? "",
    castId: d.castId ?? "",
    kind: dongle ? "cast-dongle" : "tv",
    platform: dongle ? "chromecast" : "android-tv",
    castBuiltIn: true,
  };
}

function DeviceForm({
  token,
  initial,
  deviceId,
  onClose,
  onSaved,
}: {
  token: string;
  initial: Partial<FormState>;
  deviceId?: string;
  onClose: () => void;
  onSaved: (d: Device) => void;
}) {
  const [f, setF] = useState<FormState>({ ...EMPTY_FORM, ...initial });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((prev) => ({ ...prev, [k]: v }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body: Record<string, unknown> = {
      kind: f.kind,
      platform: f.platform,
      ip: f.ip.trim(),
      castBuiltIn: f.platform === "chromecast" || f.platform === "android-tv" ? true : f.castBuiltIn,
    };
    for (const k of ["name", "roomNumber", "brand", "model", "mac", "castId", "notes"] as const) {
      if (f[k].trim()) body[k] = f[k].trim();
    }
    try {
      const saved = await dm<Device>(token, deviceId ? `/devices/${deviceId}` : "/devices", {
        method: deviceId ? "PATCH" : "POST",
        body,
      });
      onSaved(saved);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const vendorPlatform = f.platform === "samsung-tizen" || f.platform === "lg-webos" || f.platform === "philips";

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label={deviceId ? "Edit device" : "Add device"}>
        <div className="drawer-head">
          <div style={{ fontSize: 18, fontWeight: 500 }}>{deviceId ? "Edit device" : "Add device"}</div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <form className="drawer-body" onSubmit={submit}>
          {error && <p className="notice notice-error" role="alert">{error}</p>}
          <div className="form-grid">
            <label className="field">
              <span>Platform</span>
              <select className="input" value={f.platform} onChange={(e) => {
                const p = e.target.value as Platform;
                set("platform", p);
                if (p === "chromecast") set("kind", "cast-dongle");
                else if (f.kind === "cast-dongle") set("kind", "tv");
              }}>
                {Object.entries(PLATFORM_LABEL).map(([id, label]) => (
                  <option key={id} value={id}>{label}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Device type</span>
              <select className="input" value={f.kind} onChange={(e) => set("kind", e.target.value as DeviceKind)}>
                {Object.entries(KIND_LABEL).map(([id, label]) => (
                  <option key={id} value={id}>{label}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>IP address</span>
              <input className="input mono" required inputMode="decimal" placeholder="10.20.0.41" value={f.ip} onChange={(e) => set("ip", e.target.value)} />
            </label>
            <label className="field">
              <span>Room</span>
              <input className="input" placeholder="321" value={f.roomNumber} onChange={(e) => set("roomNumber", e.target.value)} />
            </label>
            <label className="field span-2">
              <span>Name</span>
              <input className="input" placeholder="Defaults to “Room 321 TV”" value={f.name} onChange={(e) => set("name", e.target.value)} />
            </label>
            <label className="field">
              <span>Brand</span>
              <input className="input" placeholder="Learned from the device" value={f.brand} onChange={(e) => set("brand", e.target.value)} />
            </label>
            <label className="field">
              <span>Model</span>
              <input className="input" placeholder="Learned from the device" value={f.model} onChange={(e) => set("model", e.target.value)} />
            </label>
            <label className="field span-2">
              <span>MAC address</span>
              <input className="input mono" placeholder="AA:BB:CC:DD:EE:FF" value={f.mac} onChange={(e) => set("mac", e.target.value)} />
            </label>
            {vendorPlatform && (
              <label className="span-2" style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
                <input type="checkbox" checked={f.castBuiltIn} onChange={(e) => set("castBuiltIn", e.target.checked)} />
                This TV has Google Cast built in
              </label>
            )}
            <label className="field span-2">
              <span>Notes</span>
              <textarea className="input" rows={3} value={f.notes} onChange={(e) => set("notes", e.target.value)} />
            </label>
          </div>
          {f.platform === "android-tv" && !deviceId && (
            <p className="notice" style={{ marginTop: 16 }}>
              Android TV control uses network debugging. On the TV, turn on Developer options and Network debugging, then accept the
              “Allow debugging” prompt the first time this server connects.
            </p>
          )}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 20 }}>
            <button type="button" className="btn btn-sm" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              {busy ? "Saving…" : deviceId ? "Save changes" : "Add device"}
            </button>
          </div>
        </form>
      </aside>
    </>
  );
}

/* ——— discovery, activity, CLI ——— */

function Discovery({ token, onAdd, onOpen }: { token: string; onAdd: (d: Discovered) => void; onOpen: (id: string) => void }) {
  const [found, setFound] = useState<Discovered[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function scan() {
    setBusy(true);
    setError(null);
    try {
      setFound(await dm<Discovered[]>(token, "/discover?windowMs=4000", { method: "POST" }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Network discovery</h2>
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
            Finds Chromecasts, Google TV dongles and TVs with Cast built in on every guest VLAN this server is on
          </div>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={scan} disabled={busy}>
          <Icon name="discover" /> {busy ? "Scanning…" : found ? "Scan again" : "Scan network"}
        </button>
      </div>
      {error && <p className="notice notice-error" style={{ margin: 16 }}>{error}</p>}
      {found && found.length === 0 && (
        <div className="empty">
          No Cast devices answered. Samsung, LG and Philips TVs without Cast don&apos;t announce themselves this way; add them by IP address.
        </div>
      )}
      {found && found.length > 0 && (
        <div className="table-wrap">
          <table className="dtable">
            <thead>
              <tr>
                <th>Name</th>
                <th>Model</th>
                <th>IP address</th>
                <th>Cast ID</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {found.map((d) => (
                <tr key={d.instance} onClick={() => (d.deviceId ? onOpen(d.deviceId) : onAdd(d))}>
                  <td style={{ fontWeight: 500 }}>{d.name}</td>
                  <td>{d.model ?? "—"}</td>
                  <td className="mono">{d.ip}</td>
                  <td className="mono muted">{d.castId?.slice(0, 12) ?? "—"}</td>
                  <td style={{ textAlign: "right" }}>
                    {d.deviceId ? (
                      <span className="muted">In inventory</span>
                    ) : (
                      <button type="button" className="btn btn-sm" onClick={(e) => { e.stopPropagation(); onAdd(d); }}>
                        <Icon name="plus" /> Add
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!found && !error && <div className="empty">Scanning takes about four seconds.</div>}
    </section>
  );
}

function ActivityLog({ token, devices }: { token: string; devices: Device[] }) {
  const [events, setEvents] = useState<DeviceEvent[] | null>(null);
  const names = useMemo(() => new Map(devices.map((d) => [d.id, d.name])), [devices]);
  useEffect(() => {
    dm<DeviceEvent[]>(token, "/events?limit=300").then(setEvents, () => setEvents([]));
  }, [token]);
  return (
    <section className="panel">
      <div className="panel-head">
        <h2 className="panel-title">Activity log</h2>
        <span className="muted" style={{ fontSize: 13 }}>Status changes, actions and who ran them</span>
      </div>
      <div style={{ padding: "0 20px" }}>
        {!events ? <p className="muted">Loading…</p> : events.length === 0 ? <div className="empty">No activity yet.</div> : <EventList events={events} names={names} />}
      </div>
    </section>
  );
}

const CLI_EXAMPLES: [string, string][] = [
  ["hotelctl summary", "Fleet health at a glance"],
  ["hotelctl devices --status offline", "Every offline device"],
  ["hotelctl show 321", "One device by room, IP, MAC, name or id"],
  ["hotelctl add --ip 10.20.0.41 --platform android-tv --kind tv --room 321", "Register a TV"],
  ["hotelctl discover --add --room-from-name", "Find Cast devices and register new ones"],
  ["hotelctl diag 321", "Run diagnostics and print the next step"],
  ["hotelctl action 321 reboot", "Reboot a device"],
  ["hotelctl action 321 screenshot --out room321.png", "Capture what the guest sees"],
  ["hotelctl action 321 logs --out room321.log", "Pull recent Android logs"],
  ["hotelctl refresh --all", "Re-check every device now"],
  ["hotelctl events --limit 50", "Recent activity"],
];

function CliHelp() {
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Command line</h2>
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
            Everything on this page is also available over SSH as <span className="mono">hotelctl</span>. Add <span className="mono">--json</span> to any command for scripts.
          </div>
        </div>
      </div>
      <table className="dtable">
        <tbody>
          {CLI_EXAMPLES.map(([cmd, what]) => (
            <tr key={cmd} style={{ cursor: "default" }}>
              <td className="mono">{cmd}</td>
              <td className="muted">{what}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
