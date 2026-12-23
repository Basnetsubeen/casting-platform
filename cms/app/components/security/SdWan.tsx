"use client";

import Link from "next/link";
import { Plus } from "lucide-react";
import { lineName, lines, nameOf, networksOf, portNumber, serviceText, type LineRule, type State } from "../../lib/gateway";
import { LineHealth } from "../gateway/Interfaces";
import { useGateway, useLive } from "../gateway/GatewayProvider";
import { Editor, lineOptions, listOptions, netOptions, Open, Panel, Pick, ServicePick, Table, Text, Tick, useEditing, WithPlan } from "../gateway/kit";

/** What one internet line is doing now, in words. Unknown is never shown as healthy. */
export function lineState(state: State | undefined, stale: boolean, id: string): [string, string] {
  if (!state || stale) return ["", "Not known"];
  if (state.simulation) return ["", "Simulated"];
  const port = state.ports.find((p) => p.portId === id), link = state.uplinks?.links.find((l) => l.id === id);
  if (!port?.present || port.state !== "up") return ["status-offline", "No link"];
  if (!state.config.ports.find((p) => p.portId === id)?.uplink) return ["", "Connected, not checked"];
  if (state.uplinks?.error) return ["status-offline", "Routing problem"];
  if (!link || state.sampledAt - link.checked > 10_000) return ["", "Waiting for a check"];
  if (link.active) return link.failures ? ["status-degraded", "In use, unstable"] : ["status-online", "In use"];
  if (link.healthy) return ["status-online", "Ready"];
  return link.successes ? ["status-degraded", "Recovering"] : ["status-offline", "Down"];
}

export default function SdWan() {
  return <WithPlan>{() => <><InternetLines /><LineRules /></>}</WithPlan>;
}
export function InternetLines() {
  const { plan } = useGateway();
  const live = useLive();
  const edit = useEditing<string>();
  const { update } = useGateway();
  const wans = lines(plan!), p = wans.find((v) => v.portId === edit.key && v.uplink);
  return <>
    <Panel title="Internet lines" note={wans.length > 1 ? "Two failed checks take a line out of use. Three good ones bring it back." : "Add a second internet port to get failover and line rules."}
      action={<Link className="btn btn-sm" href="/management/interfaces">Edit ports</Link>}>
      <Table head={["Line", "Port", "State", "Delay", "Priority", "Share", "Limit"]} empty="No internet port yet. Set one under Interfaces and IPs.">
        {wans.map((v) => { const [tone, text] = lineState(live.current, live.stale, v.portId), link = live.current?.uplinks?.links.find((l) => l.id === v.portId); return <tr key={v.portId} onClick={v.uplink ? () => edit.open(v.portId) : undefined} style={v.uplink ? undefined : { cursor: "default" }}>
          <td>{v.uplink ? <Open onClick={() => edit.open(v.portId)}>{lineName(v)}</Open> : lineName(v)}</td><td>{portNumber(v.portId)}</td><td><span className={"status " + tone}>{text}</span></td>
          <td>{link?.latency != null && !live.stale ? Math.round(link.latency) + " ms" : "—"}</td><td>{v.uplink?.tier ?? "—"}</td><td>{v.uplink?.weight ?? "—"}</td><td>{v.uplink?.maxMs ? v.uplink.maxMs + " ms" : "—"}</td></tr>; })}
      </Table>
    </Panel>
    {p && <Editor title={lineName(p)} edit={edit}><LineHealth p={p} set={(change) => update((d) => change(d.ports.find((v) => v.portId === p.portId)!))} /></Editor>}
  </>;
}
function LineRules() {
  const { plan, update, locked } = useGateway();
  const edit = useEditing<number>();
  const d = plan!, list = d.steering ?? [], i = edit.key ?? -1, r = list[i], many = lines(d).length > 1;
  const set = (change: (v: LineRule) => void) => update((x) => change(x.steering![i]));
  return <>
    <Panel title="Line rules" note="Send a network or a service through the line you choose. The first match decides."
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked || !many} onClick={() => edit.add((x) => { (x.steering ??= []).push({ name: "", from: networksOf(x)[0]?.id ?? "", wan: lines(x)[0].portId }); }, list.length)}><Plus size={15} /> Add line rule</button>}>
      <Table head={["Name", "From", "Traffic", "Uses", "If that line fails"]} empty={many ? "No line rules. Traffic is shared by priority and share." : "Line rules need two internet lines."}>
        {list.map((v, k) => <tr key={k} onClick={() => edit.open(k)}><td><Open onClick={() => edit.open(k)}>{v.name || "New line rule"}</Open></td><td>{nameOf(d, v.from)}</td><td>{serviceText(v)}{v.destinationList && <small className="cx-hint">to {v.destinationList}</small>}</td><td>{nameOf(d, v.wan)}</td><td>{v.only ? "Stops" : "Uses another line"}</td></tr>)}
      </Table>
    </Panel>
    {r && <Editor title={r.name || "New line rule"} edit={edit} onRemove={() => update((x) => { x.steering!.splice(i, 1); if (!x.steering!.length) delete x.steering; })}>
      <Text label="Name" wide value={r.name} placeholder="Payments on fibre" onChange={(v) => set((x) => { x.name = v; })} />
      <Pick label="From" wide value={r.from} options={netOptions(d)} onChange={(v) => set((x) => { x.from = v; })} />
      <Pick label="Only to these addresses" wide none="Anywhere" value={r.destinationList ?? ""} options={listOptions(d)} onChange={(v) => set((x) => { if (v) x.destinationList = v; else delete x.destinationList; })} />
      <ServicePick key={i} value={r} onChange={(v) => set((x) => { delete x.protocol; delete x.port; delete x.portEnd; if (v.protocol !== "any") Object.assign(x, v); })} />
      <Pick label="Use this line" wide value={r.wan} options={lineOptions(d)} onChange={(v) => set((x) => { x.wan = v; })} />
      <Tick label="Never use another line" checked={!!r.only} hint="This traffic stops when the line is down." onChange={(on) => set((x) => { if (on) x.only = true; else delete x.only; })} />
    </Editor>}
  </>;
}
