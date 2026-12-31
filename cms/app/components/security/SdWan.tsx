"use client";

import Link from "next/link";
import { Plus } from "lucide-react";
import { addUsb, lineName, lines, nameOf, networksOf, portNumber, serviceText, USB_PORT, type LineRule, type State } from "../../lib/gateway";
import { appsIn, LINE_APPS, namesText, withApp } from "../../lib/line-apps";
import { LineHealth } from "../gateway/Interfaces";
import { useGateway, useLive } from "../gateway/GatewayProvider";
import { Editor, lineOptions, List, listOptions, netOptions, Open, Panel, Pick, ServicePick, Table, Text, Tick, useEditing, WithPlan } from "../gateway/kit";

/** What one internet line is doing now, in words. Unknown is never shown as healthy. */
export function lineState(state: State | undefined, stale: boolean, id: string): [string, string] {
  if (!state || stale) return ["", "Not known"];
  if (state.simulation) return ["", "Simulated"];
  const port = state.ports.find((p) => p.portId === id), link = state.uplinks?.links.find((l) => l.id === id);
  if (!port?.present || port.state !== "up") return ["status-offline", "No link"];
  if (!state.config.ports.find((p) => p.portId === id)?.uplink) return ["", "Connected, not checked"];
  if (state.uplinks?.error) return ["status-offline", "Routing problem"];
  if (!link || state.sampledAt - link.checked > 15_000) return ["", "Waiting for a check"];
  if (link.active && !link.healthy) return ["status-degraded", "In use, over its limits"];
  if (link.active) return link.failures ? ["status-degraded", "In use, unstable"] : ["status-online", "In use"];
  if (link.healthy) return ["status-online", "Ready"];
  if (link.latency !== null) return ["status-degraded", link.successes ? "Recovering" : "Over its limits"];
  return ["status-offline", "Down"];
}

/** A call score from 1 to 4.4 in words. */
const callWord = (score: number) => (score >= 4.2 ? "Clear" : score >= 3.8 ? "Good" : score >= 3.2 ? "Fair" : "Poor") + " (" + score.toFixed(1) + ")";
export default function SdWan() {
  return <WithPlan>{() => <><InternetLines /><LineRules /></>}</WithPlan>;
}
export function InternetLines() {
  const { plan } = useGateway();
  const live = useLive();
  const edit = useEditing<string>();
  const { update, locked } = useGateway();
  const wans = lines(plan!), p = wans.find((v) => v.portId === edit.key && v.uplink);
  return <>
    <Panel title="Internet lines" note={wans.length > 1 ? "Two failed checks take a line out of use and three good ones bring it back. After three outages in a minute it must stay stable for 15 seconds first, while another line works." : "Add a second internet port, or a phone or modem over USB, to get failover and line rules."}
      action={<>{!wans.some((v) => v.portId === USB_PORT) && <button type="button" className="btn btn-sm" disabled={locked} onClick={() => edit.add(addUsb, USB_PORT)}><Plus size={15} /> Add backup over USB</button>}<Link className="btn btn-sm" href="/network/interfaces">Edit ports</Link></>}>
      <Table head={["Line", "Port", "State", "Delay", "Jitter", "Loss", "Calls", "Priority", "Share", "Limits"]} empty="No internet port yet. Set one under Interfaces and IPs.">
        {wans.map((v) => { const [tone, text] = lineState(live.current, live.stale, v.portId), link = live.current?.uplinks?.links.find((l) => l.id === v.portId); return <tr key={v.portId} onClick={v.uplink ? () => edit.open(v.portId) : undefined} style={v.uplink ? undefined : { cursor: "default" }}>
          <td>{v.uplink ? <Open onClick={() => edit.open(v.portId)}>{lineName(v)}</Open> : lineName(v)}</td><td>{portNumber(v.portId)}</td><td><span className={"status " + tone}>{text}</span></td>
          {[link?.latency, link?.jitter, link?.loss].map((n, i) => <td key={i} className="cx-num">{n != null && !live.stale ? Math.round(n * 10) / 10 + (i === 2 ? "%" : " ms") : "—"}</td>)}<td>{link?.score != null && !live.stale ? callWord(link.score) : "—"}
            {!live.stale && live.current && link && !live.current.uplinks?.error && live.current.sampledAt - link.checked <= 10000 && <>
              {link.stabilizing && <div className="status status-degraded">Checking stability · {link.stabilizing}s</div>}
              {link.preferred && <div className="cx-hint">Selected for new calls</div>}
              {link.forecast && <div className={link.forecast.risk ? "status status-degraded" : "cx-hint"}>Rising to ~{link.forecast.delay} ms</div>}
            </>}</td><td>{v.uplink?.tier ?? "—"}</td><td>{v.uplink?.weight ?? "—"}</td><td>{[v.uplink?.maxMs && v.uplink.maxMs + " ms", v.uplink?.maxJitter && v.uplink.maxJitter + " ms jitter", v.uplink?.maxLoss && v.uplink.maxLoss + "% loss"].filter(Boolean).join(", ") || "—"}</td></tr>; })}
      </Table>
    </Panel>
    {p && <Editor title={lineName(p)} edit={edit}><LineHealth p={p} set={(change) => update((d) => change(d.ports.find((v) => v.portId === p.portId)!))} /></Editor>}
  </>;
}
function LineRules() {
  const { plan, update, locked } = useGateway();
  const edit = useEditing<number>();
  const d = plan!, list = d.steering ?? [], i = edit.key ?? -1, r = list[i], many = lines(d).length > 1;
  const guest = (id: string) => networksOf(d).find((n) => n.id === id)?.role === "HOTSPOT";
  const set = (change: (v: LineRule) => void) => update((x) => change(x.steering![i]));
  return <>
    <Panel title="Line rules" note="Send a network, a service or an app through the line you choose. The first match decides."
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked || !many} onClick={() => edit.add((x) => { (x.steering ??= []).push({ name: "", from: networksOf(x)[0]?.id ?? "", wan: lines(x)[0].portId }); }, list.length)}><Plus size={15} /> Add line rule</button>}>
      <Table head={["Name", "From", "Traffic", "Uses", "If that line fails"]} empty={many ? "No line rules. Traffic is shared by priority and share." : "Line rules need two internet lines."}>
        {list.map((v, k) => <tr key={k} onClick={() => edit.open(k)}><td><Open onClick={() => edit.open(k)}>{v.name || "New line rule"}</Open></td><td>{nameOf(d, v.from)}</td><td>{serviceText(v)}{(v.destinationList || v.sites) && <small className="cx-hint">to {v.destinationList ?? namesText(v.sites!)}</small>}</td><td>{nameOf(d, v.wan)}</td><td>{v.only ? "Stops" : "Uses another line"}</td></tr>)}
      </Table>
    </Panel>
    {r && <Editor title={r.name || "New line rule"} edit={edit} onRemove={() => update((x) => { x.steering!.splice(i, 1); if (!x.steering!.length) delete x.steering; })}>
      <Text label="Name" wide value={r.name} placeholder="Payments on fibre" onChange={(v) => set((x) => { x.name = v; })} />
      <Pick label="From" wide value={r.from} options={netOptions(d)} onChange={(v) => set((x) => { x.from = v; if (!guest(v)) delete x.sites; })} />
      <Pick label="Only to" wide none="Anywhere" value={r.sites ? "*" : r.destinationList ?? ""} options={[...(guest(r.from) ? [["*", "Apps and websites you choose"] as [string, string]] : []), ...listOptions(d)]} hint={guest(r.from) ? undefined : "Apps can be chosen for guest networks, because guests look names up through this device."}
        onChange={(v) => set((x) => { delete x.destinationList; delete x.sites; if (v === "*") { x.sites = []; delete x.only; } else if (v) x.destinationList = v; })} />
      {r.sites && <Names sites={r.sites} onChange={(v) => set((x) => { x.sites = v; })} />}
      <ServicePick key={i} value={r} onChange={(v) => set((x) => { delete x.protocol; delete x.port; delete x.portEnd; if (v.protocol !== "any") Object.assign(x, v); })} />
      <Pick label="Use this line" wide value={r.wan} options={[["best", "Best line for calls right now"], ...lineOptions(d)]} hint={r.wan === "best" ? "Uses delay, jitter and loss. Sustained rising delay can move new calls before the line reaches its limit. Existing calls keep their line." : undefined} onChange={(v) => set((x) => { x.wan = v; if (v === "best") delete x.only; })} />
      {!r.sites && r.wan !== "best" && <Tick label="Never use another line" checked={!!r.only} hint="This traffic stops when the line is down." onChange={(on) => set((x) => { if (on) x.only = true; else delete x.only; })} />}
    </Editor>}
  </>;
}

/** The apps and websites of one rule. An app is kept as the names it looks up. */
function Names({ sites, onChange }: { sites: string[]; onChange: (v: string[]) => void }) {
  const { apps, rest } = appsIn(sites), names = apps.flatMap((a) => a.domains), groups = [...new Set(LINE_APPS.map((a) => a.group))];
  return <><fieldset className="cx-plain span-2"><legend className="cx-label">Apps</legend>{groups.map((g) => <div key={g} className="ln-apps"><small>{g}</small>{LINE_APPS.filter((a) => a.group === g).map((a) =>
    <label key={a.id}><input type="checkbox" checked={apps.includes(a)} onChange={(e) => onChange(withApp(sites, a.id, e.target.checked))} /> {a.name}</label>)}</div>)}</fieldset>
    <List label="Other websites" wide value={rest} placeholder="video.example.com" hint="Each name covers everything under it. Traffic follows the rule once a guest’s device has looked the name up. A device that uses its own private DNS is not matched." onChange={(v) => onChange([...names, ...v.map((s) => s.trim().toLowerCase())])} /></>;
}
