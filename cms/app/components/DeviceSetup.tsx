"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import { parseList, type NewDevice } from "../lib/rooms";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { dm, KIND_LABEL, PLATFORM_LABEL, timeAgo, type DeviceKind, type Platform } from "../hooks/useDeviceManager";
import { Icon } from "./icons";

type Expected = { id: string; roomNumber: string; kind: DeviceKind; mac?: string; serial?: string; addedAt: string; addedBy: string };
type Arrival = {
  id: string; ip: string; mac?: string; firstSeen: string; lastSeen: string; ignored?: true; problem?: string;
  found: { kind?: DeviceKind; platform?: Platform; brand?: string; model?: string; firmware?: string; serial?: string };
};
type Setup = {
  networks: string[]; available: { label: string; cidr: string }[]; expected: Expected[]; arrivals: Arrival[];
  lastSweep: string | null; problem: string | null;
};
type Stray = { device: string; deviceName: string; kind: DeviceKind; room: string; seems: string; by: "label" | "usual"; name: string; socket: string; since: number };
type Ipad = { roomNumber: string; tablet: { serial: string | null; setupUntil: string | null } | null };
type Added = { added: number; errors: { row: number; message: string }[] };

const TYPES = { ...KIND_LABEL, ipad: "iPad" };

/** Devices entered before they arrive, and devices that arrived without being entered. */
export default function DeviceSetup({ token, onChanged }: { token: string; onChanged: () => void }) {
  const { can } = useCmsAuth();
  const manage = can("devices.manage");
  const ipads = can("tablets.manage") && can("guests.manage");
  const [setup, setSetup] = useState<Setup | null>(null);
  const [strays, setStrays] = useState<Stray[]>([]);
  const [waitingIpads, setWaitingIpads] = useState<Ipad[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showIgnored, setShowIgnored] = useState(false);

  const load = useCallback(async () => {
    const [s, t, w] = await Promise.all([
      dm<Setup>(token, "/setup"),
      ipads ? api<Ipad[]>(token, "/api/ops/tablets") : Promise.resolve([]),
      // An appliance from before this check has no such list.
      dm<{ wrong: Stray[] }>(token, "/places").catch(() => null),
    ]);
    setSetup(s);
    setStrays(w?.wrong ?? []);
    setWaitingIpads(t.filter((r) => r.tablet?.setupUntil && Date.parse(r.tablet.setupUntil) > Date.now()));
  }, [token, ipads]);
  useEffect(() => {
    const run = () => load().then(() => setError(null), (e: Error) => setError(e.message));
    void run();
    const timer = setInterval(run, 15_000);
    return () => clearInterval(timer);
  }, [load]);

  async function act(work: () => Promise<string | void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const done = await work();
      if (done) setNotice(done);
      await load();
      onChanged();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const answer = (s: Stray, move: boolean) => act(async () => {
    await dm(token, `/places/${s.device}`, { method: "POST", body: { answer: move ? "move" : "keep" } });
    return move ? `${s.deviceName} now belongs to room ${s.seems}.` : `${s.deviceName} stays in room ${s.room}.`;
  });

  if (!setup) return error ? <p className="notice notice-error" role="alert">{error}</p> : <p className="muted">Loading…</p>;
  const arrivals = setup.arrivals.filter((a) => showIgnored || !a.ignored);
  const ignored = setup.arrivals.filter((a) => a.ignored).length;
  const waiting = setup.expected.length + waitingIpads.length;

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {setup.problem && <p className="notice notice-error" role="alert">{setup.problem}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}

      {strays.length > 0 && (
        <section className="panel" aria-labelledby="strays">
          <div className="panel-head"><div>
            <h2 className="panel-title" id="strays">In the wrong room, {strays.length}</h2>
            <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>Plugged in at another room than they are set up for, so a guest who casts reaches the wrong TV. To move the TV back instead, just do it: the line goes away by itself.</div>
          </div></div>
          <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>{strays.map((s) => (
            <li key={s.device} style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", justifyContent: "space-between", padding: "12px 16px", borderTop: "1px solid var(--line)" }}>
              <div style={{ flex: "1 1 300px" }}><strong>{s.deviceName}</strong> is set up for room {s.room}, but plugged in at room {s.seems}
                <div className="muted" style={{ fontSize: 13 }}>{s.socket} on {s.name}, {s.by === "label" ? "which the switch names so" : "which usually serves that room"}. Noticed {timeAgo(new Date(s.since).toISOString())}.</div></div>
              {manage && <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => answer(s, true)}>Change to room {s.seems}</button>
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => answer(s, false)}>Room {s.room} is right</button>
              </div>}
            </li>
          ))}</ul>
        </section>
      )}

      <Networks key={setup.networks.join()} setup={setup} manage={manage} busy={busy}
        save={(networks) => act(async () => { await dm(token, "/setup", { method: "PATCH", body: { networks } }); return "Device networks saved."; })} />

      {manage && <AddDevices ipads={ipads} busy={busy} submit={async (rows) => {
        const left: { row: NewDevice; message: string }[] = [];
        let added = 0;
        const ok = await act(async () => {
          const send = async (list: NewDevice[], call: (items: object[]) => Promise<Added>, shape: (d: NewDevice) => object) => {
            if (!list.length) return;
            const res = await call(list.map(shape));
            added += res.added;
            for (const e of res.errors) left.push({ row: list[e.row - 1], message: e.message });
          };
          await send(rows.filter((r) => r.kind !== "ipad"), (items) => dm<Added>(token, "/setup/expected", { method: "POST", body: { items } }), (d) => d);
          const tablets = rows.filter((r) => r.kind === "ipad");
          if (ipads) await send(tablets, (items) => api<Added>(token, "/api/ops/tablets/expected", { method: "POST", body: { items } }), ({ roomNumber, serial }) => ({ roomNumber, serial: serial ?? "" }));
          else for (const row of tablets) left.push({ row, message: "Your account can't add iPads." });
          return added ? `${added} ${added === 1 ? "device" : "devices"} added. Each one goes to its room when it joins the network.` : undefined;
        });
        return ok || added ? left : null;
      }} />}

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">Waiting to join, {waiting}</h2>
            <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>Entered by staff and not seen on the network yet</div>
          </div>
        </div>
        {waiting === 0 ? <div className="empty">Nothing is waiting.</div> : (
          <div className="table-wrap"><table className="dtable">
            <thead><tr><th>Room</th><th>Type</th><th>Serial number</th><th>MAC address</th><th>Added</th>{manage && <th />}</tr></thead>
            <tbody>
              {setup.expected.map((e) => (
                <tr key={e.id} style={{ cursor: "default" }}>
                  <td className="mono">{e.roomNumber}</td><td>{TYPES[e.kind]}</td>
                  <td className="mono">{e.serial ?? "—"}</td><td className="mono">{e.mac ?? "—"}</td>
                  <td className="muted">{timeAgo(e.addedAt)}</td>
                  {manage && <td style={{ textAlign: "right" }}><button type="button" className="btn btn-sm" disabled={busy} aria-label={`Remove room ${e.roomNumber} ${TYPES[e.kind]}`}
                    onClick={() => act(() => dm(token, `/setup/expected/${e.id}`, { method: "DELETE" }))}>Remove</button></td>}
                </tr>
              ))}
              {waitingIpads.map((r) => (
                <tr key={`ipad-${r.roomNumber}`} style={{ cursor: "default" }}>
                  <td className="mono">{r.roomNumber}</td><td>iPad</td><td className="mono">{r.tablet?.serial}</td><td>—</td>
                  <td className="muted">Until {new Date(r.tablet!.setupUntil!).toLocaleDateString()}</td>
                  {manage && <td style={{ textAlign: "right" }}><button type="button" className="btn btn-sm" disabled={busy} aria-label={`Remove room ${r.roomNumber} iPad`}
                    onClick={() => act(() => api(token, `/api/ops/tablets/${encodeURIComponent(r.roomNumber)}/expected`, { method: "DELETE" }))}>Remove</button></td>}
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">New devices, {setup.arrivals.length - ignored}</h2>
            <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
              On a device network but not on your list. They stay here until someone chooses a room. Last checked {timeAgo(setup.lastSweep)}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            {ignored > 0 && <button type="button" className="btn btn-sm" aria-pressed={showIgnored} onClick={() => setShowIgnored(!showIgnored)}>{showIgnored ? "Hide" : "Show"} ignored ({ignored})</button>}
            {manage && <button type="button" className="btn btn-sm" disabled={busy || !setup.networks.length} onClick={() => act(() => dm(token, "/setup/check", { method: "POST" }))}>
              <Icon name="refresh" /> Check now
            </button>}
          </div>
        </div>
        {arrivals.length === 0 ? (
          <div className="empty">{setup.networks.length ? "No unknown devices." : "Choose a device network above to start finding devices."}</div>
        ) : (
          <div className="table-wrap"><table className="dtable">
            <thead><tr><th>Device</th><th>Firmware</th><th>Serial number</th><th>Address</th><th>First seen</th>{manage && <th>Room</th>}</tr></thead>
            <tbody>{arrivals.map((a) => (
              <tr key={a.id} style={{ cursor: "default" }}>
                <td>
                  <strong>{[a.found.brand, a.found.model].filter(Boolean).join(" ") || "Unknown device"}</strong>
                  <div className="muted">{a.found.platform ? PLATFORM_LABEL[a.found.platform] : "It didn't say what it is"}</div>
                  {a.problem && <div className="ev-warn">{a.problem}</div>}
                </td>
                <td>{a.found.firmware ?? "—"}</td>
                <td className="mono">{a.found.serial ?? "—"}</td>
                <td className="mono">{a.ip}<div className="muted">{a.mac ?? "MAC unknown"}</div></td>
                <td className="muted">{timeAgo(a.firstSeen)}</td>
                {manage && <td><Assign arrival={a} busy={busy}
                  assign={(roomNumber, kind) => act(async () => { await dm(token, `/setup/arrivals/${a.id}/assign`, { method: "POST", body: { roomNumber, kind } }); return `Added to room ${roomNumber}.`; })}
                  ignore={() => act(() => dm(token, `/setup/arrivals/${a.id}/ignore`, { method: "POST", body: { ignored: !a.ignored } }))} /></td>}
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </section>

      {ipads && <IpadKey token={token} />}
    </div>
  );
}

function Networks({ setup, manage, busy, save }: { setup: Setup; manage: boolean; busy: boolean; save: (networks: string[]) => void }) {
  const [text, setText] = useState(setup.networks.join(", "));
  const list = [...new Set(text.split(/[\s,;]+/).filter(Boolean))];
  const unused = setup.available.filter((n) => !list.includes(n.cidr));
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Device networks</h2>
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>The networks (VLANs) your TVs and iPads join. Guest Wi-Fi can&apos;t be added, so guests&apos; phones are never listed.</div>
        </div>
      </div>
      <form style={{ padding: "18px 20px", display: "flex", flexWrap: "wrap", gap: 8, alignItems: "end" }} onSubmit={(e) => { e.preventDefault(); save(list); }}>
        <label className="field" style={{ flex: "1 1 280px" }}>
          <span>Networks</span>
          <input className="input mono" placeholder="10.10.30.0/24" value={text} disabled={!manage} onChange={(e) => setText(e.target.value)} />
        </label>
        {manage && <button type="submit" className="btn btn-primary" disabled={busy || list.join() === setup.networks.join()}>Save networks</button>}
        {manage && unused.length > 0 && <div style={{ flexBasis: "100%", display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          <span className="muted" style={{ fontSize: 13 }}>This server is on:</span>
          {unused.map((n) => <button key={n.label + n.cidr} type="button" className="btn btn-sm" onClick={() => setText([...list, n.cidr].join(", "))}>
            <Icon name="plus" /> {n.cidr} ({n.label})
          </button>)}
        </div>}
      </form>
    </section>
  );
}

function AddDevices({ ipads, busy, submit }: { ipads: boolean; busy: boolean; submit: (rows: NewDevice[]) => Promise<{ row: NewDevice; message: string }[] | null> }) {
  const [text, setText] = useState("");
  const [left, setLeft] = useState<{ row: NewDevice; message: string }[]>([]);
  const rows = parseList(text);
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Add devices before they arrive</h2>
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
            One per line: room, type, then the serial number or MAC address from the label. You can paste from a spreadsheet.
          </div>
        </div>
      </div>
      <form style={{ padding: "18px 20px" }} onSubmit={async (e) => {
        e.preventDefault();
        const failed = await submit(rows);
        if (!failed) return;
        setLeft(failed);
        // Only the rows that need fixing stay in the box.
        setText(failed.map(({ row }) => [row.roomNumber, TYPES[row.kind], row.serial, row.mac].filter(Boolean).join(", ")).join("\n"));
      }}>
        <label className="field">
          <span>Devices</span>
          <textarea className="input mono" rows={4} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)}
            placeholder={"1401, TV, AA:BB:CC:DD:EE:FF" + (ipads ? "\n1401, iPad, DMPX1234ABCD" : "\n1402, Chromecast, AA:BB:CC:DD:EE:01")} />
        </label>
        <p className="muted" style={{ fontSize: 13, margin: "8px 0" }}>
          Types: TV, Chromecast, set-top box{ipads ? " and iPad" : ""}. For TVs the MAC address is the surest choice, because many don&apos;t share their serial number.
        </p>
        {left.length > 0 && <ul className="notice notice-error" role="alert" style={{ listStyle: "none" }}>
          {left.map(({ row, message }, i) => <li key={i}><strong>{row.roomNumber || "No room"} {TYPES[row.kind]}</strong>: {message}</li>)}
        </ul>}
        <button type="submit" className="btn btn-primary" style={{ marginTop: 8 }} disabled={busy || rows.length === 0 || rows.length > 1000}>
          {rows.length > 1000 ? "Add up to 1,000 at a time" : rows.length > 1 ? `Add ${rows.length} devices` : "Add device"}
        </button>
      </form>
    </section>
  );
}

function Assign({ arrival, busy, assign, ignore }: { arrival: Arrival; busy: boolean; assign: (room: string, kind: DeviceKind) => void; ignore: () => void }) {
  const [room, setRoom] = useState("");
  const [kind, setKind] = useState<DeviceKind>(arrival.found.kind ?? "tv");
  const who = arrival.mac ?? arrival.ip;
  return (
    <form style={{ display: "flex", gap: 6, alignItems: "center" }} onSubmit={(e) => { e.preventDefault(); assign(room.trim(), kind); }}>
      <input className="input" style={{ width: 84 }} required maxLength={20} placeholder="Room" aria-label={`Room for ${who}`} value={room} onChange={(e) => setRoom(e.target.value)} />
      <select className="select" aria-label={`Type of ${who}`} value={kind} onChange={(e) => setKind(e.target.value as DeviceKind)}>
        {Object.entries(KIND_LABEL).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
      <button type="submit" className="btn btn-sm btn-primary" disabled={busy || !room.trim()}>Add</button>
      <button type="button" className="btn btn-sm" disabled={busy} aria-label={`${arrival.ignored ? "Stop ignoring" : "Ignore"} ${who}`} onClick={ignore}>{arrival.ignored ? "Stop ignoring" : "Ignore"}</button>
    </form>
  );
}

function IpadKey({ token }: { token: string }) {
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function create() {
    if (!confirm("Create a new iPad setup key? Any earlier key stops working for iPads that aren't set up yet.")) return;
    setError(null);
    try {
      setKey((await api<{ key: string }>(token, "/api/ops/tablets/setup-key", { method: "POST" })).key);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">iPad setup key</h2>
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
            Put this key in the hotel app&apos;s settings in your device management (MDM) once. iPads you list above then set themselves up.
          </div>
        </div>
        <button type="button" className="btn btn-sm" onClick={create}>Create key</button>
      </div>
      {error && <p className="notice notice-error" style={{ margin: 16 }} role="alert">{error}</p>}
      {key && <div className="notice" style={{ margin: 16 }} role="status">
        <strong className="mono" style={{ userSelect: "all", overflowWrap: "anywhere" }}>{key}</strong>
        <div>Copy it now. It won&apos;t be shown again.</div>
      </div>}
    </section>
  );
}
