"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { networksOf } from "../../lib/gateway";
import { useAct } from "../../hooks/useAct";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { useGateway } from "../gateway/GatewayProvider";
import { Num, Open, Panel, Pick, Table, Text, Tick } from "../gateway/kit";
import Said from "../Said";
import type { Plan } from "./shared";

type Client = { id?: string; name: string; address: string; unsigned: boolean; renew?: boolean };
type Vlans = { guests: number | null; tvs: number | null; allowed: number | null; unknown: number | null };
type Settings = { on: boolean; ssid: string; planId: string | null; tv: boolean; vlans: Vlans; clients: Client[] };
type Answer = { n: number; at: number; mac: string | null; from: string; ok: boolean; why: string; vlan?: number | null; room: string | null; note: string | null };
type Reply = { settings: Settings; status: { listening: boolean; error: string | null; keys: number; answers: Answer[] } | null };

const WHY: Record<string, string> = {
  key: "Used their own Wi-Fi password.", "known-key": "Known from before, with a password that still works.", device: "A device the hotel knows.", unknown: "Not a device the hotel knows. Sent to the network for unknown devices.",
  "wrong-key": "The password matched no code that works now. It may be mistyped, or the guest has checked out.",
  "no-key": "The access point didn’t pass on the password check, and this phone has not joined before. Turn on external keys on the access point.",
  stranger: "Not a device the hotel knows.", "not-listed": "This address isn’t in the list of access points and switches.",
  "bad-secret": "The secret on the access point is not the one shown here. Make a new one and enter it again.",
  unsigned: "The question wasn’t signed. Update the access point, or allow unsigned questions for it.",
  "sign-in": "It asked for a username sign-in (802.1X), which isn’t offered. Use a password network.",
};
const COLUMNS = ["When", "Device", "Asked by", "Answer", "Why"];

/** Guest gateway, Wi-Fi keys and device access: a password for each room, and the right network for each device. */
export default function AccessKeys() {
  const { token } = useCmsAuth(), { act, busy, version, said } = useAct(), { plan } = useGateway();
  const reply = usePoll<Reply>(`/api/wifi/access?v=${version}`, 5000), [draft, setDraft] = useState<Settings | null>(null), [plans, setPlans] = useState<Plan[]>([]);
  const [one, setOne] = useState<{ at: number; client: Client } | null>(null), [secret, setSecret] = useState<{ name: string; text: string } | null>(null);
  useEffect(() => { if (token) api<Plan[]>(token, "/api/wifi/plans").then(setPlans, () => {}); }, [token]);
  const saved = reply?.settings, s = draft ?? saved;
  if (!s || !saved) return <section className="panel"><div className="empty">{reply === null ? "The settings couldn’t be read. Trying again." : "Reading the settings…"}</div></section>;

  const status = reply.status, set = (patch: Partial<Settings>) => setDraft({ ...s, ...patch });
  const vlans: [string, string][] = plan ? networksOf(plan).flatMap((n): [string, string][] => (n.vlan === undefined ? [] : [[String(n.vlan), `${n.name}, VLAN ${n.vlan}`]])) : [];
  const vlan = (label: string, of: keyof Vlans, none: string, hint?: string) => vlans.length
    ? <Pick label={label} value={s.vlans[of] === null ? "" : String(s.vlans[of])} none={none} options={vlans} hint={hint} onChange={(v) => set({ vlans: { ...s.vlans, [of]: v ? Number(v) : null } })} />
    : <Num label={label + " (VLAN)"} min={1} max={4094} value={s.vlans[of] ?? undefined} hint={hint ?? "Leave empty for: " + none.toLowerCase()} onChange={(v) => set({ vlans: { ...s.vlans, [of]: v || null } })} />;
  const save = async (next: Settings, done: string) => {
    const r = await act<{ settings: Settings; secrets: Record<string, string> }>("PUT", "/api/wifi/access", next, done);
    if (!r) return false;
    setDraft(null);
    const [id, text] = Object.entries(r.secrets)[0] ?? [];
    if (id) setSecret({ name: r.settings.clients.find((c) => c.id === id)?.name ?? "", text });
    return true;
  };
  // Access points are saved on their own, so they never carry half-finished edits of the form above.
  const saveClient = async (client: Client | null) => {
    const clients = saved.clients.filter((_, i) => i !== one!.at);
    if (client) clients.splice(one!.at, 0, client);
    if (await save({ ...saved, clients }, client ? "Saved." : "Removed.")) setOne(null);
  };

  return <>
    <Said said={said} />
    {saved.on && status === null && <p className="notice notice-error" role="alert">The gateway isn’t answering, so it is unknown whether phones can join with their own password.</p>}
    {saved.on && status && !status.listening && <p className="notice notice-error" role="alert">Device access isn’t running{status.error ? ": " + status.error : ""}. New phones can’t join with their own password.</p>}
    <Panel title="A Wi-Fi password for each room" note="A guest’s access code becomes their own Wi-Fi password. Their devices go online without a sign-in page, and the password stops working at check-out.">
      <form onSubmit={(e) => { e.preventDefault(); void save(s, "Saved."); }}>
        <fieldset className="cx-plain cx-pad" disabled={busy}><div className="form-grid">
          <Tick label="Answer access points and switches" checked={s.on} onChange={(on) => set({ on })} hint="New codes are made 12 characters long while this is on." />
          <Text label="Wi-Fi name" value={s.ssid} required={s.on} placeholder="Hotel Guest" onChange={(ssid) => set({ ssid })} hint="Exactly as on the access points, with capitals." />
          <Pick label="Plan for a room’s own password" value={s.planId ?? ""} none="Choose a plan" options={plans.filter((p) => p.active).map((p) => [p.id, p.name])} onChange={(v) => set({ planId: v || null })} />
          <Tick label="Show the password on the room’s TV" checked={s.tv} onChange={(tv) => set({ tv })} hint="Under Guest services, with a code to scan. Only while the room is checked in." />
          {vlan("Guests go to", "guests", "The Wi-Fi’s own network", "A code made for one service area goes to that area’s network.")}
          {vlan("TVs and Chromecasts go to", "tvs", "The port’s own network")}
          {vlan("Allowed devices go to", "allowed", "The port’s own network")}
          {vlan("Unknown devices go to", "unknown", "Nowhere, refuse them")}
        </div>
        <div className="cx-actions"><span className="cx-hint cx-grow">{saved.on && status ? `${status.keys.toLocaleString()} passwords work now.` : ""}</span>
          {draft && <button type="button" className="btn" onClick={() => setDraft(null)}>Cancel</button>}
          <button className="btn btn-primary" disabled={!draft}>Save</button></div></fieldset>
      </form>
    </Panel>
    <Panel title="Access points and switches" note={<>Each asks this device before it lets anything in. Choose which networks they are on under <Link href="/network/networks">Networks</Link>.</>}
      action={<button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => setOne({ at: saved.clients.length, client: { name: "", address: "", unsigned: false } })}>Add</button>}>
      <Table head={["Name", "Address", "Last question"]} empty="None yet. Add each access point, or their whole network at once.">
        {saved.clients.map((c, at) => { const last = status?.answers.find((a) => a.from === c.name); return <tr key={c.id} onClick={() => setOne({ at, client: c })}>
          <td><Open onClick={() => setOne({ at, client: c })}>{c.name}</Open></td><td className="mono">{c.address.replace(/\/32$/, "")}</td>
          <td>{last ? new Date(last.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : <span className="muted">None since the last restart</span>}</td></tr>; })}
      </Table>
      <p className="cx-hint cx-pad">On the access point, choose WPA2 with an external key for each user (often called PPSK, iPSK or DPSK) and RADIUS on ports 1812 and 1813. WPA3 doesn’t support this.</p>
    </Panel>
    {saved.on && <Panel title="Latest answers" note="Why a device got in, or didn’t.">
      <Table head={COLUMNS} empty="Nobody has asked since the last restart.">
        {(status?.answers ?? []).slice(0, 100).map((a) => <tr key={a.n} style={{ cursor: "default" }}>
          <td>{new Date(a.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</td>
          <td><span className="mono">{a.mac ?? "Unknown"}</span>{(a.room || a.note) && <small className="cx-hint">{a.room ? "Room " + a.room : a.note}</small>}</td><td>{a.from}</td>
          <td><span className={"status " + (a.ok ? "status-online" : "status-offline")}>{a.ok ? "Let in" : "Refused"}</span>{a.vlan ? <small className="cx-hint">VLAN {a.vlan}</small> : null}</td>
          <td style={{ whiteSpace: "normal" }}>{WHY[a.why] ?? a.why}</td></tr>)}
      </Table>
    </Panel>}
    {one && <Drawer title={one.client.name && one.client.id ? one.client.name : "Add an access point or switch"} onClose={() => setOne(null)}><form onSubmit={(e) => { e.preventDefault(); void saveClient(one.client); }}>
      <div className="form-grid">
        <Text label="Name" wide required value={one.client.name} placeholder="Floor 12 access points" onChange={(name) => setOne({ ...one, client: { ...one.client, name } })} />
        <Text label="Address or network" wide mono required value={one.client.address} placeholder="10.10.40.21 or 10.10.40.0/24" onChange={(address) => setOne({ ...one, client: { ...one.client, address } })} />
        <Tick label="Accept unsigned questions" checked={one.client.unsigned} onChange={(unsigned) => setOne({ ...one, client: { ...one.client, unsigned } })} hint="Only for old equipment that can’t sign them. It makes a forged question easier." />
        {one.client.id && <Tick label="Make a new secret" checked={!!one.client.renew} onChange={(renew) => setOne({ ...one, client: { ...one.client, renew } })} hint="The old one stops working at once." />}
      </div>
      <Said said={said?.ok ? null : said} />
      <div className="cx-actions">{one.client.id && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => confirm(`Remove “${one.client.name}”? Nothing new can join through it.`) && void saveClient(null)}>Remove</button>}
        <span className="cx-grow" /><button type="button" className="btn" onClick={() => setOne(null)}>Cancel</button><button className="btn btn-primary" disabled={busy}>Save</button></div>
    </form></Drawer>}
    {secret && <Drawer title="Secret for this equipment" onClose={() => setSecret(null)}>
      <p>Enter this on “{secret.name}” as the RADIUS shared secret. It is shown only now.</p>
      <p className="mono" style={{ fontSize: 18, overflowWrap: "anywhere", userSelect: "all" }}>{secret.text}</p>
      <div className="cx-actions"><span className="cx-grow" /><button type="button" className="btn" onClick={() => void navigator.clipboard?.writeText(secret.text)}>Copy</button><button type="button" className="btn btn-primary" onClick={() => setSecret(null)}>Done</button></div>
    </Drawer>}
  </>;
}
