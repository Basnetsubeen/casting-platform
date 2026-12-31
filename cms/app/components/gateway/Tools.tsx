"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Download, Network, RefreshCw, Upload } from "lucide-react";
import { api } from "../../lib/api";
import { address, APPS_PORT, lineName, portNumber, ROLES, site, USB_PORT, type Port, type State } from "../../lib/gateway";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import GatewayTools from "../GatewayTools";
import s from "../gateway.module.css";
import { GATEWAY, useGateway, useLive } from "./GatewayProvider";
import { usePoll } from "../console/bits";
import CableHealth from "./CableHealth";
import LiveMap from "./LiveMap";
import { Panel, Table, WithPlan } from "./kit";

const label = (p: Port) => p.portId === APPS_PORT ? "Containers on this device" : (p.portId === USB_PORT ? "" : "Port ") + portNumber(p.portId) + ", " + (p.role === "WAN" ? lineName(p) : p.name || ROLES[p.role]);
const describe = (p: Port) =>
  p.subnet || p.staticWan?.address || (p.role === "WAN" ? (p.pppoe ? "PPPoE" : "Automatic (DHCP)") : p.role === "MGMT" ? "10.254.254.0/24" : p.role === "PAIR" ? "Encrypted link" : p.tags ? "VLAN " + p.vlanIds.join(", ") : "Unassigned");

/** Management → Network map. */
export function NetworkMap() {
  const router = useRouter();
  const { state } = useGateway();
  const live = useLive(4000);
  return <WithPlan>{() => <><CableHealth current={live.current ?? state!} stale={live.stale} /><LiveMap plan={(live.current ?? state!).config} live={live.current ?? state!} stale={live.stale} /><div className={s.root}><Topology current={live.current ?? state!} previous={live.previous} stale={live.stale} open={() => router.push("/network/interfaces")} /></div></>}</WithPlan>;
}
/** Management → Test and capture. Nothing here changes the network. */
export function Tools() {
  const { token } = useCmsAuth();
  const { state } = useGateway();
  return <WithPlan>{() => <div className={s.root}><ConnectionTest token={token!} />
    <GatewayTools token={token!} ports={state!.config.ports.filter((p) => p.role !== "SPARE").map((p) => ({ id: p.portId, label: label(p) }))} /></div>}</WithPlan>;
}
/** Management → Change history, with the settings file staff keep before a big change. */
export function History() {
  const { state, locked, importFile, load, dirty } = useGateway();
  const exportFile = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(state!.config, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "gateway-settings-" + new Date().toLocaleDateString("en-CA") + ".json";
    a.click();
    URL.revokeObjectURL(url);
  };
  return <WithPlan>{() => <>
    <Panel title="Settings file" note="Keep a copy before a big change, or move settings to another device." action={<div className="cx-buttons">
      <button type="button" className="btn btn-sm" onClick={exportFile}><Download size={15} /> Export</button>
      <label className="btn btn-sm" aria-disabled={locked}><Upload size={15} /> Import<input type="file" accept=".json,application/json" className="visually-hidden" disabled={locked} onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file) void importFile(file);
      }} /></label>
      <button type="button" className="btn btn-sm" disabled={locked} onClick={() => { if (!dirty || confirm("Discard your changes and read the gateway again?")) void load(); }}><RefreshCw size={15} /> Reload</button></div>}>
      <span /></Panel>
    <Versions />
    <Panel title="Changes"><Table head={["When", "Who", "Result", "What changed"]} empty="No changes recorded yet.">
      {state!.history.map((h, i) => <tr key={i} style={{ cursor: "default" }}><td>{new Date(h.time).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</td><td>{h.actor}</td><td>{h.event}</td>
        <td style={{ whiteSpace: "normal" }}>{words(h.changes).length > 1 ? <details><summary>{words(h.changes)[0]} and {words(h.changes).length - 1} more</summary>{words(h.changes).slice(1).map((c, j) => <div key={j}>{c}</div>)}</details> : words(h.changes)[0] ?? "—"}</td></tr>)}
    </Table></Panel>
  </>}</WithPlan>;
}

/** The gateway also writes down the number of each change, which means nothing to staff. */
const words = (changes: string[]) => changes.filter((c) => !/^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(c));

type Watched = { state: "fine" | "unknown" | "kept" | "undone" | "no-help" | "replaced"; worse?: string[]; saw?: { guests: number; casts: number | null; internet: boolean | null } };
type Watching = { on: boolean; watch: { id: string; until: number; state: string; worse: string[]; compared: boolean } | null; results: Record<string, Watched> };
const AFTER: Record<Watched["state"], [string, string]> = { fine: ["online", "Nothing got worse"], unknown: ["unknown", "Not compared"], kept: ["degraded", "Got worse, kept"], undone: ["degraded", "Got worse, put back"], "no-help": ["degraded", "Got worse, another cause"], replaced: ["unknown", "Changed again"] };
/** What the half hour after a change showed. */
function After({ id, data }: { id: string; data?: Watching | null }) {
  const w = data?.watch?.id === id ? data.watch : null, r = data?.results[id];
  const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (w && ["undo", "going", "after", "again"].includes(w.state)) return <><span className="status status-degraded">Going back</span><small>{w.worse.join(" ")}</small></>;
  if (w) return w.worse.length ? <><span className="status status-offline">Got worse</span><small>{w.worse.join(" ")}</small></> : <><span className="status status-unknown">Watched until {clock(w.until)}</span>{!w.compared && <small>Nothing is known from before it.</small>}</>;
  if (!r) return <>—</>;
  const [look, words] = AFTER[r.state], saw = r.saw && [r.saw.guests && `${r.saw.guests} guest ${r.saw.guests === 1 ? "network" : "networks"}`, r.saw.casts && `${r.saw.casts} Chromecasts`, r.saw.internet && "the internet"].filter(Boolean).join(", ");
  return <><span className={"status status-" + look}>{words}</span><small>{r.worse?.join(" ") ?? (r.state === "fine" && saw ? `Compared: ${saw}.` : "")}</small></>;
}

type Version = { id: string; time: number; actor: string | null; changes: string[]; current: boolean };
/** Going back is an ordinary change: it opens for review, and undoes itself unless someone keeps it. */
function Versions() {
  const { token } = useCmsAuth();
  const { state, locked, openVersion } = useGateway();
  const [list, setList] = useState<Version[]>(), [error, setError] = useState(""), watched = usePoll<Watching>("/api/ops/change-watch", 30_000);
  useEffect(() => { api<Version[]>(token!, GATEWAY + "/versions").then((v) => { setList(v); setError(""); }, (e: Error) => setError(e.message)); }, [token, state?.base, state?.pending]);
  const when = (t: number) => new Date(t).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  return <Panel title="Saved versions" note="The last 40 changes that were kept. Guests, Chromecasts and the internet are watched for half an hour after each one.">
    {error ? <p className="notice notice-error" role="alert">{error}</p> : <Table head={["Kept", "Who", "What changed", "After it", ""]} empty={list ? "The first version is saved when a network change is kept." : "Loading…"}>
      {(list ?? []).map((v) => <tr key={v.id} style={{ cursor: "default" }}><td>{when(v.time)}</td><td>{v.actor ?? "—"}</td><td style={{ whiteSpace: "normal" }}>{v.changes[0]}{v.changes.length > 1 && ` and ${v.changes.length - 1} more`}</td>
        <td className="gw-after" style={{ whiteSpace: "normal" }}><After id={v.id} data={watched} /></td><td>{v.current ? <span className="status status-online">In use</span> : <button type="button" className="btn btn-sm" disabled={locked} onClick={() => void openVersion(v.id, "the version from " + when(v.time))}>Go back to this</button>}</td></tr>)}
    </Table>}
  </Panel>;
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
      show(await api<Reach>(token, GATEWAY + "/reach", { method: "POST", body: { target: site(target).split("/")[0] } }));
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
        <label>Address or website<input value={target} spellCheck={false} placeholder="example.com" onChange={(e) => setTarget(e.target.value)} /></label>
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
                    (result.averageMs ? ", " + Math.round(result.averageMs * 10) / 10 + " ms average" : "")
                  : "No reply"}
              </strong>{" "}
             , {result.address}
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
function RelayPaths({current, stale}: { current: State; stale: boolean }) {
  const pair = current.relay;
  if (!pair && !current.relayExpected) return null;
  if (!pair || stale || pair.stale) return <p className={s.warn} role="alert">
    Encrypted relay status unavailable. Check the continuity service before relying on failover.
  </p>;
  const describePath = (i: number | null) => {
    if (i === null) return "No path";
    const p = pair.paths[i];
    return "Relay " + p.relay + " · Port " + p.line.slice(-1) + (p.line.startsWith("pppoe") ? " · PPPoE" : "");
  };
  const count = pair.paths.filter(p => p.healthy).length;
  return <Panel title="Encrypted relays" note="One path carries traffic. Standby paths exchange health checks.">
    <div className={s.relay}>
      <strong role="status">{pair.ready ? describePath(pair.active) + " in use" : "Waiting for a confirmed return path"}</strong>
      <span> · {count} of {pair.paths.length} paths responding</span>
      <div className={s.grid}>
        {pair.paths.map((p,i) => {
          const selected = pair.ready && pair.active === i;
          return <div key={i} data-state={selected ? "active" : p.healthy ? "standby" : "lost"}>
            <strong>{describePath(i)}</strong>
            <div>{selected ? "Active" : p.healthy ? "Standby" : p.upstreamDown ? "Upstream down" : "No reply"}{p.healthy && p.latencyMs !== null && " · " + p.latencyMs + " ms"}</div>
          </div>;
        })}
      </div>
      {pair.events.length > 0 && <details className="cx-details"><summary>Recent path changes</summary>
        {pair.events.slice().reverse().map((event,i) => <p key={i}>
          {new Date(event.at).toLocaleString()} · {describePath(event.previous)} → {describePath(event.current)}
        </p>)}
      </details>}
    </div>
  </Panel>;
}

function Topology({ current, previous, stale, open }: { current: State; previous?: State; stale: boolean; open: () => void }) {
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
      const issue = current.loopGuard?.rows.find(r => r.port === p.portId || r.peer === p.portId);
      if (issue) {
        if (current.loopGuard?.phase !== "live" || issue.status === "failed") return "Check cable";
        if (issue.status === "protected" || issue.peer === p.portId) return "Loop detected";
        return issue.status === "checking" ? "Verifying" : "Isolated";
      }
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
      <button key={p.portId} className={s.branch} onClick={open}>
        <span className={s.bar}>
          <strong>{label(p)}</strong>
          <b data-good={!stale && ["Routing", "Up", "Standby"].includes(status)}>{status}</b>
        </span>
        <span>
          {describe(p)} {port?.speed && ", " + port.speed + " Mbps"}
        </span>
        {p.uplink && (
          <span>
            Tier {p.uplink.tier}, Weight {p.uplink.weight}, {p.uplink.target}:{p.uplink.port}
            {!stale && link?.latency != null && age <= 10000 ? ", " + link.latency + " ms" : ""}
          </span>
        )}
        {p.role === "HOTSPOT" && p.subnet && (
          <span>
            Portal, {p.gateway ?? address(p.subnet, 1)}
            <br />
            DHCP, {p.pool?.start ?? address(p.subnet, 10)} – {p.pool?.end ?? address(p.subnet, -6)}
          </span>
        )}
        {p.qos && (
          <span>
            Budget ↓ {p.qos.downKbps / 1000} ↑ {p.qos.upKbps / 1000} Mbps
          </span>
        )}
        {p.tags?.map((t) => (
          <span key={t.id}>
            ↳ {t.name || "VLAN " + t.id}, {t.subnet}
          </span>
        ))}
        {port?.mac && <span>{port.mac}</span>}
        {port?.counters && !current.simulation && (
          <span>
            RX {rate("rx")}, TX {rate("tx")} Mbps, {port.counters.drops} drops
          </span>
        )}
      </button>
    );
  };
  return (
    <section className={s.map}>
      <div className={s.bar}>
        <h2>Every port</h2>
        <span>
          {current.sampledAt && new Date(current.sampledAt).toLocaleTimeString()},{" "}
          {stale ? "Updates paused, retrying" : "Refreshes every 4 s"}
        </span>
      </div>
      <p>
        {current.simulation ? "Simulator, Physical traffic and health probes are unavailable. " : ""}Select a port to edit it.
      </p>
      {!current.simulation && (
        <p role={!stale && current.timeSynchronized === "no" ? "alert" : "status"}>
          {stale || !current.timeSynchronized || current.timeSynchronized === "unknown"
            ? "Clock synchronization status unavailable"
            : current.timeSynchronized === "yes" ? "System clock synchronized" : "System clock unsynchronized. Check the NTP service and upstream access."}
        </p>
      )}
      <RelayPaths current={current} stale={stale} />
      {current.uplinks?.error && <p role="alert">{current.uplinks.error}</p>}
      {current.uplinks &&
        current.uplinks.links.length > 0 &&
        !current.simulation &&
        !stale &&
        !current.uplinks.error && (
          <div className={s.paths} role="status">
            {current.uplinks.links.some((l) => l.active) ? (
              <strong>
                {current.uplinks.links.filter((l) => l.active).length} routing,{" "}
                {current.uplinks.links.filter((l) => !l.active && l.healthy).length} standby
              </strong>
            ) : (
              <strong role="alert">No healthy WAN path</strong>
            )}
            {!!current.uplinks.lastChange && (
              <span>Last route change, {new Date(current.uplinks.lastChange).toLocaleString()}</span>
            )}
          </div>
        )}
      <div className={s.links}>{current.config.ports.filter((p) => p.role === "WAN").map(branch)}</div>
      <div className={s.hub}>
        <Network size={19} /> This gateway, {current.config.routes?.length ?? 0} static routes,{" "}
        {current.config.rules?.length ?? 0} policies
      </div>
      <div className={s.links}>
        {current.config.ports.filter((p) => p.role !== "WAN" && p.role !== "SPARE" && p.role !== "PAIR").map(branch)}
      </div>
    </section>
  );
}
