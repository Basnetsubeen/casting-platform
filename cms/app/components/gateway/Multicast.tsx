"use client";

import { lineOptions, List, netOptions, Panel, Pick, Table, Tick, WithPlan } from "./kit";
import { nameOf, networksOf, type Plan } from "../../lib/gateway";
import { usePoll } from "../console/bits";
import { GATEWAY, useGateway } from "./GatewayProvider";

type Channel = { group: string; networks: string[]; listed: boolean; passing: boolean; mbps: number | null };
type Report = { networks: { id: string; up: boolean; querier: string | null }[]; channels: Channel[]; refused: string[] };
const usable = (role: string) => role === "IPTV" || role === "LAN";

/** Network → TV multicast: who asks the TVs, and which channels may cross from one network to another. */
export default function Multicast() {
  return <WithPlan>{(plan) => <Form plan={plan} />}</WithPlan>;
}
function Form({ plan }: { plan: Plan }) {
  const { state, update, locked } = useGateway();
  const live = state!.config.multicast, simulation = state!.simulation;
  const answer = usePoll<{ report: Report | null }>(live && !simulation ? GATEWAY + "/multicast" : null, 5000);
  const report = answer?.report, m = plan.multicast;
  const nets = networksOf(plan).filter((n) => usable(n.role));
  const set = (change: (x: NonNullable<Plan["multicast"]>) => void) => update((d) => {
    const x = d.multicast ?? { networks: [] };
    change(x);
    if (!x.from) { delete x.from; delete x.channels; delete x.sources; }
    if (x.networks.length || x.from) d.multicast = x; else delete d.multicast;
  });
  const asked = (id: string) => {
    if (!live?.networks.includes(id)) return undefined;
    if (simulation) return "Simulated";
    const n = report?.networks.find((v) => v.id === id);
    if (!n) return answer === undefined ? "Checking…" : "Not known";
    return !n.up ? "No link" : n.querier ? "Another device asks: " + n.querier : "This device asks";
  };
  const text = (c: Channel) => !live?.from || c.networks.every((n) => n === live.from) ? ["", "Direct on its own network"]
    : !c.listed ? ["status-degraded", "Not on the list"] : c.passing ? ["status-online", "Passing"] : ["status-offline", "Not arriving"];

  return <>
    {!!live && answer !== undefined && !report && !simulation && <p className="notice notice-error" role="alert">TV multicast isn’t answering, so nothing here is confirmed. TVs may lose channels after a few minutes.</p>}
    <Panel title="Keep channels running" note="Every minute, ask the TVs which channels they still want (IGMP querier). Switches with IGMP snooping need one device on each network to do this.">
      <fieldset className="cx-plain cx-pad" disabled={locked}><div className="form-grid">
        {nets.map((n) => <Tick key={n.id} label={n.name} hint={<><span className="mono">{n.subnet}</span>{asked(n.id) && <>. {asked(n.id)}</>}</>} checked={!!m?.networks.includes(n.id)}
          onChange={(on) => set((x) => { x.networks = on ? nets.map((v) => v.id).filter((id) => id === n.id || x.networks.includes(id)) : x.networks.filter((id) => id !== n.id); })} />)}
      </div>
        {!nets.length && <p className="cx-hint">Add a TV or private network first, under Networks and VLANs.</p>}</fieldset>
    </Panel>
    <Panel title="Pass channels to other networks" note="For TVs that aren’t on the network the channels arrive on (IGMP proxy). A channel crosses only while a TV asks for it. Guest Wi-Fi never gets them.">
      <fieldset className="cx-plain cx-pad" disabled={locked}><div className="form-grid">
        <Pick label="Channels come from" wide value={m?.from ?? ""} none="Don’t pass channels" options={[...netOptions(plan, (n) => usable(n.role)), ...lineOptions(plan)]} onChange={(v) => set((x) => { if (v) x.from = v; else delete x.from; })}
          hint="For the TV headend on this device, choose the TV network it sends to." />
        {m?.from && <>
          <List label="Channels" wide mono value={m.channels} placeholder="239.1.1.0/24, 239.2.0.7" hint="Multicast addresses or ranges. Anything else is blocked." onChange={(v) => set((x) => { if (v.length) x.channels = v; else delete x.channels; })} />
          <List label="Only from these senders (optional)" wide mono value={m.sources} placeholder="10.10.60.9" hint="The headend’s address. Stops another device from sending its own picture." onChange={(v) => set((x) => { if (v.length) x.sources = v; else delete x.sources; })} />
          <p className="cx-hint span-2">They go to the networks ticked above.</p>
        </>}
      </div></fieldset>
    </Panel>
    <Panel title="Channels being asked for" note="By network, never by TV. Updates every five seconds.">
      <Table head={["Channel", "Networks", "State", "Speed"]} empty={!live ? "Tick a network above and apply the change to see its channels." : simulation ? "The simulator has no TVs." : report ? "No TV is asking for a channel." : "Waiting for the first report."}>
        {(report?.channels ?? []).map((c) => { const [tone, label] = text(c); return <tr key={c.group}><td className="mono">{c.group}</td><td>{c.networks.map((n) => nameOf(plan, n)).join(", ")}</td>
          <td><span className={"status " + tone}>{label}</span></td><td>{c.mbps !== null ? c.mbps.toFixed(1) + " Mbps" : c.passing ? "Measuring" : "—"}</td></tr>; })}
      </Table>
      {!!report?.refused.length && <p className="cx-hint cx-pad">Also arriving, but not on the list: <span className="mono">{report.refused.join(", ")}</span></p>}
    </Panel>
  </>;
}
