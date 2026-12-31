"use client";

import Link from "next/link";
import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import Said from "../Said";
import { usePoll } from "../console/bits";
import { List, Panel, Pick, Table, Tick } from "../gateway/kit";
import { time, useSecurity } from "../security/useSecurity";
import type { Paths, View } from "../../lib/equipment";

/** One thing the platform may do by itself: what sets it off, what it does, and where it stops. */
function Act({ title, on, busy, onToggle, when, does, limit, state, children, off }: { title: string; on: boolean | undefined; busy?: boolean; onToggle: (on: boolean) => void; when: string; does: string; limit: string; state?: React.ReactNode; children?: React.ReactNode; /** Why it can't be turned on. */ off?: React.ReactNode }) {
  return <section className="rv-act">
    <label className="rv-switch"><input type="checkbox" role="switch" checked={!!on} disabled={on === undefined || busy || (!on && !!off)} onChange={(e) => onToggle(e.target.checked)} /><strong>{title}</strong><span>{on === undefined ? "Not known" : on ? "On" : "Off"}</span></label>
    <dl><div><dt>When</dt><dd>{when}</dd></div><div><dt>It does</dt><dd>{does}</dd></div><div><dt>It stops at</dt><dd>{limit}</dd></div></dl>
    {off && !on && <p className="cx-hint">{off}</p>}
    {state && on && <p className="rv-state">{state}</p>}
    {on && children}
  </section>;
}

type Grants = {
  total:number; pending:boolean;
  items:{id:string; mac:string; network:string; subnet:string; by:string; at:number; until:number|null}[];
};

function Approvals({nameOf, revoke, busy}: {
  nameOf:(network:string)=>string; revoke:(id:string)=>Promise<boolean>; busy:boolean;
}) {
  const [text,setText] = useState(""), [query,setQuery] = useState("");
  const [offset,setOffset] = useState(0), [version,refresh] = useState(0);
  return <>
    <form className="cx-actions" onSubmit={e => {e.preventDefault(); setQuery(text.trim()); setOffset(0);}}>
      <input className="input" aria-label="Search approved devices" maxLength={120}
        value={text} onChange={e => setText(e.target.value)} placeholder="MAC, port, VLAN, subnet or approver" />
      <button className="btn" type="submit">Search</button>
      <button className="btn" type="button" onClick={() => {setText(""); setQuery(""); setOffset(0); refresh(v=>v+1);}}>Reset</button>
    </form>
    <GrantTable key={JSON.stringify([query,offset,version])} query={query} offset={offset} page={setOffset}
      nameOf={nameOf} busy={busy} revoke={async id => {if (await revoke(id)) refresh(v=>v+1);}} />
  </>;
}

function GrantTable({query, offset, page, nameOf, busy, revoke}: {
  query:string; offset:number; page:(at:number)=>void; nameOf:(network:string)=>string; busy:boolean; revoke:(id:string)=>Promise<void>;
}) {
  const result = usePoll<Grants>("/api/security/approvals?q=" + encodeURIComponent(query) + "&offset=" + offset);
  if (!result) return <p role="status">{result === null ? "Approvals unavailable. Check the appliance version and connection." : "Loading approvals…"}</p>;
  return <>
    {result.pending && <p role="alert" className="notice">Firewall update pending. Verify enforcement before relying on the change.</p>}
    <Table head={["Device","Network","Approved by","Expires",""]} empty="No matching approvals.">
      {result.items.map(g => <tr key={g.id} style={{cursor:"default"}}>
        <td className="mono">{g.mac}</td><td>{nameOf(g.network)}<br/><small>{g.network} · {g.subnet}</small></td>
        <td>{g.by}<br/><small>{time(g.at)}</small></td>
        <td>{g.until === null ? "Until revoked" : time(g.until)}</td>
        <td><button type="button" className="btn btn-sm" disabled={busy}
          onClick={() => {if (confirm(`Revoke ${g.mac} on ${g.network}? The device will need approval to use this network again.`)) void revoke(g.id);}}>Revoke</button></td>
      </tr>)}
    </Table>
    <div className="cx-actions">
      <small>{result.total} approvals</small>
      <button type="button" className="btn btn-sm" disabled={!offset} onClick={()=>page(offset-50)}>Previous</button>
      <button type="button" className="btn btn-sm" disabled={offset+50>=result.total} onClick={()=>page(offset+50)}>Next</button>
    </div>
  </>;
}

function Security() {
  const { status, policy, error, failed, busy, now, nameOf, act, call } = useSecurity(), [never, setNever] = useState<string[] | null>(null);
  if (!status || !policy) return <Panel title="Security and gateway"><div className="empty">{error ? <p role="alert">{error}</p> : "Loading…"}</div></Panel>;
  const respond = policy.respond, doors = status.networks.filter((n) => n.mayApprove), banned = status.banned ?? [], macs = never ?? respond?.never ?? [];
  if (!respond) return <Panel title="Security and gateway"><div className="empty">The security service on this server is older than this console. Update the server to use automatic holds.</div></Panel>;
  const close = (id: string, on: boolean) => {
    const name = nameOf(id);
    if (on && !confirm(`Close ${name} to new devices? Devices currently visible in this network’s neighbour table are approved automatically. Any other device gets nothing until someone allows it, including one that is switched off now.`)) return;
    void now((p) => ({ approve: on ? [...(p.approve ?? []), id] : (p.approve ?? []).filter((v) => v !== id) }));
  };
  return <>
    {failed && <p className="notice notice-error" role="alert">{failed}</p>}
    <Panel title="Security" note={status.applying ? "Applying changes…" : undefined}>
      <Act title="Cut off a device that attacks" on={policy.autoIsolate} busy={busy} onToggle={(autoIsolate) => void now(() => ({ autoIsolate }))}
        when="A device talks to malware, scans the decoy, pretends to be the gateway, hands out addresses, attacks this console, guesses casting codes, or goes through several stages of an attack. In blocking mode, two high-confidence alerts showing command and control followed by critical data loss or impact within ten minutes also trigger isolation."
        does="Cuts it off from the internet, every hotel network and this gateway." limit="10 devices an hour, and 3 for the same cause in a day. After that it only reports, because a wrong signature would hit many devices at once."
        state={status.paused ? <span className="status status-degraded">Stepped back on {time(status.paused.at)}. “{status.paused.reason}” was reported but not cut off.</span> : <>{status.isolated.length ? <Link href="/review">{status.isolated.length} cut off now</Link> : "Nothing is cut off now."}{policy.threats === "off" && " Malware isn’t looked for, because threat checks are off."}</>}>
        <div className="form-grid">
          <Pick label="Hotel devices come back" value={respond.hotel} options={[["review", "When someone decides"], ["hour", "After one hour"]]} onChange={(hotel) => void now((p) => ({ respond: { ...p.respond!, hotel: hotel as "review" } }))} />
          <Pick label="Guest devices come back" value={respond.guests} options={[["review", "When someone decides"], ["hour", "After one hour"]]} onChange={(guests) => void now((p) => ({ respond: { ...p.respond!, guests: guests as "review" } }))} />
          <List label="Never cut off" wide mono value={macs} placeholder="02:00:00:aa:bb:cc" hint="Hardware addresses of devices that must keep working whatever happens. Threats from them are still reported." onChange={(v) => setNever(v.map((x) => x.toLowerCase().replace(/-/g, ":")))} />
        </div>
        {never && <div className="cx-actions"><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void now((p) => ({ respond: { ...p.respond!, never } })).then((ok) => ok && setNever(null))}>Save the list</button><button type="button" className="btn" onClick={() => setNever(null)}>Discard</button></div>}
      </Act>
      <Act title="Shut out attackers from the internet" on={policy.visitors === "block"} busy={busy} onToggle={(on) => void now(() => ({ visitors: on ? "block" : "off" }))} off={policy.threats === "off" ? <>Turn on <Link href="/security/threats">threat checks</Link> first. They find the attacks.</> : undefined}
        when="An address on the internet attacks a service you opened with port forwarding." does="Drops everything new from that address: 1 hour, then 6 hours, a day, a week and 30 days if it comes back." limit="Your own connections to that address keep working."
        state={banned.length ? `${banned.length} shut out now.` : "Nobody is shut out now."}>
        {!!banned.length && <Table head={["Address", "Why", "Times", "Until", ""]} empty="">{banned.slice(0, 50).map((b) => <tr key={b.ip} style={{ cursor: "default" }}><td className="mono">{b.ip}</td><td style={{ whiteSpace: "normal" }}>{b.reason}</td><td>{b.times}</td><td>{time(b.until)}</td>
          <td><button type="button" className="btn btn-sm" disabled={busy} aria-label={"Let " + b.ip + " back in"} onClick={() => void act(() => call("/api/security/banned/" + encodeURIComponent(b.ip), "DELETE"))}>Let back in</button></td></tr>)}</Table>}
      </Act>
    </Panel>
    <Panel title="Gateway">
      <section className="rv-act">
        <h3>Approve new devices</h3>
        <dl><div><dt>When</dt><dd>A device without approval for this network tries to join.</dd></div><div><dt>It does</dt><dd>Allows DHCP only. Open Review to grant one hour or ongoing access. Changing the network role or subnet removes access.</dd></div><div><dt>It stops at</dt><dd>Guest Wi-Fi and the management network, which never wait. Someone who copies an approved device’s hardware address gets past this, so keep Wi-Fi passwords and locked ports too.</dd></div></dl>
        {doors.length ? <div>{doors.map((n) => <Tick key={n.id} label={nameOf(n.id)} hint={n.subnet} checked={(policy.approve ?? []).includes(n.id)} onChange={(on) => close(n.id, on)} />)}</div> : <p className="cx-hint">There is no staff, TV or private network to close yet.</p>}
        {!!status.waiting?.length && <p className="rv-state"><Link href="/review">{status.waiting.length} waiting now</Link></p>}
      </section>
      {!!policy.approve?.length && <section className="rv-act">
        <h3>Approved devices</h3>
        <p className="cx-hint">Each approval applies to one network. Revoking it leaves other networks unchanged.</p>
        <Approvals nameOf={nameOf} busy={busy} revoke={id => act(() => call("/api/security/approvals/" + encodeURIComponent(id),"DELETE"))}/>
      </section>}
      <Strangers />
      <Gaps />
      <Speeds />
      <Changes />
    </Panel>
  </>;
}

type Router = { on: boolean; searched: { at: number; networks: number } | null; cases: { state: "found" | "closed"; own: boolean }[]; trusted: number };
function Strangers() {
  const { act, busy, version, said } = useAct(), data = usePoll<Router>("/api/ops/router-care?v=" + version, 30_000), gear = usePoll<View>("/api/dm/equipment", 60_000);
  const allowed = gear?.items.filter((i) => i.closes).length, off = data?.cases.filter((c) => c.state === "closed").length ?? 0, left = (data?.cases.length ?? 0) - off;
  return <><Said said={said} /><Act title="Switch off the socket of a guest’s router" on={data?.on} busy={busy} onToggle={(on) => void act("PUT", "/api/ops/router-care", { on }, on ? "A guest’s router now loses its socket." : "A guest’s router is only reported.")}
    when="Another device hands out addresses on a guest network. Every network is searched every five minutes, also while this is off." does="Finds the switch socket it is plugged into and switches off that one socket. Other rooms keep working. It stays off until someone decides."
    limit="Three sockets on one switch in an hour. Never a socket with a hotel device, another switch or an access point behind it. On hotel networks it only reports."
    state={<>{!data?.searched ? "The last search isn’t known. " : `${data.searched.networks} ${data.searched.networks === 1 ? "network" : "networks"} searched at ${time(data.searched.at)}. `}{off || left ? <Link href="/review">{[off && `${off} switched off`, left && `${left} found`].filter(Boolean).join(", ")}</Link> : "Nothing found."}{allowed === 0 && <> No switch allows it yet. <Link href="/network/equipment">Choose a switch</Link>, then Change.</>}</>}>
    {!!data?.trusted && <p className="cx-hint">{data.trusted} {data.trusted === 1 ? "device is" : "devices are"} known as the hotel’s own. <button type="button" className="btn btn-sm" disabled={busy} onClick={() => confirm("Forget these? They are reported again if they still hand out addresses.") && void act("PUT", "/api/ops/router-care", { on: data.on, forget: true }, "Forgotten.")}>Forget them</button></p>}
  </Act></>;
}

function Gaps() {
  const { act, busy, version, said } = useAct(), data = usePoll<Paths>("/api/ops/path-care?v=" + version, 30_000), gear = usePoll<View>("/api/dm/equipment", 60_000), allowed = gear?.items.filter((i) => i.networks).length;
  return <><Said said={said} /><Act title="Add a guest network that is missing on a switch" on={data?.on} busy={busy} onToggle={(on) => void act("PUT", "/api/ops/path-care", { on }, on ? "A missing guest network is now added." : "A missing network is only reported.")}
    when="A guest network stops at one switch socket, or is missing at one access point that most others have. It must be missing at two readings in a row. Networks are compared every five minutes, also while this is off." does="Adds the network to that one socket and checks that the switch kept it. Then it waits for a person to keep it or take it away."
    limit="Guest networks only, five sockets on one switch in an hour, and three tries for each. It never removes a network, and never creates one on a switch."
    state={<>{!data?.at ? "Not compared yet. " : data.waiting || data.added ? <Link href="/review">{[data.waiting && `${data.waiting} missing`, data.added && `${data.added} added`].filter(Boolean).join(", ")}</Link> : data.networks.some((n) => n.missing.length) ? "Found one, and it is read again before anything happens. " : data.read ? "Nothing is missing. " : "No switch says which networks it carries. "} <Link href="/network/equipment">See the networks</Link>{allowed === 0 && <>. No switch allows it yet: choose one, then Change.</>}</>} /></>;
}

type Tuning = { on: boolean; floorKbps: number; keep: string[]; share: number };
function Speeds() {
  const { act, busy, version, said } = useAct(), data = usePoll<Tuning>("/api/wifi/auto-share?v=" + version, 30_000);
  return <><Said said={said} /><Act title="Tune guest speeds to the internet line" on={data?.on} busy={busy} onToggle={(on) => data && void act("PUT", "/api/wifi/auto-share", { on, floorKbps: data.floorKbps, keep: data.keep }, on ? "Guest speeds now follow the internet lines." : "Guests have their full speeds again.")}
    when="An internet line is over 85% full, or answers far slower than usual while it is busy." does="Lowers guests’ top speeds by a quarter every five minutes until the line answers well, then gives them back." limit="A quarter of each plan, and never below the speed you choose. If the lines can’t be read for 15 minutes, everyone gets the full speed."
    state={<>{data && data.share < 100 ? `Guests get ${data.share}% of their speed now.` : "Everyone has their full speed now."} <Link href="/gateway/limits">See the lines</Link></>} /></>;
}

type Changed = { on: boolean; watch: { until: number; worse: string[]; state: string } | null };
function Changes() {
  const { act, busy, version, said } = useAct(), data = usePoll<Changed>("/api/ops/change-watch?v=" + version, 30_000), w = data?.watch;
  return <><Said said={said} /><Act title="Undo a network change that makes something worse" on={data?.on} busy={busy} onToggle={(on) => void act("PUT", "/api/ops/change-watch", { on }, on ? "A change that makes something worse is now put back." : "A change that makes something worse is only reported.")}
    when="Within half an hour of a network change, a guest network that worked fails its test twice, no internet line works for three minutes, or 30% of the Chromecasts stop answering for five. Every change is watched, also while this is off." does="Puts the settings before the change back, then checks that it helped. If the internet doesn’t come back with them, the change stays."
    limit="Twice a day, and once for the same settings. If someone chooses them again, they stay."
    state={<>{!w ? "No change is being watched." : w.worse.length ? <Link href="/review">A change made something worse.</Link> : `A change is being watched until ${time(w.until)}.`} <Link href="/network/history">See the changes</Link></>} /></>;
}

function SignIn() {
  const { act, busy, version, said } = useAct(), data = usePoll<{ on: boolean; approvers: number }>("/api/auth/browsers?v=" + version, 60_000);
  return <><Said said={said} /><Panel title="Staff sign-in">
    <Act title="Hold a sign-in from a new browser" on={data?.on} busy={busy} onToggle={(on) => void act("PUT", "/api/auth/browsers", { on }, on ? "New browsers now wait for a second administrator." : "New browsers no longer wait.")} off={data && data.approvers < 2 ? <>Add a second administrator under <Link href="/system/users">Users and roles</Link> first. Someone else has to approve.</> : undefined}
      when="Someone enters a correct password in a browser that account never used here." does="Keeps them on a waiting page until another administrator says it is them." limit="30 minutes, then they sign in again. If only one administrator is left, their sign-in isn’t held, so the hotel can’t lock itself out."
      state={<Link href="/review/browsers">See known browsers</Link>} />
  </Panel></>;
}

function Casting() {
  const { act, busy, version, said } = useAct(), data = usePoll<{ on: boolean; cases: { state: string }[] }>("/api/ops/cast-care?v=" + version, 30_000), tests = usePoll<{ on: boolean }>("/api/ops/cast-tests", 60_000);
  const n = (s: string) => data?.cases.filter((c) => c.state === s).length ?? 0;
  return <><Said said={said} /><Panel title="Casting">
    <Act title="Repair a Chromecast that can’t cast" on={data?.on} busy={busy} onToggle={(on) => void act("PUT", "/api/ops/cast-care", { on }, on ? "Failed tests are now repaired where possible." : "Failed tests are only reported.")}
      when="A casting test fails in an empty room." does="Restarts the Chromecast, waits four minutes and tests again. If it still fails, staff get a job and it waits under Review." limit="One attempt per receiver in six hours and three per hotel in ten minutes. Paused during a WAN outage, missing gateway checks or an occupied room."
      state={<>{n("restarting")} being repaired, {n("staff")} waiting for staff.{tests?.on === false && <> Rooms aren’t tested by themselves yet. <Link href="/casting/quality">Choose the hours</Link></>}</>} />
  </Panel></>;
}

function Rooms() {
  const { act, busy, version, said } = useAct(), data = usePoll<{ on: boolean; rooms: { state: string }[] }>("/api/ops/room-ready?v=" + version, 60_000);
  const n = (s: string) => data?.rooms.filter((r) => r.state === s).length ?? 0;
  return <><Said said={said} /><Panel title="Rooms">
    <Act title="Get a room ready when its guest leaves" on={data?.on} busy={busy} onToggle={(on) => void act("PUT", "/api/ops/room-ready", { on }, on ? "Rooms are got ready as soon as a guest leaves." : "Rooms are only checked now.")}
      when="A guest leaves a room." does="Signs out phones and Wi-Fi that are still on, tests casting after five minutes and puts an Android TV back to sleep. What still fails after half an hour becomes a job for staff." limit="Three tests at a time, one for each device after each guest. It leaves the room alone as soon as the next guest arrives."
      state={<Link href="/rooms/ready">{n("ready")} ready, {n("not-ready")} with a problem, {n("unchecked")} not tested</Link>} />
  </Panel></>;
}

type Care = { on: boolean; guard: boolean; held: boolean; unverified?: number; learned: number; sources: number; hidden: { id: string; number: number; name: string }[] };
function Television() {
  const { act, busy, version, said } = useAct(), data = usePoll<Care>("/api/admin/iptv/care?v=" + version, 30_000);
  const set = (change: Partial<Care>, done: string) => data && void act("PUT", "/api/admin/iptv/care", { on: data.on, guard: data.guard, ...change }, done);
  return <><Said said={said} /><Panel title="IPTV">
    <Act title="Take dead channels off the list" on={data?.on} busy={busy} onToggle={(on) => set({ on }, on ? "Dead channels now leave the guest list." : "Every channel is on the guest list.")}
      when="Fresh checks confirm all sources have failed for ten minutes." does="Restores the channel after five minutes of verified reception." limit="Up to 30% of the lineup. The last TV or radio station stays visible."
      state={data?.held ? <span className="status status-degraded">Lineup protected. Check the headend and backup feeds.</span> : data?.unverified ? <span className="status status-degraded">Waiting for fresh checks on {data.unverified} channels</span> : data?.hidden.length ? `Hidden now: ${data.hidden.map((c) => `${c.number} ${c.name}`).join(", ")}` : "Nothing is hidden now."} />
    <Act title="Accept only the hotel’s own TV signal" on={data?.guard} busy={busy} onToggle={(guard) => (!guard || confirm("Turn this on only while every channel shows the right picture. The device sending each channel now is remembered as yours.")) && set({ guard }, guard ? "Learning who sends each channel." : "Any sender is accepted.")}
      when="A second device sends a picture on one of your channels." does="Phones, Samsung and Android TVs keep playing the sender it knows, and you decide about the other one." limit="LG TVs that play the stream directly can’t be protected this way. A sender that forges the headend’s address isn’t noticed."
      state={data && `${data.learned} of ${data.sources} sources have a known sender.`} />
  </Panel></>;
}

/** Review, Automatic actions: everything the platform may do without asking, on one page. */
export default function Automatic() {
  const { can } = useCmsAuth();
  return <>
    {can("network.manage") && <Security />}
    {can("users.manage") && <SignIn />}
    {can("devices.manage") && <><Casting /><Rooms /></>}
    {can("content.manage") && <Television />}
    {can("config.manage") && <Panel title="Your own rules"><div className="empty"><p>For anything else, write “when this happens, do that” under <Link href="/system/automations">Automations</Link>.</p></div></Panel>}
  </>;
}
