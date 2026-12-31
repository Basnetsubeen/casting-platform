"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useNetworkPorts } from "../../hooks/useNetworkPorts";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import { Num, Open, Panel, Pick, Table, Text, Tick } from "../gateway/kit";
import LineChart from "../LineChart";
import { Flow3d, toneOf, useSolid } from "../scene/View";
import type { Stop } from "../scene/flow";
import Drawer from "../Drawer";
import SaveDrawer from "../wifi/SaveDrawer";
import { aerial, channelState, CHECKS, download, mbps, newId, place, satellite, signalState, sourceName, SYSTEMS, tunerKey, useHeadend, VIDEO, type Channel, type Found, type Headend, type Point, type Signal, type Source, type System, type Tuner, type Tuning, type Use } from "./headend-data";

const still = { cursor: "default" } as const;
const State = ({ of: [text, tone] }: { of: readonly [string, string] }) => <span className={"status status-" + tone}>{text}</span>;
const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** Waits for the headend, and says plainly when its live readings are missing. */
function Ready({ use, children }: { use: Use; children: (d: Headend) => React.ReactNode }) {
  const { data, error, load } = use;
  if (!data) return <section className="panel"><div className="empty">{error ? <><p role="alert">{error}</p><button type="button" className="btn" onClick={() => void load()}>Try again</button></> : "Loading…"}</div></section>;
  return <>
    {error && <p className="notice notice-error" role="alert">These readings are old. {error}</p>}
    {!data.live && <p className="notice notice-error" role="alert">The headend service isn’t answering. Settings are shown, but not what is on air.</p>}
    {data.live && !data.live.engine && <p className="notice notice-error" role="alert">The TV receiver program is missing on this server. Reinstall the appliance release.</p>}
    {children(data)}
  </>;
}

/** What is left before guests can watch. Gone once every step is done. */
function Setup({ d, manage, onAdd }: { d: Headend; manage: boolean; onAdd: () => void }) {
  const steps: [boolean, string, React.ReactNode][] = [
    [!!d.output.interfaceName, "Choose the port that leads to the TVs", <Link key="o" className="btn btn-sm" href="/iptv/headend-output">Choose port</Link>],
    [d.inputs.length > 0, "Add a signal from an aerial, dish, cable or provider", manage && <button key="s" type="button" className="btn btn-sm" onClick={onAdd}>Add signal</button>],
    [d.services.length > 0, "Pick the channels guests can watch", <Link key="c" className="btn btn-sm" href="/iptv/headend-channels">Pick channels</Link>],
  ];
  const next = steps.findIndex(([done]) => !done);
  if (next < 0) return null;
  return <Panel title="Finish setting up" note={`${steps.filter(([done]) => done).length} of ${steps.length} steps done`}><ol className="he-steps">
    {steps.map(([done, text, action], i) => <li key={text} data-done={done || undefined}><span className={"status status-" + (done ? "online" : "unknown")}>{done ? "Done" : "Step " + (i + 1)}</span><span className="cx-grow">{text}</span>{i === next && action}</li>)}</ol></Panel>;
}

/** TV and IPTV → Headend → Signals. */
export function Signals() {
  const use = useHeadend(), { manage } = use;
  const router = useRouter(), { solid, lost, button } = useSolid();
  const [open, setOpen] = useState<string | null>(null), [adding, setAdding] = useState<Partial<Signal> | null>(null), [search, setSearch] = useState(false);
  return <Ready use={use}>{(d) => {
    const live = new Map(d.live?.inputs.map((i) => [i.id, i])), on = d.inputs.filter((i) => i.enabled), tuners = d.live?.tuners ?? [];
    const good = on.filter((i) => live.get(i.id)?.state === "ok").length, air = d.live?.services.filter((s) => s.state === "ok") ?? [], spare = air.filter((s) => s.on === "backup").length;
    const user = (t: Tuner) => d.inputs.find((i) => i.source.type === "tuner" && tunerKey(i.source) === tunerKey(t));
    const current = d.inputs.find((i) => i.id === open);
    return <>
      <Setup d={d} manage={manage} onAdd={() => setAdding({})} />
      {!!d.inputs.length && <div className="kpis">
        <div className="kpi" data-tone={d.live && good < on.length ? "bad" : undefined}><div className="kpi-label">Signals received</div><div className="kpi-value">{d.live ? good : "—"}<span className="muted" style={{ fontSize: 16 }}> / {on.length}</span></div><div className="kpi-note">{d.live && good < on.length ? "Open the ones without a signal" : "Aerial, dish, cable and IP"}</div></div>
        <div className="kpi" data-tone={d.live && air.length < d.services.length ? "warn" : undefined}><div className="kpi-label">Channels on air</div><div className="kpi-value">{d.live ? air.length : "—"}<span className="muted" style={{ fontSize: 16 }}> / {d.services.length}</span></div><div className="kpi-note">{d.live && !d.live.sending && d.services.length ? "The port to the TVs is down" : spare ? count(spare, "channel") + " on a backup" : "Sent to the TV network"}</div></div>
        <div className="kpi"><div className="kpi-label">Data to the TVs</div><div className="kpi-value">{d.live ? (air.reduce((n, s) => n + s.bitrate, 0) / 1e6).toFixed(1) : "—"}</div><div className="kpi-note">Mbps, if every channel is watched</div></div>
      </div>}
      {!!d.inputs.length && button && <Panel title="From the aerial to the TVs" note="Dots are TV data now." action={button}>{solid && <Flow3d centre="Headend" lost={lost} open={(id) => id.startsWith("out:") ? router.push("/iptv/headend-channels") : setOpen(id)} stops={[
        ...d.inputs.map((i): Stop => { const l = live.get(i.id), [text, as] = signalState(l?.state); return { id: i.id, side: "in", name: i.name, note: [text, l?.bitrate ? mbps(l.bitrate) : ""].filter(Boolean).join(", "), tone: toneOf(as), flow: l ? l.bitrate / 1e6 : null, dim: !i.enabled }; }),
        ...d.services.map((c): Stop => { const l = d.live?.services.find((x) => x.id === c.id), [text, as] = channelState(l?.state); return { id: "out:" + c.id, side: "out", name: c.name, note: text, tone: toneOf(as), flow: l ? l.bitrate / 1e6 : null }; })]} />}</Panel>}
      <Panel title="Signals" note="Everything the hotel receives. Open one to see its checks and history."
        action={manage && <div className="cx-buttons">{tuners.length > 0 && <button type="button" className="btn btn-sm" onClick={() => setSearch(true)}>Search for channels</button>}<button type="button" className="btn btn-primary btn-sm" onClick={() => setAdding({})}>Add signal</button></div>}>
        <Table head={["Signal", "State", "Strength", "Quality", "Data", "Channels", "Checks"]} empty="No signals yet. Search for channels on a tuner, or add a signal you know.">
          {d.inputs.map((i) => { const l = live.get(i.id), failing = l?.checks.filter((c) => !c.ok) ?? [];
            return <tr key={i.id} className={i.enabled ? undefined : "cx-off"} style={still}>
              <td><Open onClick={() => setOpen(i.id)}>{i.name}</Open><small className="cx-hint">{sourceName(i.source, tuners)}</small></td>
              <td><State of={signalState(l?.state)} /></td>
              <td className="cx-num">{l?.signal ? l.signal.strength + "%" : "—"}</td><td className="cx-num">{l?.signal ? l.signal.quality + "%" : "—"}</td>
              <td className="cx-num">{mbps(l?.bitrate)}</td>
              <td className="cx-num">{l?.services.length ?? "—"}<small className="cx-hint">{count(d.services.filter((s) => s.inputId === i.id).length, "in use", "in use")}</small></td>
              <td style={{ whiteSpace: "normal" }}>{!l || l.state === "off" ? "—" : !failing.length ? "All pass" : failing.length === l.checks.length ? "None pass" : count(failing.length, "problem")}</td></tr>; })}
        </Table></Panel>
      <Panel title="Tuners in this server" note="Each tuner receives one signal, with every channel on it.">
        <Table head={["Tuner", "Receives", "TV card slot", "Used by"]} empty="No tuners found. Connect a TV tuner card or USB tuner, or add a signal that arrives over the network.">
          {tuners.map((t) => <tr key={tunerKey(t)} style={still}><td><strong>{t.name}</strong></td><td style={{ whiteSpace: "normal" }}>{t.systems.map((s) => SYSTEMS[s]).join(", ") || "Not reported"}</td><td>{t.cardSlot ? "Yes" : "No"}</td><td>{user(t)?.name ?? "Free"}</td></tr>)}
        </Table></Panel>
      {(current || adding) && <SignalDrawer key={current?.id ?? "new"} use={use} d={d} signal={current ?? null} start={adding ?? {}} onClose={() => { setOpen(null); setAdding(null); }} />}
      {search && <SearchDrawer use={use} d={d} onClose={() => setSearch(false)} onAdd={(s) => { setSearch(false); setAdding(s); }} />}
    </>;
  }}</Ready>;
}

const blank = (t?: Tuner): Source => t ? { type: "tuner", adapter: t.adapter, frontend: t.frontend, tuning: { system: t.systems.includes("DVBT2") ? "DVBT2" : t.systems[0] ?? "DVBT", frequency: satellite(t.systems[0] ?? "DVBT") ? 11_778_000 : 474_000, bandwidth: 8, ...(aerial(t.systems[0] ?? "DVBT") ? {} : { symbolRate: 27_500_000 }) } }
  : { type: "ip", address: "", port: 5000, rtp: false, interfaceName: null };

function TuningFields({ value: t, tuner, onChange }: { value: Tuning; tuner?: Tuner; onChange: (t: Tuning) => void }) {
  const set = (patch: Partial<Tuning>) => onChange({ ...t, ...patch }), systems = tuner?.systems.length ? tuner.systems : (Object.keys(SYSTEMS) as System[]);
  return <>
    <Pick label="Kind of signal" value={t.system} options={systems.map((s) => [s, SYSTEMS[s]])} onChange={(v) => { const system = v as System; set({ system, ...(aerial(system) ? { symbolRate: undefined, bandwidth: t.bandwidth ?? 8 } : { symbolRate: t.symbolRate ?? 6_900_000 }) }); }} />
    <label className="field"><span>Frequency (MHz)</span><input className="input" type="number" step="any" min={47} max={13250} required value={t.frequency ? t.frequency / 1000 : ""} onChange={(e) => set({ frequency: Math.round(Number(e.target.value) * 1000) })} /><small className="cx-hint">{satellite(t.system) ? "As printed on the satellite’s transponder list." : "From the transmitter or cable provider’s list."}</small></label>
    {aerial(t.system) && <Pick label="Channel width" value={String(t.bandwidth ?? 8)} options={[["6", "6 MHz"], ["7", "7 MHz"], ["8", "8 MHz"]]} onChange={(v) => set({ bandwidth: Number(v) as 8 })} />}
    {t.system === "DVBT2" && <Num label="Layer (PLP)" min={0} max={255} value={t.plp ?? 0} onChange={(plp) => set({ plp })} hint="Leave at 0 unless the provider gives a number." />}
    {!aerial(t.system) && <Num label="Symbol rate (thousands)" min={1000} max={60000} value={t.symbolRate ? t.symbolRate / 1000 : undefined} onChange={(v) => set({ symbolRate: Math.round(v * 1000) })} />}
    {satellite(t.system) && <><Pick label="Polarisation" value={t.polarisation ?? "H"} options={[["H", "Horizontal"], ["V", "Vertical"], ["L", "Circular left"], ["R", "Circular right"]]} onChange={(v) => set({ polarisation: v as "H" })} />
      <Pick label="Dish switch (DiSEqC)" value={String(t.satellite ?? 0)} options={[["0", "No switch"], ["1", "Position 1"], ["2", "Position 2"], ["3", "Position 3"], ["4", "Position 4"]]} onChange={(v) => set({ satellite: Number(v) })} /></>}
  </>;
}

function SignalDrawer({ use, d, signal, start, onClose }: { use: Use; d: Headend; signal: Signal | null; start: Partial<Signal>; onClose: () => void }) {
  const { token, can } = useCmsAuth(), { ports } = useNetworkPorts(can("network.manage") ? token : null);
  const tuners = d.live?.tuners ?? [], busy = (t: Tuner) => d.inputs.some((i) => i.id !== signal?.id && i.enabled && i.source.type === "tuner" && tunerKey(i.source) === tunerKey(t)), free = tuners.filter((t) => !busy(t));
  const [f, setF] = useState<Signal>(() => signal ?? { id: newId(), name: "", enabled: true, source: blank(free[0]), ...start });
  const s = f.source, source = (v: Source) => setF((old) => ({ ...old, source: v }));
  const l = d.live?.inputs.find((i) => i.id === signal?.id), history = usePoll<Point[]>(signal ? `/api/headend/inputs/${signal.id}/history` : null, 30_000);
  const used = d.services.filter((c) => c.inputId === signal?.id);
  const form = <div className="form-grid">
    <Text label="Name" value={f.name} placeholder="Roof aerial, news channels" onChange={(name) => setF({ ...f, name })} wide />
    <Pick label="Arrives by" value={s.type === "ip" ? "ip" : tunerKey(s)} wide onChange={(v) => { const t = tuners.find((x) => tunerKey(x) === v); source(blank(t)); }}
      options={[...tuners.map((t): [string, string] => [tunerKey(t), t.name + (busy(t) ? " (in use)" : "")]), ...(s.type === "tuner" && !tuners.some((t) => tunerKey(t) === tunerKey(s)) ? [[tunerKey(s), "Tuner that isn’t connected"] as [string, string]] : []), ["ip", "The network (IP)"]]} />
    {s.type === "tuner" ? <TuningFields value={s.tuning} tuner={tuners.find((t) => tunerKey(t) === tunerKey(s))} onChange={(tuning) => source({ ...s, tuning })} /> : <>
      <Text label="Multicast address" value={s.address} placeholder="239.1.1.1" mono onChange={(address) => source({ ...s, address })} />
      <Num label="Port" min={1} max={65535} value={s.port} onChange={(port) => source({ ...s, port })} />
      <Pick label="Network port it arrives on" value={s.interfaceName ?? ""} none="Any port" options={portOptions(ports, s.interfaceName)} onChange={(v) => source({ ...s, interfaceName: v || null })} wide />
      <Tick label="The provider sends RTP" checked={s.rtp} onChange={(rtp) => source({ ...s, rtp })} /></>}
    <Tick label="Receive this signal" checked={f.enabled} onChange={(enabled) => setF({ ...f, enabled })} hint={used.length && !f.enabled ? count(used.length, "channel") + " will go off air, unless it has a backup." : undefined} />
  </div>;
  const live = signal && <div className="he-live">
    <p><State of={signalState(l?.state)} /> {l?.networkName && <span className="muted">{l.networkName}</span>}</p>
    {l && l.checks.length > 0 && <ul className="he-checks">{l.checks.map((c) => <li key={c.id}><span className={"status status-" + (c.ok ? "online" : "offline")}>{c.ok ? "Pass" : "Problem"}</span><span>{CHECKS[c.id][0]}{!c.ok && <small className="cx-hint">{CHECKS[c.id][1]}{c.count ? ` ${count(c.count, "packet")} in the last minute.` : ""}</small>}</span></li>)}</ul>}
    {history && s.type === "tuner" && <LineChart title="Signal, last 24 hours" unit="%" max={100} times={history.map((p) => p.t)} series={[{ name: "Strength", values: history.map((p) => p.strength) }, { name: "Quality", values: history.map((p) => p.quality) }]} />}
    {history && <LineChart title="Lost or damaged packets each minute" unit="packets" times={history.map((p) => p.t)} series={[{ name: "Packets", values: history.map((p) => p.errors) }]} />}
  </div>;
  if (!use.manage) return <Drawer title={signal?.name ?? "Signal"} onClose={onClose}>{live}</Drawer>;
  const save = () => use.save({ inputs: signal ? d.inputs.map((i) => (i.id === signal.id ? f : i)) : [...d.inputs, f] });
  return <SaveDrawer title={signal?.name ?? "Add signal"} onClose={onClose} save={save} action={signal ? "Save" : "Add signal"}
    remove={signal && !used.length ? { ask: `Delete ${signal.name}?`, run: () => use.save({ inputs: d.inputs.filter((i) => i.id !== signal.id) }) } : undefined}>
    {live}{signal && <h3 className="cx-subhead">Settings</h3>}{form}
    {!!used.length && <p className="cx-hint">Used by {count(used.length, "channel")}. Remove {used.length === 1 ? "it" : "them"} from the TVs before deleting this signal.</p>}
  </SaveDrawer>;
}
const ROLE: Record<string, string> = { WAN: "Internet", IPTV: "TV", LAN: "Private network", CORPORATE: "Staff", VLAN_TRUNK: "Shared networks" };
/** Ports TV signals may use. The saved one stays in the list even when the ports can't be read. */
function portOptions(ports: ReturnType<typeof useNetworkPorts>["ports"], saved: string | null): [string, string][] {
  const list = ports.filter((p) => ROLE[p.role]).map((p): [string, string] => [p.portId, `Port ${p.portId.replace("port", "")}, ${ROLE[p.role]}`]);
  return !saved || list.some(([id]) => id === saved) ? list : [[saved, saved], ...list];
}

function SearchDrawer({ use, d, onClose, onAdd }: { use: Use; d: Headend; onClose: () => void; onAdd: (s: Partial<Signal>) => void }) {
  const busy = (t: Tuner) => d.inputs.some((i) => i.enabled && i.source.type === "tuner" && tunerKey(i.source) === tunerKey(t));
  const free = (d.live?.tuners ?? []).filter((t) => !busy(t)), scan = d.live?.scan;
  const [key, setKey] = useState(free[0] ? tunerKey(free[0]) : ""), tuner = free.find((t) => tunerKey(t) === key);
  const [plan, setPlan] = useState("europe"), [from, setFrom] = useState<Tuning | null>(null), [error, setError] = useState("");
  const byAir = !!tuner?.systems.some(aerial), begin = blank(tuner), first = from ?? (begin.type === "tuner" ? begin.tuning : null);
  const run = async (path: string, body: object) => { setError(""); try { await api(use.token, "/api/headend" + path, { method: "POST", body }); await use.load(); } catch (e) { setError((e as Error).message); } };
  // A search holds its tuner, so adding what it found ends it.
  const take = async (s: Partial<Signal>) => { if (scan?.running) await run("/scan/stop", {}); onAdd(s); };
  const known = (t: Tuning) => d.inputs.some((i) => i.source.type === "tuner" && i.source.tuning.frequency === t.frequency);
  return <Drawer title="Search for channels" onClose={onClose}>
    {!free.length ? <p>Every tuner is in use. Switch a signal off to free its tuner, or add another tuner. A search never interrupts channels guests are watching.</p> : <div className="form-grid">
      <Pick label="Tuner" value={key} options={free.map((t) => [tunerKey(t), t.name])} onChange={(v) => { setKey(v); setFrom(null); }} wide />
      {byAir ? <Pick label="Country" value={plan} options={[["europe", "Europe"], ["australia", "Australia"], ["new-zealand", "New Zealand"]]} onChange={setPlan} wide hint="Decides which frequencies are tried." />
        : first && <TuningFields value={first} tuner={tuner} onChange={setFrom} />}
      {!byAir && <p className="cx-hint span-2">The search starts here, then follows the other frequencies this network lists.</p>}
    </div>}
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    <div className="cx-actions"><span className="cx-grow" />{scan?.running ? <button type="button" className="btn" onClick={() => void run("/scan/stop", {})}>Stop search</button>
      : <button type="button" className="btn btn-primary" disabled={!tuner} onClick={() => void run("/scan", { adapter: tuner!.adapter, frontend: tuner!.frontend, ...(byAir ? { plan } : { from: first }) })}>Start search</button>}</div>
    {scan && <><div className="he-progress"><progress max={scan.total} value={scan.done} aria-label="Search progress" /><span role="status">{scan.running ? `Trying ${Math.min(scan.done + 1, scan.total)} of ${scan.total}` : scan.stopped ? "Search stopped" : "Search finished"}. {count(scan.found.reduce((n, f) => n + f.mux.services.length, 0), "channel")} on {count(scan.found.length, "signal")}.</span></div>
      {scan.found.map((f) => <section key={f.tuning.system + f.tuning.frequency + f.tuning.polarisation} className="he-found"><div className="cx-row"><div className="cx-grow"><strong>{f.mux.networkName ?? "Unnamed network"}</strong><small className="cx-hint">{SYSTEMS[f.tuning.system]}, {place(f.tuning)}</small></div>
        {known(f.tuning) ? <span className="muted">Added</span> : <button type="button" className="btn btn-sm" onClick={() => void take({ name: `${f.mux.networkName ?? "Signal"} ${f.tuning.frequency / 1000}`, source: { type: "tuner", ...scan.tuner, tuning: f.tuning } })}>Add signal</button>}</div>
        <p className="muted">{f.mux.services.map((s) => s.name + (s.scrambled ? " (locked)" : "")).join(", ")}</p></section>)}</>}
  </Drawer>;
}

type Row = Found & { inputId: string; key: string };
/** TV and IPTV → Headend → Channels. */
export function Lineup() {
  const use = useHeadend();
  const [find, setFind] = useState(""), [picked, setPicked] = useState<string[]>([]), [first, setFirst] = useState<number>(), [busy, setBusy] = useState(false), [error, setError] = useState(""), [note, setNote] = useState(""), [open, setOpen] = useState<string | null>(null);
  return <Ready use={use}>{(d) => {
    const name = (id: string) => d.inputs.find((i) => i.id === id)?.name ?? "A deleted signal", live = new Map(d.live?.services.map((s) => [s.id, s]));
    const all: Row[] = (d.live?.inputs ?? []).flatMap((i) => i.services.filter((s) => s.kind !== "DATA").map((s) => ({ ...s, inputId: i.id, key: i.id + "/" + s.sid })));
    const rest = all.filter((s) => !d.services.some((c) => c.inputId === s.inputId && c.sid === s.sid)), shown = rest.filter((s) => (s.name + " " + s.provider + " " + name(s.inputId)).toLowerCase().includes(find.trim().toLowerCase()));
    const chosen = rest.filter((s) => picked.includes(s.key)), toggle = (keys: string[], on: boolean) => setPicked((old) => [...old.filter((k) => !keys.includes(k)), ...(on ? keys : [])]);
    const add = async () => {
      setBusy(true); setError(""); setNote("");
      try {
        await use.send("POST", "/channels", { channels: chosen.map((s, i) => ({ inputId: s.inputId, sid: s.sid, name: s.name, kind: s.kind, number: first ? first + i : s.number })) });
        setNote(count(chosen.length, "channel") + " added to the TVs."); setPicked([]); setFirst(undefined);
      } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
    };
    const file = (f: string) => { setError(""); void download(use.token, f).catch((e) => setError((e as Error).message)); };
    const current = d.services.find((s) => s.id === open), sorted = [...d.services].sort((a, b) => (a.channel?.number ?? 1e5) - (b.channel?.number ?? 1e5));
    return <>
      {error && <p className="notice notice-error" role="alert">{error}</p>}{note && <p className="notice" role="status">{note}</p>}
      <Panel title="Sent to the TVs" note={<>Names, numbers and what guests see are set under <Link href="/iptv/channels">TV and radio channels</Link>.</>}>
        <Table head={["No.", "Channel", "State", "Signal", "Backup", "Data", "Guide"]} empty="No channels yet. Pick some from your signals below.">
          {sorted.map((c) => { const l = live.get(c.id); return <tr key={c.id} style={still}>
            <td className="cx-num">{c.channel?.number ?? "—"}</td><td><Open onClick={() => setOpen(c.id)}>{c.channel?.name ?? c.name}</Open>{!c.channel ? <small className="cx-hint">Removed from the lineup</small> : !c.channel.isActive && <small className="cx-hint">Hidden from guests</small>}</td>
            <td><State of={channelState(l?.state)} />{l?.on === "backup" && <small className="cx-hint">On its backup</small>}</td><td>{name(c.inputId)}</td>
            <td>{c.backup ? name(c.backup.inputId) : "None"}</td><td className="cx-num">{mbps(l?.bitrate)}</td><td>{l?.programmes ? count(l.programmes, "programme") : "None yet"}</td></tr>; })}
        </Table></Panel>
      <Panel title="Available on your signals" note={d.output.interfaceName ? "Tick the channels guests should have. Each gets its own address on the TV network." : <>First <Link href="/iptv/headend-output">choose the port that leads to the TVs</Link>.</>}>
        <div className="cx-pad cx-line"><label className="field cx-grow"><span>Find a channel</span><input className="input" type="search" value={find} onChange={(e) => setFind(e.target.value)} /></label>
          <Num label="First number" min={1} max={9999} value={first} onChange={(v) => setFirst(v || undefined)} />
          <button type="button" className="btn btn-primary" disabled={busy || !chosen.length || !d.output.interfaceName} onClick={() => void add()}>{chosen.length ? "Add " + count(chosen.length, "channel") : "Add channels"}</button></div>
        {shown.length > 0 && <div className="cx-pad"><Tick label={find ? "Select every match" : "Select all"} checked={shown.every((s) => picked.includes(s.key))} onChange={(on) => toggle(shown.map((s) => s.key), on)} /></div>}
        <Table head={["", "Channel", "Signal", "Kind", "Picture", "State"]} empty={!d.inputs.length ? <>No signals yet. <Link href="/iptv/headend">Add one first</Link>.</> : rest.length ? "No channel matches." : all.length ? "Every channel on your signals is on the TVs." : "Waiting for your signals to list their channels."}>
          {shown.map((s) => <tr key={s.key} style={still}><td><input type="checkbox" aria-label={"Select " + s.name} checked={picked.includes(s.key)} onChange={(e) => toggle([s.key], e.target.checked)} /></td>
            <td><strong>{s.name}</strong>{s.provider && <small className="cx-hint">{s.provider}</small>}</td><td>{name(s.inputId)}</td><td>{s.kind === "TV" ? "TV" : "Radio"}{s.scrambled && <small className="cx-hint">Locked, needs a TV card</small>}</td><td>{s.video ? VIDEO[s.video] : "—"}</td><td><State of={channelState(s.state)} /></td></tr>)}
        </Table></Panel>
      <Panel title="Files for TVs and players" note="Made from the channels guests can see now."><div className="cx-pad cx-buttons">
        {[["channels.m3u", "Channel list (M3U)"], ["channels-vlc.m3u", "Channel list for VLC"], ["channels.xspf", "Channel list (XSPF)"], ["guide.xml", "TV guide (XMLTV)"]].map(([f, label]) => <button key={f} type="button" className="btn btn-sm" onClick={() => file(f)}>{label}</button>)}</div></Panel>
      {current && <ChannelDrawer key={current.id} use={use} c={current} all={all} name={name} onClose={() => setOpen(null)} />}
    </>;
  }}</Ready>;
}

function ChannelDrawer({ use, c, all, name, onClose }: { use: Use; c: Channel; all: Row[]; name: (id: string) => string; onClose: () => void }) {
  const [backup, setBackup] = useState(c.backup ? c.backup.inputId + "/" + c.backup.sid : "");
  // The same channel on another signal comes first: that is nearly always the right backup.
  const same = (s: Row) => s.name.toLowerCase() === c.name.toLowerCase(), others = all.filter((s) => s.inputId !== c.inputId).sort((a, b) => Number(same(b)) - Number(same(a)));
  const save = () => { const at = backup.lastIndexOf("/"); return use.send("PATCH", "/channels/" + c.id, { backup: backup ? { inputId: backup.slice(0, at), sid: Number(backup.slice(at + 1)) } : null }); };
  return <SaveDrawer title={c.channel?.name ?? c.name} onClose={onClose} save={save} remove={{ ask: `Take ${c.name} off the TVs? It also leaves the channel list and the guide.`, run: () => use.send("DELETE", "/channels/" + c.id) }}>
    <dl className="facts"><dt>Signal</dt><dd>{name(c.inputId)}</dd><dt>Service number</dt><dd>{c.sid}</dd><dt>Address on the TV network</dt><dd className="mono">{c.address}:{c.port}</dd></dl>
    <div className="form-grid"><Pick label="Backup" value={backup} none="No backup" wide options={others.map((s) => [s.key, `${s.name} from ${name(s.inputId)}${same(s) ? " (same channel)" : ""}`])} onChange={setBackup}
      hint={others.length ? "Used within seconds when the first signal fails. TVs stay on the same channel. It moves back after a minute of good signal." : "Add a second signal, such as a dish next to an aerial, to choose a backup."} /></div>
  </SaveDrawer>;
}

type Menu = { kind: "menu" | "list"; title: string; lines: string[] } | { kind: "question"; title: string; hidden: boolean } | { kind: "waiting" } | { kind: "closed" };
/** TV and IPTV → Headend → TV cards: the cards that unlock paid channels, and their own menus. */
export function Cards() {
  const use = useHeadend(), [open, setOpen] = useState<Signal | null>(null);
  return <Ready use={use}>{(d) => {
    const rows = d.inputs.flatMap((i) => { const l = d.live?.inputs.find((x) => x.id === i.id), s = i.source, slot = s.type === "tuner" && d.live?.tuners.some((t) => tunerKey(t) === tunerKey(s) && t.cardSlot); return slot || l?.cam ? [{ i, l }] : []; });
    const locked = d.services.filter((c) => d.live?.services.find((s) => s.id === c.id)?.state === "scrambled");
    return <>
      {!!locked.length && <p className="notice notice-error" role="alert">{locked.map((c) => c.name).join(", ")} {locked.length === 1 ? "is" : "are"} locked. Put the right card in the tuner that receives {locked.length === 1 ? "it" : "them"}.</p>}
      <Panel title="TV cards" note="A card from your TV provider unlocks paid channels on the tuner it sits in."><Table head={["Tuner’s signal", "Card", "State", "Locked channels in use", ""]} empty="No tuner with a card slot is in use. Tuners with a slot appear here once they have a signal.">
        {rows.map(({ i, l }) => <tr key={i.id} style={still}><td><strong>{i.name}</strong></td><td>{l?.cam?.name ?? (l?.cam ? "Unnamed card" : "Empty slot")}</td><td><State of={l?.cam?.ready ? ["Ready", "online"] : l?.cam ? ["Not ready", "degraded"] : ["No card", "unknown"]} /></td>
          <td className="cx-num">{d.services.filter((c) => c.inputId === i.id && l?.services.find((s) => s.sid === c.sid)?.scrambled).length}</td><td>{use.manage && l?.cam && <button type="button" className="btn btn-sm" onClick={() => setOpen(i)}>Card menu</button>}</td></tr>)}</Table></Panel>
      {open && <CardMenu token={use.token} signal={open} onClose={() => setOpen(null)} />}
    </>;
  }}</Ready>;
}
function CardMenu({ token, signal, onClose }: { token: string; signal: Signal; onClose: () => void }) {
  const [menu, setMenu] = useState<Menu>({ kind: "waiting" }), [text, setText] = useState(""), [error, setError] = useState(""), [asked, setAsked] = useState(0);
  const send = async (body: object) => { setError(""); try { setMenu(await api<Menu>(token, `/api/headend/inputs/${signal.id}/cam`, { method: "POST", body })); setAsked((n) => n + 1); } catch (e) { setError((e as Error).message); } };
  useEffect(() => { void send({ action: "open" }); return () => { void api(token, `/api/headend/inputs/${signal.id}/cam`, { method: "POST", body: { action: "close" } }).catch(() => {}); }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (menu.kind !== "waiting" || !asked || asked > 20) return; const t = setTimeout(() => void send({ action: "read" }), 1_000); return () => clearTimeout(t); }, [menu, asked]); // eslint-disable-line react-hooks/exhaustive-deps
  return <Drawer title={"Card menu, " + signal.name} onClose={onClose}>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    {menu.kind === "waiting" && !error && <p role="status">{asked > 20 ? "The card isn’t answering. Take it out, put it back and try again." : "Waiting for the card…"}</p>}
    {(menu.kind === "menu" || menu.kind === "list") && <><h3 className="cx-subhead">{menu.title || "Card"}</h3><div className="cx-stack">{menu.lines.map((line, i) => menu.kind === "menu" ? <button key={i} type="button" className="btn" onClick={() => void send({ action: "choose", choice: i + 1 })}>{line}</button> : <p key={i}>{line}</p>)}</div>
      <div className="cx-actions"><button type="button" className="btn" onClick={() => void send({ action: "choose", choice: 0 })}>Back</button></div></>}
    {menu.kind === "question" && <form onSubmit={(e) => { e.preventDefault(); void send({ action: "answer", text }); setText(""); }}><label className="field"><span>{menu.title}</span><input className="input" type={menu.hidden ? "password" : "text"} autoComplete="off" maxLength={40} value={text} onChange={(e) => setText(e.target.value)} /></label><div className="cx-actions"><span className="cx-grow" /><button className="btn btn-primary">Send</button></div></form>}
  </Drawer>;
}

/** TV and IPTV → Headend → Output. */
export function OutputPage() {
  const use = useHeadend();
  return <Ready use={use}>{(d) => <OutputForm key={d.version} use={use} d={d} />}</Ready>;
}
function OutputForm({ use, d }: { use: Use; d: Headend }) {
  const { token, can } = useCmsAuth(), { ports } = useNetworkPorts(can("network.manage") ? token : null);
  const [f, setF] = useState(d.output), [error, setError] = useState(""), [busy, setBusy] = useState(false), changed = JSON.stringify(f) !== JSON.stringify(d.output), set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const save = async () => { setBusy(true); setError(""); try { await use.save({ output: f }); } catch (e) { setError((e as Error).message); setBusy(false); } };
  return <Panel title="Sent to the TV network" note="How channels leave this server."><form className="cx-pad" onSubmit={(e) => { e.preventDefault(); if (!d.services.length || confirm("Channels go off for a few seconds while this changes. Continue?")) void save(); }}><fieldset className="cx-plain" disabled={!use.manage}><div className="form-grid">
    <Pick label="Port that leads to the TVs" value={f.interfaceName ?? ""} none="Choose a port" options={portOptions(ports, f.interfaceName).filter(([, l]) => !l.endsWith("Internet"))} onChange={(v) => set({ interfaceName: v || null })} wide hint={<>Ports and their uses are set under <Link href="/network/interfaces">Interfaces and IPs</Link>. The switches between here and the TVs need IGMP snooping, or every port carries every channel.</>} />
    <Text label="Network name" value={f.networkName ?? "Hotel TV"} onChange={(networkName) => set({ networkName })} hint="Shown by TVs that search for channels." />
    <Text label="Provider name" value={f.provider ?? "Hotel"} onChange={(provider) => set({ provider })} />
    <Num label="Network number" min={1} max={65535} value={f.networkId ?? 65281} onChange={(networkId) => set({ networkId })} hint="65281 to 65535 are kept for private networks." />
    <Num label="Routers a channel may cross" min={1} max={32} value={f.ttl ?? 4} onChange={(ttl) => set({ ttl })} />
    <Tick label="Send RTP" checked={f.rtp} onChange={(rtp) => set({ rtp })} hint="For TVs and set-top boxes that ask for it. The channel list changes with it." />
  </div></fieldset>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    {use.manage && <div className="cx-actions"><span className="cx-grow" /><button className="btn btn-primary" disabled={busy || !changed}>{busy ? "Saving…" : "Save"}</button></div>}</form></Panel>;
}
