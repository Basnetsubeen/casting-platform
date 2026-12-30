"use client";

import Link from "next/link";
import { useState } from "react";
import { usePoll } from "../console/bits";
import { useRating } from "./Rating";
import { ArrowDown, ArrowUp, Copy, Plus } from "lucide-react";
import { timeAgo } from "../../hooks/useDeviceManager";
import { allowRefused, bytes, decide, groupText, limitRule, lines, lineName, members, nameOf, networkOf, networksOf, serviceText, type Plan, type Rule, type RoutingState, type Seen, type Service, type TunnelState } from "../../lib/gateway";
import { GATEWAY, useGateway } from "../gateway/GatewayProvider";
import { Editor, Ends, List, lineOptions, listOptions, netOptions, remoteOptions, Open, Panel, Pick, ServicePick, Table, Text, Tick, useEditing, when, WithPlan, zoneOptions } from "../gateway/kit";

type Counts = Record<string, { packets: number; bytes: number }> | null;
export type LiveSecurity = { policies: Counts; forwards?: Counts; seen?: { refused: Seen[]; policies: Record<string, Seen[]> } | null; peers: { publicKey: string; lastSeen: number | null; rx: number; tx: number }[] | null; tunnels?: TunnelState[] | null; routing?: RoutingState | null };
/** Hit counts and VPN peers, straight from the running gateway. Undefined until the first answer. */
export const useLiveSecurity = () => usePoll<LiveSecurity>(GATEWAY + "/live", 10_000);

export default function Policies() {
  return <WithPlan>{() => <PolicyList />}</WithPlan>;
}
function PolicyList() {
  const { plan, state, update, locked } = useGateway();
  const live = useLiveSecurity(), rating = useRating();
  const edit = useEditing<number>();
  const d = plan!, i = edit.key ?? -1, r = d.rules[i];
  const [find, setFind] = useState("");
  const hotel = [...zoneOptions(d, (n) => n.role !== "HOTSPOT"), ...netOptions(d, (n) => n.role !== "HOTSPOT")], far = (id: string) => remoteOptions(d).some(([v]) => v === id);
  const inside = [...zoneOptions(d), ...netOptions(d), ...remoteOptions(d)], guest = (id: string) => members(d, id).some((v) => networksOf(d).find((n) => n.id === v)?.role === "HOTSPOT");
  const to = (from: string): [string, string][] => far(from) ? hotel : [...lineOptions(d).map(([id, name], k): [string, string] => [id, k ? name : "Internet, any line"]).slice(0, 1), ...(guest(from) ? [] : [...zoneOptions(d, (n) => n.role !== "HOTSPOT"), ...netOptions(d, (n) => n.role !== "HOTSPOT" && n.id !== from), ...remoteOptions(d)])];
  const toInternet = (v: Rule) => lines(d).some((p) => p.portId === v.to);
  const set = (change: (v: Rule) => void) => update((x) => {
    const v = x.rules[i];
    change(v);
    // A choice that no longer fits the policy goes, instead of failing when it is applied.
    if (v.protection && (v.action !== "accept" || guest(v.from) || (v.protection === "skip") !== toInternet(v))) delete v.protection;
    if (!toInternet(v) && x.addressLists?.find((l) => l.name === v.destinationList)?.hosts?.length) delete v.destinationList;
  });
  // Counters belong to the running order, so they are only shown for a policy that hasn't changed or moved.
  const running = (v: Rule, k: number) => JSON.stringify(state!.config.rules[k]) === JSON.stringify(v);
  const hits = (v: Rule, k: number) => !running(v, k) ? "Not applied" : v.off ? "Off" : !live?.policies ? "—" : live.policies[k] ? live.policies[k].packets.toLocaleString() + ", " + bytes(live.policies[k].bytes) : "0";
  // What a policy was used for stays true when it moves in the draft. What an earlier policy decides does not.
  const found = (v: Rule, k: number) => {
    const same = (r?: Rule) => JSON.stringify(r) === JSON.stringify(v), at = same(state!.config.rules[k]) ? k : state!.config.rules.findIndex(same), p = rating?.policies.find((x) => x.index === at);
    return at === k || ["unused", "broad", "ended"].includes(p?.kind ?? "") ? p : undefined;
  };
  const limit = (services: Service[]) => new Intl.ListFormat("en").format(services.map(serviceText));
  /** What the last weeks say about a policy, and one press to put it right. It changes the draft only. */
  const advice = (v: Rule, k: number) => {
    const { text, fix } = found(v, k) ?? {}, name = v.name || "policy " + (k + 1);
    if (!text) return null;
    return <><small className="cx-hint cx-warn">{text}{fix?.do === "limit" && <>In {fix.days} days only {limit(fix.services)} {fix.services.length === 1 ? "was" : "were"} used.{fix.other.map((o) => ` ${o === "icmp" ? "Ping" : o.toUpperCase()} was used too, and would stop.`)}</>}</small>
      {fix && !locked && (fix.do === "remove" ? <button type="button" className="btn btn-sm" aria-label={"Remove " + name} onClick={(e) => { e.stopPropagation(); update((x) => { x.rules.splice(k, 1); }); }}>Remove</button>
        : fix.do === "off" ? <button type="button" className="btn btn-sm" aria-label={"Switch off " + name} onClick={(e) => { e.stopPropagation(); update((x) => { x.rules[k].off = true; }); }}>Switch off</button>
        : d.rules.length + fix.services.length <= 129 && <button type="button" className="btn btn-sm" aria-label={"Limit " + name + " to " + limit(fix.services)} onClick={(e) => { e.stopPropagation(); update((x) => limitRule(x, k, fix.services)); }}>Limit to {fix.services.length === 1 ? "this" : "these"}</button>)}</>;
  };
  const move = (k: number, by: number) => update((x) => { const [v] = x.rules.splice(k, 1); x.rules.splice(k + by, 0, v); });
  const copy = (k: number) => edit.add((x) => { x.rules.splice(k + 1, 0, { ...structuredClone(x.rules[k]), name: ("Copy of " + (x.rules[k].name || "policy " + (k + 1))).slice(0, 40).trimEnd(), off: true }); }, k + 1);
  const shown = (v: Rule) => [v.name, nameOf(d, v.from), toInternet(v) ? "Internet" : nameOf(d, v.to), v.sourceList, v.destinationList, serviceText(v), v.port, v.when, v.action === "accept" ? "Allow" : "Block"].join(" ").toLowerCase().includes(find.trim().toLowerCase());
  const limits = (v: Rule) => [v.when, v.until && (v.until <= Date.now() ? "Ended " : "Until ") + when(v.until)].filter(Boolean).join(", ");
  const open = networksOf(d).filter((n) => n.internet), shut = networksOf(d).filter((n) => !n.internet && n.role !== "PMS");
  return <>
    <Panel title="Your policies" note="Checked from top to bottom. The first match decides."
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked || !inside.length} onClick={() => edit.add((x) => { x.rules.push({ from: networksOf(x)[0].id, to: lines(x)[0]?.portId ?? "", protocol: "any", action: "drop" }); }, d.rules.length)}><Plus size={15} /> Add policy</button>}>
      {d.rules.length > 6 && <div className="cx-pad"><input className="input" style={{ width: "min(100%, 420px)" }} type="search" aria-label="Find a policy" placeholder="Find a policy by name, network or service" value={find} onChange={(e) => setFind(e.target.value)} /></div>}
      <Table head={["#", "Name", "From", "To", "Service", "Action", "Matched", ""]} empty="No policies yet. The rules below still apply.">
        {d.rules.flatMap((v, k) => !shown(v) ? [] : <tr key={k} className={v.off ? "cx-off" : undefined} onClick={() => edit.open(k)}>
          <td>{k + 1}</td><td className={found(v, k) ? "eq-text" : undefined}><Open onClick={() => edit.open(k)}>{v.name || "Policy " + (k + 1)}</Open>{advice(v, k)}</td>
          <td>{nameOf(d, v.from)}{v.sourceList && <small className="cx-hint">{v.sourceList}</small>}</td><td>{toInternet(v) ? "Internet" : nameOf(d, v.to)}{v.destinationList && <small className="cx-hint">{v.destinationList}</small>}</td>
          <td title={v.protocol === "group" ? groupText(d.services?.find((g) => g.name === v.service) ?? { name: "" }) : undefined}>{serviceText(v)}</td><td><span className={"status " + (v.off ? "" : v.action === "accept" ? "status-online" : "status-offline")}>{v.off ? "Off" : v.action === "accept" ? "Allow" : "Block"}</span>{limits(v) && <small className="cx-hint">{limits(v)}</small>}{v.protection && <small className="cx-hint">{v.protection === "inspect" ? "Inspected" : "Not inspected"}</small>}</td><td>{hits(v, k)}</td>
          <td onClick={(e) => e.stopPropagation()}><div className="cx-buttons" style={{ flexWrap: "nowrap" }}><button type="button" className="icon-btn" disabled={locked || !k} aria-label={"Move " + (v.name || "policy " + (k + 1)) + " up"} onClick={() => move(k, -1)}><ArrowUp size={16} /></button>
            <button type="button" className="icon-btn" disabled={locked || k === d.rules.length - 1} aria-label={"Move " + (v.name || "policy " + (k + 1)) + " down"} onClick={() => move(k, 1)}><ArrowDown size={16} /></button>
            <button type="button" className="icon-btn" disabled={locked} aria-label={"Copy " + (v.name || "policy " + (k + 1))} onClick={() => copy(k)}><Copy size={16} /></button></div></td></tr>)}
      </Table>
    </Panel>
    {live?.seen && <Refused seen={live.seen.refused} plan={d} locked={locked} allow={(s) => { const at = allowRefused(structuredClone(d), s); if (at !== null) edit.add((x) => { allowRefused(x, s); }, at); }} />}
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
      <Pick label="From" value={r.from} options={inside} onChange={(v) => set((x) => { x.from = v; if (guest(v)) delete x.log; if (far(v) && !hotel.some(([id]) => id === x.to)) x.to = hotel[0]?.[0] ?? ""; else if ((x.to === v && !v.startsWith("zone:")) || (guest(v) && !lines(d).some((p) => p.portId === x.to))) x.to = lines(d)[0]?.portId ?? ""; })} />
      <Pick label="To" value={toInternet(r) ? lines(d)[0].portId : r.to} options={to(r.from)} hint={guest(r.from) ? "Guests can only reach the internet." : undefined} onChange={(v) => set((x) => { x.to = v; })} />
      <Pick label="Only from these addresses" none="The whole network" value={r.sourceList ?? ""} options={listOptions(d)} onChange={(v) => set((x) => { if (v) x.sourceList = v; else delete x.sourceList; })} />
      <Pick label="Only to these addresses" none="Anywhere on it" value={r.destinationList ?? ""} options={listOptions(d, toInternet(r))} onChange={(v) => set((x) => { if (v) x.destinationList = v; else delete x.destinationList; })} />
      <ServicePick key={i} value={r} onChange={(v) => set((x) => { delete x.port; delete x.portEnd; delete x.service; Object.assign(x, v); })} groups={d.services?.filter((g) => g.name)}
        onGroup={(g) => update((x) => { if (!x.services?.some((v) => v.name === g.name)) (x.services ??= []).push(structuredClone(g)); const v = x.rules[i]; delete v.port; delete v.portEnd; v.protocol = "group"; v.service = g.name; })} />
      <Pick label="Counts" none="Always" value={r.when ?? ""} options={(d.schedules ?? []).filter((s) => s.name).map((s) => [s.name, s.name])} hint={d.schedules?.length ? undefined : <Link href="/security/objects">Add hours to choose from</Link>} onChange={(v) => set((x) => { if (v) x.when = v; else delete x.when; })} />
      <Ends value={r.until} onChange={(v) => set((x) => { if (v) x.until = v; else delete x.until; })} />
      {r.action === "accept" && !guest(r.from) && <Pick label="Protection" wide none={toInternet(r) ? "The same as the rest of its network" : "Not inspected"} value={r.protection ?? ""} options={toInternet(r) ? [["skip", "Trusted, not inspected"]] : [["inspect", "Look for threats in it"]]}
        hint={toInternet(r) ? r.protection ? "Threats, blocked apps and allow lists no longer count for what this policy lets through." : undefined : "Uses this server’s processor. What is looked for is set under Threat protection."} onChange={(v) => set((x) => { if (v) x.protection = v as "skip"; else delete x.protection; })} />}
      {!guest(r.from) && <Tick label="List what it matches" checked={!!r.log} hint="Shows which device called which, for the last day. Guests are never listed." onChange={(on) => set((x) => { if (on) x.log = true; else delete x.log; })} />}
      {r.log && running(r, i) && <div className="span-2"><SeenTable seen={live?.seen?.policies[i] ?? []} plan={d} empty="Nothing has matched it in the last day." /></div>}
      <Tick label="Use this policy" checked={!r.off} onChange={(on) => set((x) => { if (on) delete x.off; else x.off = true; })} />
    </Editor>}
  </>;
}

const ago = (s: Seen) => timeAgo(new Date(Date.now() - s.ago * 1000).toISOString());
const words = (s: Seen) => { const [protocol, port] = s.service.split("/"); return serviceText({ protocol: protocol as "tcp", port: Number(port) }); };
function SeenTable({ seen, plan, empty, action }: { seen: Seen[]; plan: Plan; empty: string; action?: (s: Seen) => React.ReactNode }) {
  const at = (ip: string) => <td><span className="mono">{ip}</span><small className="cx-hint">{networkOf(plan, ip) ?? "Another network"}</small></td>;
  return <Table head={["From", "To", "Service", "Times", "Last", ...(action ? [""] : [])]} empty={empty}>
    {seen.map((s) => <tr key={s.from + s.to + s.service} style={{ cursor: "default" }}>{at(s.from)}{at(s.to)}<td>{words(s)}</td><td>{s.count.toLocaleString()}</td><td>{ago(s)}</td>{action && <td>{action(s)}</td>}</tr>)}</Table>;
}
/** What no policy allowed, with the smallest policy that would. It changes the draft only. */
function Refused({ seen, plan, locked, allow }: { seen: Seen[]; plan: Plan; locked: boolean; allow: (s: Seen) => void }) {
  const [all, setAll] = useState(false), only = (name?: string) => plan.addressLists?.find((l) => l.name === name)?.entries.join();
  const drafted = (s: Seen) => plan.rules.some((r) => r.action === "accept" && only(r.sourceList) === s.from && only(r.destinationList) === s.to && r.protocol + "/" + r.port === s.service);
  return <Panel title="Blocked lately" note="Connections between hotel networks that no policy allows, in the last day. Guests are never listed.">
    <SeenTable seen={all ? seen : seen.slice(0, 8)} plan={plan} empty="Nothing was blocked between your networks." action={(s) => drafted(s) ? <span className="muted">Allowed in your changes</span>
      : networkOf(plan, s.from) && networkOf(plan, s.to) ? <button type="button" className="btn btn-sm" disabled={locked} aria-label={`Allow ${s.from} to reach ${s.to}, ${words(s)}`} onClick={() => allow(s)}>Allow</button> : null} />
    {seen.length > 8 && <div className="cx-pad"><button type="button" className="btn btn-sm" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${seen.length}`}</button></div>}
  </Panel>;
}

export function Addresses() {
  return <WithPlan>{() => <AddressLists />}</WithPlan>;
}
function AddressLists() {
  const { plan, state, update, locked } = useGateway();
  const edit = useEditing<number>();
  const known = (h: string) => { const n = state?.hosts?.[h]?.length; return n ? h + " (" + n + (n === 1 ? " address)" : " addresses)") : h; };
  const d = plan!, lists = d.addressLists ?? [], i = edit.key ?? -1, l = lists[i];
  const users = (name: string) => !name ? [] : [...d.rules.flatMap((r, k) => r.sourceList === name || r.destinationList === name ? ["Policy “" + (r.name || k + 1) + "”"] : []), ...(d.steering ?? []).flatMap((r) => r.destinationList === name ? ["Line rule “" + r.name + "”"] : [])];
  return <>
    <Panel title="Your lists" note="Change a list once and every policy that uses it follows."
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked} onClick={() => edit.add((x) => { (x.addressLists ??= []).push({ name: "", entries: [] }); }, lists.length)}><Plus size={15} /> Add list</button>}>
      <Table head={["Name", "Addresses", "Used by"]} empty="No lists yet. Add one for your cameras, printers or payment provider.">
        {lists.map((v, k) => <tr key={k} onClick={() => edit.open(k)}><td><Open onClick={() => edit.open(k)}>{v.name || "New list"}</Open></td><td className="mono" style={{ whiteSpace: "normal" }}>{[...v.entries, ...(v.six ?? []), ...(v.hosts ?? []).map(known)].join(", ")}</td><td style={{ whiteSpace: "normal" }}>{users(v.name).join(", ") || <span className="muted">Nothing</span>}</td></tr>)}
      </Table>
    </Panel>
    {l && <Editor title={l.name || "New list"} edit={edit} blocked={users(l.name)} onRemove={() => update((x) => { x.addressLists!.splice(i, 1); if (!x.addressLists!.length) delete x.addressLists; })}>
      <Text label="Name" wide value={l.name} placeholder="Cameras" hint="Letters, numbers, - and _." onChange={(v) => update((x) => {
        for (const r of [...x.rules, ...(x.steering ?? [])] as { sourceList?: string; destinationList?: string }[]) for (const k of ["sourceList", "destinationList"] as const) if (r[k] === l.name) r[k] = v;
        x.addressLists![i].name = v;
      })} />
      <List label="Addresses and networks" wide mono value={l.entries} placeholder="10.10.60.10, 10.10.60.16/28" onChange={(v) => update((x) => { x.addressLists![i].entries = v; })} />
      <List label="IPv6 addresses and networks" wide mono value={l.six} placeholder="2001:db8:40::/48" hint="Only for policies to the internet, on networks that have IPv6." onChange={(v) => update((x) => { const at = x.addressLists![i]; if (v.length) at.six = v; else delete at.six; })} />
      <List label="Names on the internet" wide mono value={l.hosts} placeholder="pay.example.com, api.example.com" hint="Only for policies to the internet. This server looks their addresses up every minute. A name shared by many websites opens or blocks those too." onChange={(v) => update((x) => { const list = x.addressLists![i]; if (v.length) list.hosts = v.map((h) => h.toLowerCase()); else delete list.hosts; })} />
    </Editor>}
  </>;
}

/** Answers "why can or can’t this get through" without sending anything. */
function Finder({ plan }: { plan: Plan }) {
  const nets = [...netOptions(plan), ...remoteOptions(plan, (id) => id !== "vpn")], [from, setFrom] = useState(nets[0]?.[0] ?? ""), [to, setTo] = useState(""), [service, setService] = useState<Service>({ protocol: "tcp", port: 443 });
  if (!nets.length) return null;
  const answer = decide(plan, from, to, service), rule = answer.rule === null ? null : plan.rules[answer.rule];
  return <Panel title="Which policy decides?" note="For the settings on this page, saved or not."><div className="cx-pad"><div className="form-grid cx-finder">
    <Pick label="From" value={from} options={nets} onChange={setFrom} /><Pick label="To" none="Internet" value={to} options={nets.filter(([id]) => id !== from)} onChange={setTo} /><ServicePick value={service} onChange={setService} /></div>
    <p role="status" className="cx-answer"><span className={"status " + (answer.allow ? "status-online" : "status-offline")}>{answer.allow ? "Allowed" : "Blocked"}</span> {rule ? <>by {rule.name || "policy " + (answer.rule! + 1)}.</> : answer.why}{!!answer.maybe.length && <small className="cx-hint">Some addresses or hours are decided earlier, by {answer.maybe.map((i) => plan.rules[i].name || "policy " + (i + 1)).join(", ")}.</small>}</p></div></Panel>;
}
