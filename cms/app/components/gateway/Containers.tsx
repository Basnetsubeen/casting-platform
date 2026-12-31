"use client";

import Link from "next/link";
import { useState } from "react";
import { address, isSocket, networksOf, type Net } from "../../lib/gateway";
import { chosenHere, isOn, statusOf, steps, type Workload } from "../../lib/containers";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { useGateway } from "./GatewayProvider";
import { ImageReview, NetworkProposal } from "../ImageReview";
import { ServiceNetwork } from "../ServiceNetwork";
import NewContainer, { type Template } from "./NewContainer";
import s from "../serviceCatalog.module.css";
import { Open, Panel, Pick, Table, Text, Tick, WithPlan } from "./kit";

const PATH = "/api/ops/workloads";

/** Network → Containers: which gateway network each approved container is on, and whether it runs. */
export default function Containers() {
  return <WithPlan>{() => <Page />}</WithPlan>;
}
function Page() {
  // What the gateway runs now, not the draft: a container can only join a network that is there.
  const { state } = useGateway(), nets = networksOf(state!.config).filter((n) => !isSocket(n));
  const { token, user } = useCmsAuth(), admin = user?.role === "ADMINISTRATOR";
  const [turn, setTurn] = useState(0), [key, setKey] = useState<string>(), [saved, setSaved] = useState("");
  const rows = usePoll<Workload[]>(PATH + "?" + turn, 15_000), row = rows?.find((w) => w.name === key);
  const templates = usePoll<Template[]>(admin ? PATH + "/templates?" + turn : null, 60_000), [adding, setAdding] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const create = async (spec: object) => {
    if (!token || busy) return;
    setBusy(true); setError("");
    try { await api(token, PATH, { method: "POST", body: spec }); setAdding(false); setSaved("The container was created. Open it to switch it on."); setTurn((v) => v + 1); }
    catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  const where = (w: Workload) => !chosenHere(w) ? (w.network === "none" ? "No network" : w.network.replace("hotel-net-", "")) : nets.find((n) => n.vlan === w.vlan)?.name ?? "—";
  return <>
    {saved && <p role="status" className="notice">{saved}</p>}
    <Panel title="Containers" note="Software of your own that runs on this device, each on a network the gateway protects." action={<div className="cx-buttons"><Link className="btn btn-sm" href="/network/networks">Container networks</Link>{admin && <button type="button" className="btn btn-primary btn-sm" disabled={!rows || !templates?.length} onClick={() => { setSaved(""); setError(""); setAdding(true); }}>New container</button>}</div>}>
      {rows === null ? <div className="empty"><p role="alert">The container manager doesn’t answer. It only runs on the hotel device itself.</p></div>
        : <Table head={["Name", "Status", "Network", "Address", "Limits", "Storage"]} empty={rows ? "No containers are approved on this device yet." : "Reading the containers…"}>
          {(rows ?? []).map((w) => { const [tone, text] = statusOf(w); return <tr key={w.name} onClick={() => { setSaved(""); setKey(w.name); }}>
            <td><Open onClick={() => { setSaved(""); setKey(w.name); }}>{w.name}</Open></td><td><span className={"status " + tone}>{text}</span></td><td>{where(w)}</td>
            <td className="mono">{w.address || w.ip || "—"}</td><td>{w.cpu} CPU, {w.memory} MB</td><td>{w.persistent ? "Kept" : "Temporary"}</td></tr>; })}
        </Table>}
    </Panel>
    {admin && rows && <Panel title="Images" note={templates === null ? "The list of approved images can’t be read. Check the version of the container manager." : "Upload an image to have it scanned. A second administrator approves it, and then it can be used for new containers."}>
      <div className={s.root}><ImageReview version={turn} refresh={() => setTurn((v) => v + 1)} /></div>
    </Panel>}
    <Panel title="Add one by hand" note="For an image that can’t be uploaded here. An engineer approves it on the device itself.">
      <ol className="cx-pad cx-steps"><li>Load the image on the device: <code>docker load -i image.tar</code></li>
        <li>Write its profile. <code>&quot;network&quot;: &quot;console&quot;</code> lets staff choose the network on this page: <pre className="cx-code">{`{ "name": "till-link", "image": "sha256:…",\n  "uid": 1000, "memory": 256, "cpu": 0.5,\n  "network": "console", "data": "/data" }`}</pre></li>
        <li>Approve it as root: <code>casting-workloads approve profile.json</code></li></ol>
    </Panel>
    {adding && !!templates?.length && <NewContainer templates={templates} busy={busy} error={error} cancel={() => setAdding(false)} create={(spec) => void create(spec)} />}
    {row && <Edit key={row.name} w={row} nets={nets} onClose={() => setKey(undefined)} onSaved={(text) => { setKey(undefined); setSaved(text); setTurn((v) => v + 1); }} />}
  </>;
}

function Edit({ w, nets, onClose, onSaved }: { w: Workload; nets: Net[]; onClose: () => void; onSaved: (text: string) => void }) {
  const { token, user } = useCmsAuth(), admin = user?.role === "ADMINISTRATOR";
  const [vlan, setVlan] = useState(nets.some((n) => n.vlan === w.vlan) ? String(w.vlan) : ""), [ip, setIp] = useState(w.address ?? ""), [on, setOn] = useState(isOn(w));
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const net = nets.find((n) => String(n.vlan) === vlan), blocked = w.state === "blocked";
  const todo = steps(w, { on, vlan: vlan ? Number(vlan) : undefined, address: ip });
  const run = async (list: { method: string; path: string; body?: unknown }[], text: string) => {
    if (!token || busy) return;
    setBusy(true); setError("");
    try { for (const s of list) await api(token, PATH + s.path, { method: s.method, body: s.body }); onSaved(text); }
    catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return <Drawer title={w.name} onClose={onClose}>
    <form onSubmit={(e) => { e.preventDefault(); void run(todo, w.name + (on ? " is on." : " is off.")); }}>
      {blocked && <p className="notice notice-error" role="alert">The container on this device is not the one that was approved. An engineer has to look at it there.</p>}
      <fieldset className="cx-plain" disabled={!admin || busy || blocked}><div className="form-grid">
        {chosenHere(w) ? <>
          <Pick label="Network" wide value={vlan} none={nets.length ? "Choose a network" : "No container network yet"} options={nets.map((n) => [String(n.vlan), n.name + ", " + n.subnet])} onChange={(v) => { setVlan(v); setIp(v === String(w.vlan) ? w.address ?? "" : ""); }}
            hint={nets.length ? undefined : <>Add one under <Link href="/network/networks">Networks</Link> and apply it. Then come back here.</>} />
          {net && <Text label="Address" wide mono value={ip} placeholder="Chosen for you" onChange={setIp} hint={"Leave it empty for the next free one, from " + address(net.subnet, 2) + ". Policies can name it, because it stays the same."} />}
        </> : <p className="cx-hint span-2">Its network is written in its profile on the device. To choose it here, an engineer approves the profile again with the network “console”.</p>}
        {!!w.forwards?.length && <p className="cx-hint span-2 mono">{w.forwards.map((f) => `${f.bind}:${f.host} → ${f.target}/${f.protocol}`).join(", ")}</p>}
        <Tick label="Container is on" checked={on} onChange={setOn} hint={on ? "It starts again by itself after a power cut." : "It stays off, also after a restart." + (w.persistent ? " Its data is kept." : "")} />
      </div></fieldset>
      {isOn(w) && on && todo.length > 0 && <p className="cx-hint">It stops for a few seconds while it moves.{w.persistent && " Its data goes with it."}</p>}
      {on && chosenHere(w) && !vlan && <p className="cx-hint" role="status">Choose a network first.</p>}
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {admin ? <div className="cx-actions">
        {isOn(w) && !w.problem && <button type="button" className="btn" disabled={busy} onClick={() => void run([{ method: "POST", path: "/" + w.name + "/restart" }], w.name + " was restarted.")}>Restart</button>}
        {(["created", "exited"].includes(w.state) || (w.managed && w.state === "approved")) && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => { if (confirm(w.managed ? "Remove this container and its settings?" + (w.persistent ? " Its data is kept." : "") : "Remove this container? Its approval" + (w.persistent ? " and data are kept." : " is kept."))) void run([{ method: "POST", path: "/" + w.name + "/remove" }], w.name + " was removed."); }}>Remove</button>}
        <span className="cx-grow" /><button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || blocked || !todo.length || (on && chosenHere(w) && !vlan)}>{busy ? "Saving…" : "Save"}</button>
      </div> : <p className="cx-hint">Only administrators can change containers.</p>}
    </form>
    {admin && w.serviceZone && <div className={s.root}><ServiceNetwork name={w.name} fixed={w.serviceZone.zone} network={w.network} /><NetworkProposal name={w.name} spec={w.serviceZone} /></div>}
  </Drawer>;
}
