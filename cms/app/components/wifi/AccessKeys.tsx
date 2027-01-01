"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { appleProfile } from "../../lib/apple-profile";
import { isSocket, networksOf } from "../../lib/gateway";
import { useAct } from "../../hooks/useAct";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { useGateway } from "../gateway/GatewayProvider";
import { Num, Open, Panel, Pick, Table, Text, Tick } from "../gateway/kit";
import Said from "../Said";
import type { Plan } from "./shared";
import { localTime } from "../../lib/local-time";
import { fromBase64, saveFile } from "../../lib/save-file";
import StaffPhones from "./StaffPhones";

type Client = { id?: string; name: string; address: string; unsigned: boolean; renew?: boolean };
type Account = { id?: string; name: string; vlan: number | null; mac?: string | null; cert?: { until: number } | null; renew?: boolean;
  /** The person who added it with a work account. */
  who?: string };
/** `apple` is missing on an older gateway. */
type Certificate = { name: string; until: number; file: string; apple?: string; password: string };
type Vlans = { guests: number | null; tvs: number | null; allowed: number | null; unknown: number | null };
type Settings = { on: boolean; ssid: string; planId: string | null; tv: boolean; vlans: Vlans; clients: Client[]; accounts: Account[]; passpoint?: string | null };
type Answer = { n: number; at: number; mac: string | null; from: string; ok: boolean; why: string; vlan?: number | null; room: string | null; note: string | null; account: string | null };
type SignIn = { on: boolean; up: boolean; error: string | null; server: string; ca: string | null; print: string | null };
type Reply = { settings: Settings; status: { listening: boolean; error: string | null; keys: number; answers: Answer[]; signIn: SignIn | null } | null };

const WHY: Record<string, string> = {
  key: "Used their own Wi-Fi password.", "known-key": "Known from before, with a password that still works.", device: "A device the hotel knows.", unknown: "Not a device the hotel knows. Sent to the network for unknown devices.",
  "wrong-key": "The password matched no code that works now. It may be mistyped, or the guest has checked out.",
  "own-key": "Used its own Wi-Fi password.",
  "no-key": "The access point asked before the password was checked, and this device is new. WPA3 always does that: let it join once over WPA2 with the same Wi-Fi name, or enter its MAC address below. If this is WPA2, turn on external keys on the access point.",
  stranger: "Not a device the hotel knows.", "not-listed": "This address isn’t in the list of access points and switches.",
  "bad-secret": "The secret on the access point is not the one shown here. Make a new one and enter it again.",
  unsigned: "The question wasn’t signed. Update the access point, or allow unsigned questions for it.",
  "sign-in": "It asked to sign in with a name, and no names are set up here.",
  account: "Signed in with its own name and password.", certificate: "Signed in with its own certificate.", passpoint: "Joined by itself with Passpoint.",
  "wrong-account": "The name, password or certificate is wrong, was replaced, or was taken off the list.",
};
const COLUMNS = ["When", "Device", "Asked by", "Answer", "Why"];

const day = (at: number) => new Date(at).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });

/** Guest gateway, Wi-Fi keys and device access: a password for each room, and the right network for each device. */
export default function AccessKeys() {
  const { token } = useCmsAuth(), { act, busy, version, said } = useAct(), { plan } = useGateway();
  const reply = usePoll<Reply>(`/api/wifi/access?v=${version}`, 5000), [draft, setDraft] = useState<Settings | null>(null), [plans, setPlans] = useState<Plan[]>([]);
  const [one, setOne] = useState<{ at: number; client: Client } | null>(null), [secret, setSecret] = useState<{ name: string; text: string; account?: boolean } | null>(null);
  const [fresh, setFresh] = useState<Certificate | null>(null), [network, setNetwork] = useState("");
  const [who, setWho] = useState<{ at: number; account: Account } | null>(null);
  useEffect(() => { if (token) api<Plan[]>(token, "/api/wifi/plans").then(setPlans, () => {}); }, [token]);
  const saved = reply?.settings, s = draft ?? saved;
  if (!s || !saved) return <section className="panel"><div className="empty">{reply === null ? "The settings couldn’t be read. Trying again." : "Reading the settings…"}</div></section>;

  const status = reply.status, set = (patch: Partial<Settings>) => setDraft({ ...s, ...patch });
  const vlans: [string, string][] = plan ? networksOf(plan).filter(isSocket).flatMap((n): [string, string][] => (n.vlan === undefined ? [] : [[String(n.vlan), `${n.name}, VLAN ${n.vlan}`]])) : [];
  const vlan = (label: string, of: keyof Vlans, none: string, hint?: string) => vlans.length
    ? <Pick label={label} value={s.vlans[of] === null ? "" : String(s.vlans[of])} none={none} options={vlans} hint={hint} onChange={(v) => set({ vlans: { ...s.vlans, [of]: v ? Number(v) : null } })} />
    : <Num label={label + " (VLAN)"} min={1} max={4094} value={s.vlans[of] ?? undefined} hint={hint ?? "Leave empty for: " + none.toLowerCase()} onChange={(v) => set({ vlans: { ...s.vlans, [of]: v || null } })} />;
  // Without `accounts` the hotel keeps its list, so phones that staff add meanwhile stay.
  const save = async (next: Omit<Settings, "accounts"> & { accounts?: Account[] }, done: string) => {
    const r = await act<{ settings: Settings; secrets: Record<string, string> }>("PUT", "/api/wifi/access", next, done);
    if (!r) return false;
    setDraft(null);
    const [id, text] = Object.entries(r.secrets)[0] ?? [];
    const account = r.settings.accounts.find((a) => a.id === id);
    if (id) setSecret({ name: account?.name ?? r.settings.clients.find((c) => c.id === id)?.name ?? "", text, account: !!account });
    return true;
  };
  // Access points are saved on their own, so they never carry half-finished edits of the form above.
  const saveClient = async (client: Client | null) => {
    const clients = saved.clients.filter((_, i) => i !== one!.at);
    if (client) clients.splice(one!.at, 0, client);
    if (await save({ ...saved, clients, accounts: undefined }, client ? "Saved." : "Removed.")) setOne(null);
  };

  const saveAccount = async (account: Account | null) => {
    const accounts = saved.accounts.filter((a) => !a.id || a.id !== who!.account.id);
    if (account) accounts.splice(who!.at, 0, account);
    if (await save({ ...saved, accounts }, account ? "Saved." : "Removed. It is out within an hour.")) setWho(null);
  };
  const signIn = status?.signIn;
  const certify = async (a: Account) => {
    if (a.cert && !confirm(`Make a new certificate for “${a.name}”? The one it has now stops working within an hour.`)) return;
    const made = await act<Certificate>("POST", `/api/wifi/access/accounts/${a.id}/certificate`, undefined, "Made.");
    if (made) { setWho(null); setFresh(made); }
  };

  return <>
    <Said said={said} />
    {saved.on && status === null && <p className="notice notice-error" role="alert">The gateway isn’t answering, so it is unknown whether phones can join with their own password.</p>}
    {saved.on && status && !status.listening && <p className="notice notice-error" role="alert">Device access isn’t running{status.error ? ": " + status.error : ""}. New phones can’t join with their own password.</p>}
    <Panel title="A Wi-Fi password for each room" note="A guest’s access code becomes their own Wi-Fi password. Their devices go online without a sign-in page, and the password stops working at check-out.">
      <form onSubmit={(e) => { e.preventDefault(); void save({ ...s, accounts: undefined }, "Saved."); }}>
        <fieldset className="cx-plain cx-pad" disabled={busy}><div className="form-grid">
          <Tick label="Answer access points and switches" checked={s.on} onChange={(on) => set({ on })} hint="New codes are made 12 characters long while this is on." />
          <Text label="Wi-Fi name" value={s.ssid} required={s.on} placeholder="Hotel Guest" onChange={(ssid) => set({ ssid })} hint="Exactly as on the access points, with capitals." />
          <Pick label="Plan for a room’s own password" value={s.planId ?? ""} none="Choose a plan" options={plans.filter((p) => p.active).map((p) => [p.id, p.name])} onChange={(v) => set({ planId: v || null })} />
          <Tick label="Show the password on the room’s TV" checked={s.tv} onChange={(tv) => set({ tv })} hint="Under Guest services, with a code to scan. Only while the room is checked in." />
          {vlan("Guests go to", "guests", "The Wi-Fi’s own network", "A code made for one service area goes to that area’s network.")}
          {vlan("TVs and Chromecasts go to", "tvs", "The port’s own network")}
          {vlan("Allowed devices go to", "allowed", "The port’s own network")}
          {vlan("Unknown devices go to", "unknown", "Nowhere, refuse them")}
          <Text label="Domain for Passpoint" value={s.passpoint ?? ""} placeholder="wifi.hotel.com" onChange={(v) => set({ passpoint: v.trim() || null })} hint="Phones then join by themselves, encrypted, once the guest taps a button on the sign-in page. Use a domain the hotel owns. Leave empty to turn it off." />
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
          <td>{last ? localTime(last.at) : <span className="muted">None since the last restart</span>}</td></tr>; })}
      </Table>
      <p className="cx-hint cx-pad">On the access point, choose WPA2 with an external key for each user (often called PPSK, iPSK or DPSK) and RADIUS on ports 1812 and 1813.</p>
      {saved.passpoint && <p className="cx-hint cx-pad">For Passpoint, make one more Wi-Fi on the access points: WPA2 or WPA3 Enterprise with this device as its RADIUS, and Hotspot 2.0 on. Enter <span className="mono">{saved.passpoint}</span> as the domain name and as the NAI realm, with EAP-TTLS and MSCHAPv2.</p>}
      <p className="cx-hint cx-pad">WPA3 asks for the password before a device has shown anything, so it works for devices the hotel already knows: those that joined once over WPA2 under the same Wi-Fi name, and those with a MAC address below. Keep WPA2 on 2.4 GHz and use WPA3 on 5 GHz. Many access points can’t do this on 6 GHz. The access point has to take WPA3 passwords from RADIUS; check its manual.</p>
    </Panel>
    <Panel title="Devices that sign in with a name" note="For tills, office computers and staff phones. Each has a name and password of its own (802.1X), so losing one never means changing the Wi-Fi password for all. With a MAC address, the same password is also its own Wi-Fi password, for printers and other devices that can’t sign in with a name."
      action={<button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => setWho({ at: saved.accounts.length, account: { name: "", vlan: null } })}>Add</button>}>
      {saved.accounts.length > 0 && !saved.on && <p className="notice cx-pad">These can’t sign in yet. Turn on “Answer access points and switches” above.</p>}
      {signIn?.on && !signIn.up && <p className="notice notice-error cx-pad" role="alert">{signIn.error ?? "The sign-in is starting."}</p>}
      <Table head={["Name", "Signs in with", "Network", "Last sign-in"]} empty="None yet. Add one for each device or person.">
        {saved.accounts.map((a, at) => { const last = status?.answers.find((x) => x.account === a.id); return <tr key={a.id} onClick={() => setWho({ at, account: a })}>
          <td><Open onClick={() => setWho({ at, account: a })}>{a.name}</Open>{a.mac && <small className="cx-hint mono">{a.mac}</small>}{a.who && <small className="cx-hint">{a.who}</small>}</td><td>{!a.cert ? "Password" : a.cert.until < Date.now() ? <span className="status status-offline">Certificate ended {day(a.cert.until)}</span> : "Certificate until " + day(a.cert.until)}</td><td>{a.vlan === null ? "The Wi-Fi’s or port’s own" : vlans.find(([id]) => id === String(a.vlan))?.[1] ?? "VLAN " + a.vlan}</td>
          <td>{last ? localTime(last.at) : <span className="muted">None since the last restart</span>}</td></tr>; })}
      </Table>
      <div className="cx-hint cx-pad">
        <p>On the access point, make a WPA2 or WPA3 Enterprise network, or turn on 802.1X on the switch port. On the device, choose PEAP with MSCHAPv2, or TLS if it has a certificate of its own.</p>
        <p>A certificate can’t be guessed, shared or typed into a fake page. Open a device above to make one.</p>
        {signIn?.ca && <><p>Install the hotel’s certificate on each device and enter <span className="mono">{signIn.server}</span> as the server name or domain. A device that skips this can be tricked into giving its password to a fake access point.</p>
          <p style={{ overflowWrap: "anywhere" }}>Fingerprint (SHA-256): <span className="mono">{signIn.print}</span></p>
          <button type="button" className="btn btn-sm" onClick={() => saveFile("hotel-sign-in.crt", signIn.ca!, "application/x-x509-ca-cert")}>Download the hotel’s certificate</button></>}
      </div>
    </Panel>
    <StaffPhones vlans={vlans} ready={saved.on} />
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
    {who && <Drawer title={who.account.id ? who.account.name : "Add a device or person"} onClose={() => setWho(null)}><form onSubmit={(e) => { e.preventDefault(); void saveAccount(who.account); }}>
      <div className="form-grid">
        <Text label="Sign-in name" wide required value={who.account.name} placeholder="till-restaurant" hint="Letters, numbers, dots and dashes." onChange={(name) => setWho({ ...who, account: { ...who.account, name } })} />
        {vlans.length ? <Pick label="Network" value={who.account.vlan === null ? "" : String(who.account.vlan)} none="The Wi-Fi’s or port’s own network" options={vlans} onChange={(v) => setWho({ ...who, account: { ...who.account, vlan: v ? Number(v) : null } })} />
          : <Num label="Network (VLAN)" min={1} max={4094} value={who.account.vlan ?? undefined} hint="Leave empty for the Wi-Fi’s or port’s own network" onChange={(v) => setWho({ ...who, account: { ...who.account, vlan: v || null } })} />}
        <Text label="MAC address" wide mono value={who.account.mac ?? ""} placeholder="02:00:00:00:00:41" hint="Optional. Lets this one device use the password as its own Wi-Fi password, with WPA2 or WPA3. Turn off private addresses on the device first." onChange={(mac) => setWho({ ...who, account: { ...who.account, mac: mac || null } })} />
        {who.account.who && <p className="cx-hint span-2">Added by {who.account.who} with a work account. They renew it by signing in again.</p>}
        {who.account.id && !who.account.who && <Tick label="Make a new password" checked={!!who.account.renew} onChange={(renew) => setWho({ ...who, account: { ...who.account, renew } })} hint="The old one works for an hour at most." />}
        {who.account.id && !who.account.who && <div className="span-2"><button type="button" className="btn btn-sm" disabled={busy || !saved.on} onClick={() => void certify(who.account)}>{who.account.cert ? "Make a new certificate" : "Use a certificate instead"}</button>
          {who.account.cert && <> <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void saveAccount({ ...who.account, cert: null })}>Go back to the password</button></>}
          <small className="cx-hint">{who.account.cert ? `It has one until ${day(who.account.cert.until)}. Its password doesn’t sign it in.` : saved.on ? "For two years. Its password then no longer signs it in." : "Turn on “Answer access points and switches” first."}</small></div>}
      </div>
      <Said said={said?.ok ? null : said} />
      <div className="cx-actions">{who.account.id && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => confirm(`Remove “${who.account.name}”? It is out within an hour.`) && void saveAccount(null)}>Remove</button>}
        <span className="cx-grow" /><button type="button" className="btn" onClick={() => setWho(null)}>Cancel</button><button className="btn btn-primary" disabled={busy}>Save</button></div>
    </form></Drawer>}
    {fresh && <Drawer title={"Certificate for " + fresh.name} onClose={() => setFresh(null)}>
      <p>Install a file from here on the device, then choose TLS for the Wi-Fi or wired sign-in. It asks for this password once. Both are shown only now, and the gateway keeps no copy.</p>
      <p className="mono" style={{ fontSize: 18, overflowWrap: "anywhere", userSelect: "all" }}>{fresh.password}</p>
      <p className="cx-hint">It works until {day(fresh.until)}. You are reminded a month before. Don’t send the file and its password in the same message.</p>
      {fresh.apple && signIn?.ca && <>
        <p><strong>iPhone, iPad or Mac</strong></p>
        <Text label="Enterprise Wi-Fi name (optional)" value={network} hint="As it is on the access points. The device then joins it by itself." onChange={setNetwork} />
        <p className="cx-hint">One file installs the device’s certificate and trust in the hotel’s, and asks for the password above. The device shows it as unsigned.</p>
        <div className="cx-actions"><button type="button" className="btn" onClick={() => saveFile(fresh.name + ".mobileconfig", appleProfile({ name: fresh.name, apple: fresh.apple! }, signIn.ca!, signIn.server, network.trim()), "application/x-apple-aspen-config")}>Download the Apple setup file</button></div>
        <p><strong>Windows, Android and others</strong></p>
      </>}
      <div className="cx-actions"><span className="cx-grow" /><button type="button" className="btn" onClick={() => void navigator.clipboard?.writeText(fresh.password)}>Copy the password</button>
        <button type="button" className="btn" onClick={() => setFresh(null)}>Done</button>
        <button type="button" className="btn btn-primary" onClick={() => saveFile(fresh.name + ".p12", fromBase64(fresh.file), "application/x-pkcs12")}>Download the certificate</button></div>
    </Drawer>}
    {secret && <Drawer title={secret.account ? "Password for this device" : "Secret for this equipment"} onClose={() => setSecret(null)}>
      <p>{secret.account ? <>Sign in as “{secret.name}” with this password. If you entered its MAC address, it is also the device’s own password for “{saved.ssid}”.</> : <>Enter this on “{secret.name}” as the RADIUS shared secret.</>} It is shown only now.</p>
      <p className="mono" style={{ fontSize: 18, overflowWrap: "anywhere", userSelect: "all" }}>{secret.text}</p>
      <div className="cx-actions"><span className="cx-grow" /><button type="button" className="btn" onClick={() => void navigator.clipboard?.writeText(secret.text)}>Copy</button><button type="button" className="btn btn-primary" onClick={() => setSecret(null)}>Done</button></div>
    </Drawer>}
  </>;
}
