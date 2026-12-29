import { useEffect, useState, useRef } from "react";
import { Open, Panel, Pick, Table } from "../components/gateway/kit";
import { api } from "../lib/api";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { indexTree, type Tree } from "./tree";

import { Coverage, DeviceReview, kindLabel as ONE, when, type Device as Row, type Policy } from "./DeviceReview";

type Model = { model: string; firmware: string; devices: number; hotels: number; faults: number; target: string | null };
type Data = { sampled: string; coverage: Partial<Record<Policy, number>>; rows: Row[]; models: Model[]; off: number; counts: Record<string, number>; total: number; size: number };
const KIND = { all: "Every type", tv: "TVs", "cast-dongle": "Chromecasts", stb: "TV boxes" } as const;
const STATUS: Record<string, [string, string]> = { offline: ["Offline", "status-offline"], degraded: ["Needs attention", "status-degraded"], unknown: ["Unknown", ""], online: ["Online", "status-online"] };
const START = { q: "", kind: "all", status: "all", unit: "", model: "", firmware: "", policy: "" };

/** Every TV, Chromecast and box in every hotel, and the versions they run. */
export function Devices({ tree, admin, showHotel, showRoom }: { admin: boolean; tree: Tree | null | undefined; showHotel: (id: string) => void; showRoom: (id: string, room: string) => void }) {
  const { token } = useCmsAuth();
  const [f, setF] = useState(START), [page, go] = useState(1), [result, setResult] = useState<{ key: string; data: Data }>(), [error, setError] = useState(""), [again, reload] = useState(0);
  const forceRead = useRef(false);
  const [selected, select] = useState<string>();
  const targetPanel = useRef<HTMLDivElement>(null);
  const [confirm, ask] = useState<{ model: string; version: string | null }>();
  useEffect(() => {
    if (confirm) { targetPanel.current?.focus(); targetPanel.current?.scrollIntoView({ block: "center" }); }
  }, [confirm]);
  const [saving, save] = useState(false);
  const key = new URLSearchParams({ ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)), page: String(page) }).toString();
  const set = (patch: Partial<typeof START>) => { select(undefined); ask(undefined); setF({ ...f, ...patch }); go(1); };
  useEffect(() => {
    if (!token) return;
    let live = true, timer: ReturnType<typeof setTimeout>;
    const load = async (force: boolean) => {
      try { const data = await api<Data>(token, "/api/fleet/devices?" + key, { noCache: force }); if (live) { setResult({ key, data }); setError(""); } }
      catch (e) { if (live) { setResult(undefined); select(undefined); ask(undefined); setError((e as Error).message); } }
      if (live) timer = setTimeout(() => load(false), 60_000);
    };
    timer = setTimeout(() => { const force = forceRead.current; forceRead.current = false; void load(force); }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [token, key, again]);
  const choose = async () => {
    if (!token || !confirm || saving) return;
    save(true);
    try {
      await api(token, "/api/fleet/firmware", { method: "PUT", body: confirm });
      ask(undefined);
      forceRead.current = true;
      reload(n => n + 1);
    } catch (e) { setError((e as Error).message); }
    finally { save(false); }
  };
  const fresh = result?.key === key, data = fresh ? result?.data : undefined, places = tree ? indexTree(tree).places : [];
  const detail = fresh && selected && data?.rows.find(d => d.id + "/" + d.endpoint === selected);
  const all = data ? Object.values(data.counts).reduce((n, c) => n + c, 0) : 0, pages = data ? Math.max(1, Math.ceil(data.total / data.size)) : 1;
  return <>
    <header className="cx-head"><h1>Devices</h1><p>Check TV, Chromecast and TV box health across your hotels. Open a device for troubleshooting steps.</p></header>
    {detail && <DeviceReview device={detail} admin={admin} close={() => select(undefined)} open={() => {
      select(undefined);
      if (detail.room) showRoom(detail.id, detail.room); else showHotel(detail.id);
    }} />}
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    <section className="panel">
      <div className="cx-tools">
        <input className="input" type="search" aria-label="Find a device" placeholder="Hotel, room, ID, model or version" value={f.q} maxLength={80} onChange={(e) => set({ q: e.target.value })} />
        <Pick label="Type" value={f.kind} options={Object.entries(KIND)} onChange={(kind) => set({ kind })} />
        {places.length > 0 && <Pick label="Where" value={f.unit} options={[["", "Every hotel"], ...places.map(([id, label]): [string, string] => [id, label])]} onChange={(unit) => set({ unit })} />}
      </div>
      <div className="cx-tools">
        <button className="btn btn-sm" onClick={() => { setF(START); go(1); ask(undefined); }}>Reset filters</button>
        <span className="cx-grow" />
        <span className="cx-hint" aria-live="polite">{data && fresh ? "Snapshot " + when(data.sampled) : error ? "Unavailable" : "Loading…"}</span>
        <button className="btn btn-sm" onClick={() => { forceRead.current = true; reload(n => n + 1); }}>Refresh</button>
      </div>
      {data && <Coverage counts={data.coverage} selected={f.policy} pick={policy => set({ policy, status: "all", model: "", firmware: "" })} />}
      <div className="cx-tools" role="group" aria-label="State">
        <button type="button" className="btn btn-sm" aria-pressed={f.status === "all"} onClick={() => set({ status: "all" })}>All {data ? all.toLocaleString() : ""}</button>
        {Object.entries(STATUS).map(([id, [label]]) => <button key={id} type="button" className="btn btn-sm" aria-pressed={f.status === id} onClick={() => set({ status: id })}>{label} {data ? (data.counts[id] ?? 0).toLocaleString() : ""}</button>)}
        {f.model && <button type="button" className="btn btn-sm" onClick={() => set({ model: "", firmware: "" })}>Only {f.model}{f.firmware ? ", version " + f.firmware : ""}. Show all</button>}
      </div>
      <div style={{ opacity: fresh ? 1 : 0.55 }} aria-busy={!fresh}><Table head={["Hotel", "Room", "Device", "Version", "State", "Last seen"]} empty={!data ? "Loading…" : all || f.policy || f.model || f.q ? "No device matches." : "No devices reported yet."}>
        {(data?.rows ?? []).map((r, i) => <tr key={r.id + r.room + i} onClick={() => select(r.id + "/" + r.endpoint)}>
          <td><Open onClick={() => select(r.id + "/" + r.endpoint)}>{r.name}</Open></td><td>{r.room ?? "No room"}</td>
          <td>{[r.brand, r.model].filter(Boolean).join(" ") || ONE[r.kind]}{(r.brand || r.model) && <small className="cx-hint">{ONE[r.kind]}</small>}</td><td>{r.firmware || "Not reported"}{r.off && <small className="cx-hint">Should be {r.target}</small>}</td>
          <td><span className={"status " + (STATUS[r.status]?.[1] ?? "")}>{STATUS[r.status]?.[0] ?? r.status}</span></td><td>{when(r.seen)}</td></tr>)}
      </Table></div>
      {data && data.total > data.size && <div className="cx-tools"><span className="cx-hint">{((page - 1) * data.size + 1).toLocaleString()} to {Math.min(page * data.size, data.total).toLocaleString()} of {data.total.toLocaleString()}</span><span className="cx-grow" />
        <button type="button" className="btn btn-sm" disabled={page <= 1} onClick={() => go(page - 1)}>Previous</button><button type="button" className="btn btn-sm" disabled={page >= pages} onClick={() => go(page + 1)}>Next</button></div>}
    </section>
    <Panel title="Models and versions" note="Choose one to see where it is. Pick the version each model should run, and devices on another version are listed above.">
      {admin && confirm && <div className="panel" ref={targetPanel} tabIndex={-1} role="group" aria-label="Review firmware target">
        <strong>{confirm.version ? "Set " + confirm.model + " to " + confirm.version : "Clear the target for " + confirm.model} across all hotels?</strong>
        <p>This changes reporting for every matching model, including hotels outside these filters. No firmware will be installed.</p>
        <div className="cx-tools">
          <button className="btn btn-primary" disabled={saving} onClick={() => void choose()}>Confirm change</button>
          <button className="btn" disabled={saving} onClick={() => ask(undefined)}>Cancel</button>
        </div>
      </div>}
      <Table head={["Model", "Version", "Devices", "Hotels", "Offline or faulty", ""]} empty={data ? "No hotel has reported a model yet." : "Loading…"}>
        {(data?.models ?? []).map((m) => <tr key={m.model + m.firmware} onClick={() => { set({ model: m.model, firmware: m.firmware, status: "all", policy: "" }); window.scrollTo({ top: 0 }); }}>
          <td><Open onClick={() => { set({ model: m.model, firmware: m.firmware, status: "all", policy: "" }); window.scrollTo({ top: 0 }); }}>{m.model}</Open></td><td>{m.firmware || "Not reported"}</td>
          <td className="cx-num">{m.devices.toLocaleString()}</td><td className="cx-num">{m.hotels.toLocaleString()}</td><td className="cx-num">{m.faults ? <span className="status status-offline">{m.faults.toLocaleString()}</span> : "None"}</td>
          <td onClick={(e) => e.stopPropagation()}>{m.target && m.target === m.firmware ? <><span className="status status-online">Chosen version</span>{" "}{admin && <button type="button" className="btn btn-sm" style={{ marginLeft: 8 }} onClick={() => ask({ model: m.model, version: null })}>Clear target</button>}</>
            : admin && m.firmware ? <button type="button" className="btn btn-sm" onClick={() => ask({ model: m.model, version: m.firmware })}>Set target</button> : null}</td></tr>)}
      </Table>
    </Panel>
  </>;
}
