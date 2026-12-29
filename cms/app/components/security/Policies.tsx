"use client";

import {PolicyWindow,describeWindow} from "./PolicyWindow";
import {ZoneBuilder} from "./ZoneBuilder";
import { useState } from "react";
import { usePoll } from "../console/bits";
import { useRating } from "./Rating";
import { useFocusBar } from "../console/FocusBar";
import { ShieldCheck, ShieldBan, CirclePause, FilePenLine, ArrowDown, ArrowUp, Plus } from "lucide-react";
import { bytes, decide, limitRule, lines, lineName, nameOf, networksOf, serviceText, type Plan, type Rule, type Service, type TunnelState } from "../../lib/gateway";
import { GATEWAY, useGateway } from "../gateway/GatewayProvider";
import { Editor, List, lineOptions, listOptions, netOptions, Open, Panel, Pick, ServicePick, Table, Text, Tick, useEditing, WithPlan } from "../gateway/kit";

export type LiveSecurity = { capacity?: { used:number; limit:number } | null; policies: Record<string, { packets: number; bytes: number }> | null; peers: { publicKey: string; lastSeen: number | null; rx: number; tx: number }[] | null; tunnels?: TunnelState[] | null };
/** Hit counts and VPN peers, straight from the running gateway. Undefined until the first answer. */
export const useLiveSecurity = () => usePoll<LiveSecurity>(GATEWAY + "/live", 10_000);

function SiteCapacity({limit}:{limit?:number}) {
  const [values,setValues] = useState([1500,700,700,4000,101,8]);
  const [guests,tvs,receivers,iot,guestFlows,otherFlows]=values;
  const devices = tvs+receivers+iot, sessions = guests*guestFlows + devices*otherFlows;
  const minimum = Math.ceil(sessions/.75);
  return <details className="cx-pad">
    <summary style={{cursor:"pointer"}}><strong>Hotel capacity planner</strong> · {(guests+devices).toLocaleString()} devices · {sessions.toLocaleString()} estimated connections</summary>
    <p className="cx-hint">Enter peak simultaneous devices and estimated connections per device. These estimates do not change firewall limits.</p>
    <div className="form-grid">
      {["Guest devices","IPTV screens","Casting receivers","IoT devices","Connections per guest device","Connections per other device"].map((label,i)=>
        <label key={label}>{label}<input style={{display:"block",width:"100%"}} type="number" min={0} max={1000000} value={values[i]}
          onChange={e=>{const v=Math.max(0,Math.min(1000000,Math.floor(Number(e.target.value))));setValues(old=>old.map((x,k)=>i===k?v:x))}} /></label>)}
    </div>
    <p role="status">Allow at least <strong>{minimum.toLocaleString()} entries per appliance</strong> for 25% free capacity.
      {limit ? " Current firewall limit "+limit.toLocaleString()+(limit<minimum ? " is below this estimate." : " meets this estimate.") : " Check the limit on both appliances."}
      {guests*guestFlows>262144 && " Guest demand exceeds one HA copy. Split the load before deployment."}</p>
    <p className="cx-hint">Add headroom for bursts and recently closed sessions. This calculation does not rate bandwidth, video decoding or inspection throughput.</p>
  </details>;
}

function ConnectionCapacity({live, simulation}:{live:LiveSecurity | null | undefined; simulation:boolean}) {
  const counters = live?.capacity;
  if (simulation) return <p className="wf-hint">Simulator · Connection counts are available on the gateway appliance.</p>;
  if (!counters || counters.limit <= 0) return <p role="status" className="wf-hint">
    {live === undefined ? "Checking firewall capacity…" : "Connection counts unavailable. Check the gateway."}
  </p>;
  const { used, limit } = counters;
  const level = used / limit;
  return <details className="wf-capacity" data-level={level >= .95 ? "high" : level >= .8 ? "warn" : "normal"}>
    <summary>
      <strong>Firewall connections</strong>
      <meter aria-label="Connection table usage" max={limit} value={Math.min(used,limit)} low={limit*.8} high={limit*.95} optimum={0} />
      <span>{used.toLocaleString()} of {limit.toLocaleString()} · {Math.floor(level*100)}%</span>
      {level >= .8 && <strong>{level >= .95 ? "New sessions at risk" : "Review traffic"}</strong>}
    </summary>
    <p>These entries include active and recently closed connections. Check traffic sources at 80% usage.
      At 95%, new connections may fail. Clearing the table would disconnect guests.</p>
  </details>;
}

export default function Policies() {
  return <WithPlan>{() => <PolicyList />}</WithPlan>;
}
function PolicyList() {
  const { plan, state, update, locked } = useGateway();
  const live = useLiveSecurity(), rating = useRating();
  const edit = useEditing<number>();
  const d = plan!, i = edit.key ?? -1, r = d.rules[i];
  const inside = netOptions(d), guest = (id: string) => networksOf(d).find((n) => n.id === id)?.role === "HOTSPOT";
  const to = (from: string): [string, string][] => [...lineOptions(d).map(([id, name], k): [string, string] => [id, k ? name : "Internet, any line"]).slice(0, 1), ...(guest(from) ? [] : netOptions(d, (n) => n.role !== "HOTSPOT" && n.id !== from))];
  const set = (change: (v: Rule) => void) => update((x) => change(x.rules[i]));
  const toInternet = (v: Rule) => lines(d).some((p) => p.portId === v.to);
  // Counters belong to the running order, so they are only shown for a policy that hasn't changed or moved.
  const hits = (v: Rule, k: number) => JSON.stringify(state!.config.rules[k]) !== JSON.stringify(v) ? "Not applied" : v.off ? "Off" : !live?.policies ? "—" : live.policies[k] ? live.policies[k].packets.toLocaleString() + ", " + bytes(live.policies[k].bytes) : "0";
  // What a policy was used for stays true when it moves in the draft. What an earlier policy decides does not.
  const found = (v: Rule, k: number) => {
    const same = (r?: Rule) => JSON.stringify(r) === JSON.stringify(v), at = same(state!.config.rules[k]) ? k : state!.config.rules.findIndex(same), p = rating?.policies.find((x) => x.index === at);
    return at === k || p?.kind === "unused" || p?.kind === "broad" ? p : undefined;
  };
  const limit = (services: Service[]) => new Intl.ListFormat("en").format(services.map(serviceText));
  /** What the last weeks say about a policy, and one press to put it right. It changes the draft only. */
  const advice = (v: Rule, k: number) => {
    const { text, fix } = found(v, k) ?? {}, name = v.name || "policy " + (k + 1);
    if (!text) return null;
    return <><small className="cx-hint cx-warn">{text}{fix?.do === "limit" && <>In {fix.days} days only {limit(fix.services)} {fix.services.length === 1 ? "was" : "were"} used.{fix.other.map((o) => ` ${o === "icmp" ? "Ping" : o.toUpperCase()} was used too, and would stop.`)}</>}</small>
      {fix && !locked && (fix.do === "off" ? <button type="button" className="btn btn-sm" aria-label={"Switch off " + name} onClick={(e) => { e.stopPropagation(); update((x) => { x.rules[k].off = true; }); }}>Switch off</button>
        : d.rules.length + fix.services.length <= 129 && <button type="button" className="btn btn-sm" aria-label={"Limit " + name + " to " + limit(fix.services)} onClick={(e) => { e.stopPropagation(); update((x) => limitRule(x, k, fix.services)); }}>Limit to {fix.services.length === 1 ? "this" : "these"}</button>)}</>;
  };
  const destination = (v: Rule) => toInternet(v) ? "Internet" : nameOf(d, v.to);
  const { bar, visible, filtered } = useFocusBar("policies", d.rules, "Rule, network, list or service", (v, k) =>
    [k + 1, v.name || "Policy " + (k + 1), nameOf(d, v.from), destination(v), v.sourceList, v.destinationList, serviceText(v)].join(" "), [
      ["Allow", ShieldCheck, v => !v.off && v.action === "accept", "good"],
      ["Block", ShieldBan, v => !v.off && v.action === "drop"],
      ["Off", CirclePause, v => !!v.off, "quiet"],
      ["Draft changes", FilePenLine, (v, k) => JSON.stringify(v) !== JSON.stringify(state!.config.rules[k])],
    ], ["paths", v => nameOf(d, v.from) + " → " + destination(v)]);
  const move = (k: number, by: number) => update((x) => { const [v] = x.rules.splice(k, 1); x.rules.splice(k + by, 0, v); });
  const open = networksOf(d).filter((n) => n.internet), shut = networksOf(d).filter((n) => !n.internet && n.role !== "PMS");
  return <>
    <ZoneBuilder />
    <Panel title="Your policies" note="Checked from top to bottom. The first match decides."
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked || !inside.length} onClick={() => edit.add((x) => { x.rules.push({ from: networksOf(x)[0].id, to: lines(x)[0]?.portId ?? "", protocol: "any", action: "drop" }); }, d.rules.length)}><Plus size={15} /> Add policy</button>}>
      <ConnectionCapacity live={live} simulation={state!.simulation} />
      <SiteCapacity limit={live?.capacity?.limit} />
      {bar}
      {filtered && <p className="wf-hint">Original rule positions are shown. Clear filters to reorder. Traffic still follows the full policy list.</p>}
      <Table head={["#", "Name", "From", "To", "Service", "Action", "Matched", ""]} empty={d.rules.length ? "No policies match." : "No policies yet. The rules below still apply."}>
        {visible.map(({row: v, index: k}) => <tr key={k} className={v.off ? "cx-off" : undefined} onClick={() => edit.open(k)}>
          <td>{k + 1}</td><td className={found(v, k) ? "eq-text" : undefined}><Open onClick={() => edit.open(k)}>{v.name || "Policy " + (k + 1)}</Open>{v.window&&<small className="cx-hint">{describeWindow(v.window)}</small>}{advice(v, k)}</td>
          <td>{nameOf(d, v.from)}{v.sourceList && <small className="cx-hint">{v.sourceList}</small>}</td><td>{toInternet(v) ? "Internet" : nameOf(d, v.to)}{v.destinationList && <small className="cx-hint">{v.destinationList}</small>}</td>
          <td>{serviceText(v)}</td><td><span className={"status " + (v.off ? "" : v.action === "accept" ? "status-online" : "status-offline")}>{v.off ? "Off" : v.action === "accept" ? "Allow" : "Block"}</span></td><td>{hits(v, k)}</td>
          <td onClick={(e) => e.stopPropagation()}><div className="cx-buttons" style={{ flexWrap: "nowrap" }}><button type="button" className="icon-btn" disabled={locked || filtered || !k} aria-label={"Move " + (v.name || "policy " + (k + 1)) + " up"} onClick={() => move(k, -1)}><ArrowUp size={16} /></button>
            <button type="button" className="icon-btn" disabled={locked || filtered || k === d.rules.length - 1} aria-label={"Move " + (v.name || "policy " + (k + 1)) + " down"} onClick={() => move(k, 1)}><ArrowDown size={16} /></button></div></td></tr>)}
      </Table>
    </Panel>
    <Finder plan={d} />
    <Panel title="Always on" note="These apply after your policies. They can’t be deleted.">
      <Table head={["From", "To", "Action", "Why"]} empty="">{[
        ["Internet", "This device and every network", "Block", "Except port forwards and the VPN you add"],
        ["Guest networks", "Every other hotel network", "Block", "Guests’ own devices are never trusted. They still reach the TV and casting pages"],
        ...(open.length ? [[open.map((n) => n.name).join(", "), "Internet", "Allow", "Set for each network under Networks and VLANs"]] : []),
        ...(shut.length ? [[shut.map((n) => n.name).join(", "), "Internet", "Block", "Set for each network under Networks and VLANs"]] : []),
        ["Any network", "Any other network", "Block", "Add a policy to allow one"],
      ].map(([a, b, c, why], k) => <tr key={k} style={{ cursor: "default" }}><td style={{ whiteSpace: "normal" }}>{a}</td><td>{b}</td><td><span className={"status " + (c === "Allow" ? "status-online" : "status-offline")}>{c}</span></td><td className="muted" style={{ whiteSpace: "normal" }}>{why}</td></tr>)}</Table>
    </Panel>
    {r && <Editor title={r.name || "Policy " + (i + 1)} edit={edit} onRemove={() => update((x) => { x.rules.splice(i, 1); })}>
      <Text label="Name" wide value={r.name ?? ""} placeholder="Office to cameras" onChange={(v) => set((x) => { if (v) x.name = v; else delete x.name; })} />
      <div className="span-2"><span className="cx-label">Action</span><div className="segmented">{(["accept", "drop"] as const).map((v) => <button key={v} type="button" className="btn btn-sm" aria-pressed={r.action === v} onClick={() => set((x) => { x.action = v; })}>{v === "accept" ? "Allow" : "Block"}</button>)}</div></div>
      <Pick label="From" value={r.from} options={inside} onChange={(v) => set((x) => { x.from = v; if (x.to === v || (guest(v) && !lines(d).some((p) => p.portId === x.to))) x.to = lines(d)[0]?.portId ?? ""; })} />
      <Pick label="To" value={toInternet(r) ? lines(d)[0].portId : r.to} options={to(r.from)} hint={guest(r.from) ? "Guests can only reach the internet." : undefined} onChange={(v) => set((x) => { x.to = v; })} />
      <Pick label="Only from these addresses" none="The whole network" value={r.sourceList ?? ""} options={listOptions(d)} onChange={(v) => set((x) => { if (v) x.sourceList = v; else delete x.sourceList; })} />
      <Pick label="Only to these addresses" none="Anywhere on it" value={r.destinationList ?? ""} options={listOptions(d)} onChange={(v) => set((x) => { if (v) x.destinationList = v; else delete x.destinationList; })} />
      <ServicePick key={i} value={r} onChange={(v) => set((x) => { delete x.port; delete x.portEnd; Object.assign(x, v); })} />
      <PolicyWindow window={r.window} change={v=>set(x=>{if(v)x.window=v;else delete x.window})}/>
      <Tick label="Use this policy" checked={!r.off} onChange={(on) => set((x) => { if (on) delete x.off; else x.off = true; })} />
    </Editor>}
  </>;
}

export function Addresses() {
  return <WithPlan>{() => <AddressLists />}</WithPlan>;
}
function AddressLists() {
  const { plan, update, locked } = useGateway();
  const edit = useEditing<number>();
  const d = plan!, lists = d.addressLists ?? [], i = edit.key ?? -1, l = lists[i];
  const users = (name: string) => !name ? [] : [...d.rules.flatMap((r, k) => r.sourceList === name || r.destinationList === name ? ["Policy “" + (r.name || k + 1) + "”"] : []), ...(d.steering ?? []).flatMap((r) => r.destinationList === name ? ["Line rule “" + r.name + "”"] : [])];
  return <>
    <Panel title="Your lists" note="Change a list once and every policy that uses it follows."
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked} onClick={() => edit.add((x) => { (x.addressLists ??= []).push({ name: "", entries: [] }); }, lists.length)}><Plus size={15} /> Add list</button>}>
      <Table head={["Name", "Addresses", "Used by"]} empty="No lists yet. Add one for your cameras, printers or payment provider.">
        {lists.map((v, k) => <tr key={k} onClick={() => edit.open(k)}><td><Open onClick={() => edit.open(k)}>{v.name || "New list"}</Open></td><td className="mono" style={{ whiteSpace: "normal" }}>{v.entries.join(", ")}</td><td style={{ whiteSpace: "normal" }}>{users(v.name).join(", ") || <span className="muted">Nothing</span>}</td></tr>)}
      </Table>
    </Panel>
    {l && <Editor title={l.name || "New list"} edit={edit} blocked={users(l.name)} onRemove={() => update((x) => { x.addressLists!.splice(i, 1); if (!x.addressLists!.length) delete x.addressLists; })}>
      <Text label="Name" wide value={l.name} placeholder="Cameras" hint="Letters, numbers, - and _." onChange={(v) => update((x) => {
        for (const r of [...x.rules, ...(x.steering ?? [])] as { sourceList?: string; destinationList?: string }[]) for (const k of ["sourceList", "destinationList"] as const) if (l.name && r[k] === l.name) r[k] = v;
        x.addressLists![i].name = v;
      })} />
      <List label="Addresses and networks" wide mono value={l.entries} placeholder="10.10.60.10, 10.10.60.16/28" onChange={(v) => update((x) => { x.addressLists![i].entries = v; })} />
    </Editor>}
  </>;
}

/** Answers "why can or can’t this get through" without sending anything. */
function Finder({ plan }: { plan: Plan }) {
  const [at,pick]=useState("");
  const nets = netOptions(plan), [from, setFrom] = useState(nets[0]?.[0] ?? ""), [to, setTo] = useState(""), [service, setService] = useState<Service>({ protocol: "tcp", port: 443 });
  if (!nets.length) return null;
  const answer = decide(plan, from, to, service, at?new Date(at+"Z"):new Date()), rule = answer.rule === null ? null : plan.rules[answer.rule];
  return <Panel title="Which policy decides?" note="For the settings on this page, saved or not."><div className="cx-pad"><div className="form-grid cx-finder">
    <Pick label="From" value={from} options={nets} onChange={setFrom} /><Pick label="To" none="Internet" value={to} options={nets.filter(([id]) => id !== from)} onChange={setTo} /><ServicePick value={service} onChange={setService} /></div>
    <label className="field"><span>Simulate at (UTC) · leave blank for now</span><input className="input" type="datetime-local" value={at} onChange={e=>pick(e.target.value)}/></label>
    <p role="status" className="cx-answer"><span className={"status " + (answer.allow ? "status-online" : "status-offline")}>{answer.allow ? "Allowed" : "Blocked"}</span> {rule ? <>by {rule.name || "policy " + (answer.rule! + 1)}.</> : answer.why}{!!answer.maybe.length && <small className="cx-hint">Some addresses are decided earlier, by {answer.maybe.map((i) => plan.rules[i].name || "policy " + (i + 1)).join(", ")}.</small>}</p></div></Panel>;
}
