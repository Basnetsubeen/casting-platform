import { useEffect, useState } from "react";
import { Open, Panel, Pick, Table } from "../components/gateway/kit";
import { api } from "../lib/api";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { indexTree, type Tree } from "./tree";

type Row = { id: string; name: string; room: string | null; kind: string; brand: string; model: string; firmware: string; status: string; target: string | null; off: boolean; seen: string | null; received: string | null };
type Model = { model: string; firmware: string; devices: number; hotels: number; faults: number; target: string | null };
type Data = { rows: Row[]; models: Model[]; off: number; counts: Record<string, number>; total: number; size: number };
const KIND = { all: "Every type", tv: "TVs", "cast-dongle": "Chromecasts", stb: "TV boxes" } as const, ONE: Record<string, string> = { tv: "TV", "cast-dongle": "Chromecast", stb: "TV box" };
const STATUS: Record<string, [string, string]> = { offline: ["Offline", "status-offline"], degraded: ["Needs attention", "status-degraded"], unknown: ["Unknown", ""], online: ["Online", "status-online"] };
const when = (v: string | null) => (v ? new Date(v).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "Never");
const START = { q: "", kind: "all", status: "all", unit: "", model: "", firmware: "", off: "" };

/** Every TV, Chromecast and box in every hotel, and the versions they run. */
export function Devices({ tree, admin, showHotel, showRoom }: { admin: boolean; tree: Tree | null | undefined; showHotel: (id: string) => void; showRoom: (id: string, room: string) => void }) {
  const { token } = useCmsAuth();
  const [f, setF] = useState(START), [page, go] = useState(1), [result, setResult] = useState<{ key: string; data: Data }>(), [error, setError] = useState(""), [again, reload] = useState(0);
  const key = new URLSearchParams({ ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)), page: String(page) }).toString();
  const set = (patch: Partial<typeof START>) => { setF({ ...f, ...patch }); go(1); };
  useEffect(() => {
    if (!token) return;
    let live = true, timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try { const data = await api<Data>(token, "/api/fleet/devices?" + key); if (live) { setResult({ key, data }); setError(""); } }
      catch (e) { if (live) setError((e as Error).message); }
      if (live) timer = setTimeout(load, 60_000);
    };
    timer = setTimeout(load, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [token, key, again]);
  const choose = (model: string, version: string | null) => api(token!, "/api/fleet/firmware", { method: "PUT", body: { model, version } }).then(() => reload((n) => n + 1), (e: Error) => setError(e.message));
  const data = result?.data, fresh = result?.key === key, places = tree ? indexTree(tree).places : [];
  const all = data ? Object.values(data.counts).reduce((n, c) => n + c, 0) : 0, pages = data ? Math.max(1, Math.ceil(data.total / data.size)) : 1;
  return <>
    <header className="cx-head"><h1>Devices</h1><p>Every TV, Chromecast and TV box you can see, in every hotel. Devices of a hotel that stopped reporting are shown as unknown.</p></header>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    <section className="panel">
      <div className="cx-tools">
        <input className="input" type="search" aria-label="Find a device" placeholder="Hotel, room, model or version" value={f.q} maxLength={80} onChange={(e) => set({ q: e.target.value })} />
        <Pick label="Type" value={f.kind} options={Object.entries(KIND)} onChange={(kind) => set({ kind })} />
        {places.length > 0 && <Pick label="Where" value={f.unit} options={[["", "Every hotel"], ...places.map(([id, label]): [string, string] => [id, label])]} onChange={(unit) => set({ unit })} />}
      </div>
      <div className="cx-tools" role="group" aria-label="State">
        <button type="button" className="btn btn-sm" aria-pressed={f.status === "all"} onClick={() => set({ status: "all" })}>All {data ? all.toLocaleString() : ""}</button>
        {Object.entries(STATUS).map(([id, [label]]) => <button key={id} type="button" className="btn btn-sm" aria-pressed={f.status === id} onClick={() => set({ status: id })}>{label} {data ? (data.counts[id] ?? 0).toLocaleString() : ""}</button>)}
        {(!!data?.off || f.off) && <button type="button" className="btn btn-sm" aria-pressed={!!f.off} onClick={() => set({ off: f.off ? "" : "1" })}>Not on the chosen version {data ? data.off.toLocaleString() : ""}</button>}
        {f.model && <button type="button" className="btn btn-sm" onClick={() => set({ model: "", firmware: "" })}>Only {f.model}{f.firmware ? ", version " + f.firmware : ""}. Show all</button>}
      </div>
      <div style={{ opacity: fresh ? 1 : 0.55 }} aria-busy={!fresh}><Table head={["Hotel", "Room", "Device", "Version", "State", "Last seen"]} empty={!data ? "Loading…" : all ? "No device matches." : "No devices reported yet."}>
        {(data?.rows ?? []).map((r, i) => <tr key={r.id + r.room + i} onClick={() => (r.room ? showRoom(r.id, r.room) : showHotel(r.id))}>
          <td><Open onClick={() => (r.room ? showRoom(r.id, r.room) : showHotel(r.id))}>{r.name}</Open></td><td>{r.room ?? "No room"}</td>
          <td>{[r.brand, r.model].filter(Boolean).join(" ") || ONE[r.kind]}{(r.brand || r.model) && <small className="cx-hint">{ONE[r.kind]}</small>}</td><td>{r.firmware || "Not reported"}{r.off && <small className="cx-hint">Should be {r.target}</small>}</td>
          <td><span className={"status " + (STATUS[r.status]?.[1] ?? "")}>{STATUS[r.status]?.[0] ?? r.status}</span></td><td>{when(r.seen)}</td></tr>)}
      </Table></div>
      {data && data.total > data.size && <div className="cx-tools"><span className="cx-hint">{((page - 1) * data.size + 1).toLocaleString()} to {Math.min(page * data.size, data.total).toLocaleString()} of {data.total.toLocaleString()}</span><span className="cx-grow" />
        <button type="button" className="btn btn-sm" disabled={page <= 1} onClick={() => go(page - 1)}>Previous</button><button type="button" className="btn btn-sm" disabled={page >= pages} onClick={() => go(page + 1)}>Next</button></div>}
    </section>
    <Panel title="Models and versions" note="Choose one to see where it is. Pick the version each model should run, and devices on another version are listed above.">
      <Table head={["Model", "Version", "Devices", "Hotels", "Offline or faulty", ""]} empty={data ? "No hotel has reported a model yet." : "Loading…"}>
        {(data?.models ?? []).map((m) => <tr key={m.model + m.firmware} onClick={() => { set({ model: m.model, firmware: m.firmware, status: "all" }); window.scrollTo({ top: 0 }); }}>
          <td><Open onClick={() => { set({ model: m.model, firmware: m.firmware, status: "all" }); window.scrollTo({ top: 0 }); }}>{m.model}</Open></td><td>{m.firmware || "Not reported"}</td>
          <td className="cx-num">{m.devices.toLocaleString()}</td><td className="cx-num">{m.hotels.toLocaleString()}</td><td className="cx-num">{m.faults ? <span className="status status-offline">{m.faults.toLocaleString()}</span> : "None"}</td>
          <td onClick={(e) => e.stopPropagation()}>{m.target && m.target === m.firmware ? <><span className="status status-online">Chosen version</span>{" "}{admin && <button type="button" className="btn btn-sm" style={{ marginLeft: 8 }} onClick={() => void choose(m.model, null)}>Clear</button>}</>
            : admin && m.firmware ? <button type="button" className="btn btn-sm" onClick={() => void choose(m.model, m.firmware)}>Use this version</button> : null}</td></tr>)}
      </Table>
    </Panel>
  </>;
}
