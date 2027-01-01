import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { useAct } from "../../hooks/useAct";
import { usePoll } from "../console/bits";
import { List, Num, Panel, Pick, Text, Tick } from "../gateway/kit";
import Said from "../Said";

type Provider = { id: string; label: string; discovery: string; clientId: string };
type Settings = { on: boolean; provider: string; domains: string[]; people: string[]; vlan: number | null; ssid: string; perPerson: number; days: number };
type Reply = { settings: (Settings & { checks: Provider }) | null; hub?: { link: string | null; providers: Provider[] } | null };

/** Staff add their own phone with the company's account. Settled at the hotel, so nobody at the hub can let themselves in. */
export default function StaffPhones({ vlans, ready }: { vlans: [string, string][]; ready: boolean }) {
  const { act, busy, version, said } = useAct(), reply = usePoll<Reply>(`/api/wifi/access/staff?v=${version}`, 60_000), [draft, setDraft] = useState<Settings | null>(null);
  const hub = reply?.hub, known = [...new Map([...(reply?.settings ? [reply.settings.checks] : []), ...(hub?.providers ?? [])].map((p) => [p.id, p])).values()];
  const note = "They sign in with their Microsoft or Google work account, and the phone gets a certificate of its own. Nobody types or shares a Wi-Fi password.";
  if (!reply) return <Panel title="Staff add their own phones" note={note}><div className="empty">{reply === null ? "The settings couldn’t be read. Trying again." : "Reading the settings…"}</div></Panel>;
  const s: Settings = draft ?? reply.settings ?? { on: false, provider: known[0]?.id ?? "", domains: [], people: [], vlan: null, ssid: "", perPerson: 2, days: 90 };
  const set = (patch: Partial<Settings>) => setDraft({ ...s, ...patch }), checks = known.find((p) => p.id === s.provider);
  const save = async () => {
    const { on, provider, domains, people, vlan, ssid, perPerson, days } = s;
    if (await act("PUT", "/api/wifi/access/staff", { on, provider, domains, people, vlan, ssid, perPerson, days }, on ? "Saved. Staff can add their phones now." : "Saved. Nobody can add a phone this way.")) setDraft(null);
  };
  return <Panel title="Staff add their own phones" note={note}>
    <Said said={said} />
    {hub === null && <p className="notice cx-pad">This needs the central hub, because Microsoft and Google only answer one fixed address. Connect this hotel to it and allow changes from it (FLEET_REMOTE_ENABLED=1).</p>}
    {hub === undefined && <p className="notice notice-error cx-pad" role="alert">The hub isn’t answering. Staff can’t add phones until it does. Phones already added keep working.</p>}
    {hub && !known.length && <p className="notice cx-pad">No work accounts are set up at the hub yet. See “Sign in with Microsoft or Google” in the hub’s guide.</p>}
    {known.length > 0 && <form onSubmit={(e) => { e.preventDefault(); void save(); }}><fieldset className="cx-plain cx-pad" disabled={busy}>
      {!ready && <p className="notice">These phones can’t sign in yet. Turn on “Answer access points and switches” above.</p>}
      <div className="form-grid">
        <Tick label="Let staff add their own phones" checked={s.on} onChange={(on) => set({ on })} hint="Turning it off keeps the phones already added. Remove those in the list above." />
        <Pick label="Work account" value={s.provider} options={known.map((p) => [p.id, p.label])} onChange={(provider) => set({ provider })} hint={checks && <>Checked against <span className="mono" style={{ overflowWrap: "anywhere" }}>{checks.discovery.replace(/\/\.well-known.*$/, "")}</span>. Make sure this is your company.</>} />
        <List label="Addresses end in" value={s.domains} placeholder="hotel.com" onChange={(domains) => set({ domains })} hint="The part after the @, with commas between them. Visitors in your company’s directory stay out." />
        <List label="Only these people" wide value={s.people} placeholder="Everyone with such an address" onChange={(people) => set({ people })} hint="Work addresses with commas between them. Leave empty for everyone." />
        {vlans.length ? <Pick label="They go to" value={s.vlan === null ? "" : String(s.vlan)} none="The Wi-Fi’s own network" options={vlans} onChange={(v) => set({ vlan: v ? Number(v) : null })} />
          : <Num label="They go to (VLAN)" min={1} max={4094} value={s.vlan ?? undefined} hint="Leave empty for the Wi-Fi’s own network" onChange={(v) => set({ vlan: v || null })} />}
        <Text label="Name of the staff Wi-Fi" value={s.ssid} placeholder="Hotel Staff" onChange={(ssid) => set({ ssid })} hint="WPA2 or WPA3 Enterprise, exactly as on the access points." />
        <Num label="Phones for each person" min={1} max={10} value={s.perPerson} onChange={(perPerson) => set({ perPerson })} />
        <Num label="Days until they sign in again" min={1} max={365} value={s.days} onChange={(days) => set({ days })} hint="Someone who leaves the company is out after this at the latest, or within an hour of you removing their phones." />
      </div>
      <div className="cx-actions"><span className="cx-grow" />{draft && <button type="button" className="btn" onClick={() => setDraft(null)}>Cancel</button>}<button className="btn btn-primary" disabled={!draft}>Save</button></div>
    </fieldset></form>}
    {reply.settings?.on && hub?.link && <div className="cx-pad"><div className="cx-qr"><QRCodeSVG value={hub.link} size={168} marginSize={2} title="Link for staff" /></div><p>Put this up where staff see it, or send the link. It opens over mobile data or guest Wi-Fi.</p><p className="mono" style={{ overflowWrap: "anywhere", userSelect: "all" }}>{hub.link}</p></div>}
  </Panel>;
}
