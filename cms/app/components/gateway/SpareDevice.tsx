"use client";

import Link from "next/link";
import { useState } from "react";
import { portNumber } from "../../lib/gateway";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import { GATEWAY, useGateway } from "./GatewayProvider";
import { Panel, Table, Text, Tick, WithPlan } from "./kit";

type SessionCopy = {state:string; count?:number; age?:number; lines?:Record<string,number>};
type Status = {
  sessions?: SessionCopy; sessionProblem?: string | null;
  paired: boolean; role?: string; port?: string; problem?: string | null; note?: string; release: string | null;
  heard?: { cable: number | null; network: number | null };
  partner?: { sessions?: SessionCopy; role: string; ready: boolean; lan: boolean; note?: string; release: string | null } | null;
  history: { at: number; text: string }[];
};
const PATH = GATEWAY + "/pair";
const still = { cursor: "default" } as const;
const heard = (seconds?: number | null) => seconds != null && seconds < 4 ? ["status-online", "Heard now"] : ["status-offline", seconds == null ? "Never heard" : "Silent for " + (seconds < 90 ? Math.round(seconds) + " s" : Math.round(seconds / 60) + " min")];

/** Network → Spare device: a second device that follows this one and takes over when it stops. */
export default function SpareDevice() {
  return <WithPlan>{() => <Spare />}</WithPlan>;
}
function Spare() {
  const { token } = useCmsAuth(), { state, load } = useGateway();
  const [turn, again] = useState(0), [busy, setBusy] = useState(false), [bad, setBad] = useState(""), [said, setSaid] = useState("");
  const [made, setMade] = useState(""), [typed, setTyped] = useState(""), [wipe, setWipe] = useState(false), [off, setOff] = useState(false);
  const answer = usePoll<{ pair: Status | null }>(state!.simulation ? null : PATH + "?n=" + turn, 3000), pair = answer?.pair;
  const port = state!.config.ports.find((p) => p.role === "PAIR");
  const send = async (body: object, done: string) => {
    setBusy(true); setBad(""); setSaid("");
    try {
      const { key } = await api<{ key?: string }>(token!, PATH, { method: "POST", body });
      if (key) setMade(key);
      setSaid(done); again((n) => n + 1); if ("off" in body) load();
    } catch (e) { setBad((e as Error).message); }
    setBusy(false);
  };
  const messages = <>{bad && <p className="notice notice-error" role="alert">{bad}</p>}{said && <p className="notice" role="status">{said}</p>}</>;
  if (state!.simulation) return <Panel title="Spare device"><div className="empty"><p>The simulator has no second device to pair with.</p></div></Panel>;
  if (!pair) return <>{messages}<Panel title="Spare device"><div className="empty">{answer === undefined ? "Loading…" : <p role="alert">The spare device can’t be checked right now, so nothing here is confirmed.</p>}</div></Panel></>;

  const log = <Panel title="What happened"><Table head={["When", "What"]} empty="Nothing yet.">{pair.history.map((h, i) => <tr key={i} style={still}><td>{new Date(h.at).toLocaleString([], { dateStyle: "medium", timeStyle: "medium" })}</td><td>{h.text}</td></tr>)}</Table></Panel>;
  const key = made && <Panel title="Pairing key" note="Shown once. Whoever has it can join this pair, so don’t send it by email."><div className="cx-pad">
    <Text label="Key" wide mono value={made} onChange={() => {}} />
    <div className="cx-actions"><button type="button" className="btn" onClick={() => void navigator.clipboard?.writeText(made).then(() => setSaid("Copied."), () => setBad("Copy it by hand."))}>Copy</button><button type="button" className="btn" onClick={() => setMade("")}>Hide</button></div>
  </div></Panel>;

  if (!pair.paired) return <>{messages}{key}
    <Panel title="Protect this hotel with a second device" note="It follows this one and takes over in seconds if this one stops. Both need the same release and the same cables to the hotel’s switches and internet.">
      <ol className="cx-pad cx-steps">
        <li><strong>Choose the port between the two.</strong> {port ? <>Port {portNumber(port.portId)} is set.</> : <>Set an unused port to Spare device under <Link href="/network/interfaces">Interfaces and IPs</Link>, then apply the change.</>}</li>
        <li><strong>Connect them.</strong> One cable straight from that port to the same port on the second device, with no switch between.</li>
        <li><strong>Make a key here.</strong> <button type="button" className="btn btn-primary btn-sm" disabled={busy || !port} onClick={() => void send({ action: "create", port: port!.portId }, "Now enter the key on the second device.")}>Make pairing key</button></li>
        <li><strong>Enter it on the second device.</strong> Open this page in its own console.</li>
      </ol>
    </Panel>
    <Panel title="Make this device the spare" note="Only for the second device, with a key from the one that serves the hotel."><div className="cx-pad"><div className="form-grid">
      <Text label="Pairing key" wide mono value={typed} onChange={setTyped} />
      <Tick label="Replace everything on this device" checked={wipe} onChange={setWipe} hint="Its settings, guests, rooms and media are replaced by the other device’s. Its database is kept once, for support to restore." />
    </div><div className="cx-actions"><button type="button" className="btn btn-danger" disabled={busy || !wipe || !typed.trim()} onClick={() => void send({ action: "join", key: typed.trim() }, "Joined. This device goes silent in two seconds and this page stops answering. Follow it from the other device’s console.")}>Join as the spare</button></div></div></Panel>
    {log}</>;

  const { partner: other, problem } = pair, cable = heard(pair.heard?.cable), lan = heard(pair.heard?.network);
  const session = other?.sessions;
  const current = session?.state==="current" && cable[0]==="status-online" && other?.release===pair.release;
  const description = !session ? "No reading" : current ? "Current" : session.state==="current" ? "Unconfirmed" : session.state.replaceAll("-"," ");
  return <>{messages}{key}
    <Panel title={problem ? "The spare can’t take over" : "Protected by a spare device"} note={problem ?? "If this device stops, the spare serves the hotel within seconds."}
      action={<button type="button" className="btn btn-sm" disabled={busy || !!problem} onClick={() => confirm("Let the spare take over now? The hotel is offline for a few seconds and some sessions may need to reconnect. This device becomes the spare.") && void send({ action: "switch" }, "Switching. This page answers again from the other device in about ten seconds.")}>Switch now</button>}>
      <Table head={["Check", "State", "Now"]} empty="">{[
        ["Copy", other && cable[0] !== "status-online" ? ["status-degraded", "Getting old"] : other?.ready ? ["status-online", "Complete"] : ["status-degraded", other ? "Not ready" : "Unknown"], other && cable[0] !== "status-online" ? "Changes only cross the cable" : other ? other.note || (other.ready ? "Follows every change" : "It makes its copy first") : "The spare doesn’t answer"],
        ["Guest connections", [current ? "status-online" : "status-degraded", description],
          pair.sessionProblem || (current ? (session?.count ?? 0).toLocaleString()+" eligible sessions · "+session?.age+" s old at last check"+
            Object.entries(session?.lines ?? {}).map(([port,n])=>" · WAN "+portNumber(port)+"  "+n.toLocaleString()).join("") : "Clients may need to reconnect after takeover.")],
        ["Cable between the two", cable, "Port " + portNumber(pair.port ?? "")],
        ["Hotel network", lan, other?.lan === false ? "The spare has no hotel cable" : "The second way they hear each other"],
        ["Release", !other || !pair.release ? ["", "Not known"] : other.release === pair.release ? ["status-online", "Same"] : ["status-degraded", "Different"], [pair.release, other?.release].filter(Boolean).join(" and ") || "Not reported"],
      ].map(([name, [tone, text], detail]) => <tr key={name as string} style={still}><td>{name}</td><td><span className={"status " + tone}>{text}</span></td><td>{detail}</td></tr>)}</Table>
    </Panel>
    {log}
    <Panel title="Remove the spare" note="This device goes on alone. The other one stays silent until it is reset, so the two never serve at once."><div className="cx-pad"><div className="form-grid">
      <Tick label="The spare is switched off or gone" checked={off} onChange={setOff} hint="Tick this only if it can’t answer. If it is started again while still cabled in, it could take over." />
    </div><div className="cx-actions"><button type="button" className="btn btn-danger" disabled={busy} onClick={() => confirm("Remove the spare? Nothing takes over after that if this device stops.") && void send({ action: "remove", off }, "Removed. This device goes on alone.")}>Remove spare</button></div></div></Panel>
  </>;
}
