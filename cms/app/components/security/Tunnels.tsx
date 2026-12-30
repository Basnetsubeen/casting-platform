"use client";

import { useState } from "react";
import { Copy, Plus } from "lucide-react";
import { api } from "../../lib/api";
import { bytes, lines, nameOf, networksOf, TUNNEL_WHY, usedBy, tunnelSheet, type Tunnel } from "../../lib/gateway";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { GATEWAY, useGateway } from "../gateway/GatewayProvider";
import { Editor, List, Open, Panel, Table, Text, useEditing } from "../gateway/kit";
import { useLiveSecurity } from "./Policies";
import { Access } from "./Vpn";

/** IPsec, for a head office or cloud that has another maker's firewall. */
export default function Tunnels() {
  const { plan, state, update, locked } = useGateway();
  const live = useLiveSecurity(), edit = useEditing<number>();
  const d = plan!, all = d.tunnels ?? [], t = all[edit.key ?? -1];
  const set = (change: (v: Tunnel) => void) => update((x) => change(x.tunnels![edit.key!]));
  const status = (v: Tunnel) => {
    if (!state!.config.tunnels?.some((o) => o.id === v.id && o.key === v.key)) return <span className="muted">Not applied</span>;
    const now = live?.tunnels?.find((o) => o.id === v.id);
    if (!now) return <span className="muted">Not known</span>;
    if (now.up) return <span className="status status-online">Connected</span>;
    return <><span className={"status " + (v.remote || now.reason ? "status-offline" : "")}>{v.remote || now.reason ? "Down" : "Waiting for them"}</span>{now.reason && <small className="cx-hint">{TUNNEL_WHY[now.reason]}</small>}</>;
  };
  const traffic = (v: Tunnel) => { const now = live?.tunnels?.find((o) => o.id === v.id); return now?.up ? "↓ " + bytes(now.rx) + " ↑ " + bytes(now.tx) : "—"; };
  const add = () => edit.add((x) => {
    const used = (x.tunnels ??= []).map((v) => v.id);
    x.tunnels.push({ id: Array.from({ length: 50 }, (_, i) => i + 1).find((i) => !used.includes(i))!, name: "", key: "", networks: [], access: [] });
  }, all.length);
  return <Panel title="IPsec links" note="For a head office, cloud or partner with another maker’s firewall." action={<button type="button" className="btn btn-primary btn-sm" disabled={locked || all.length >= 50} onClick={add}><Plus size={15} /> Add link</button>}>
    <Table head={["Name", "Their address", "Their networks", "Can reach here", "Status", "Traffic"]} empty="No IPsec links.">
      {all.map((v, k) => <tr key={v.id} onClick={() => edit.open(k)}><td><Open onClick={() => edit.open(k)}>{v.name || "New link"}</Open></td><td className="mono">{v.remote ?? "They connect to us"}</td><td className="mono">{v.networks.join(", ") || (v.inside ? "From their router" : "—")}</td>
        <td style={{ whiteSpace: "normal" }}>{v.access.map((id) => nameOf(d, id)).join(", ") || "Nothing yet"}</td><td style={{ whiteSpace: "normal" }}>{status(v)}</td><td>{traffic(v)}</td></tr>)}
    </Table>
    {t && <Editor title={t.name || "New link"} edit={edit} blocked={usedBy(d, "ipsec" + t.id)} onRemove={() => update((x) => { x.tunnels!.splice(edit.key!, 1); if (!x.tunnels!.length) delete x.tunnels; })}>
      <Text label="Name" wide value={t.name} placeholder="Head office" onChange={(v) => set((o) => { o.name = v; })} />
      <Text label="Their address" wide mono value={t.remote ?? ""} placeholder="vpn.example.com" hint="Leave empty when their address changes. They then connect to this hotel, and need an ID." onChange={(v) => set((o) => { if (v.trim()) o.remote = v.trim().toLowerCase(); else delete o.remote; })} />
      <Text label="Their ID" mono value={t.theirId ?? ""} placeholder={t.remote ?? "office.example.com"} hint="Usually their address." onChange={(v) => set((o) => { if (v.trim()) o.theirId = v.trim(); else delete o.theirId; })} />
      <Text label="This hotel’s ID" mono value={t.ourId ?? ""} hint="Leave empty to use this hotel’s address." onChange={(v) => set((o) => { if (v.trim()) o.ourId = v.trim(); else delete o.ourId; })} />
      <List label="Their networks" wide mono value={t.networks} placeholder="172.20.0.0/16" hint={t.inside ? "Leave empty when their router reports them, under Dynamic routing." : undefined} onChange={(v) => set((o) => { o.networks = v; })} />
      <Text label="This hotel’s address on the link" wide mono value={t.inside ?? ""} placeholder="169.254.10.2/30" hint="Only for a route-based link, such as to a cloud. It is needed to run BGP or OSPF over the link." onChange={(v) => set((o) => { if (v.trim()) o.inside = v.trim(); else delete o.inside; })} />
      <Access nets={networksOf(d).filter((n) => n.role !== "HOTSPOT")} value={t.access} onChange={(v) => set((o) => { o.access = v; })} />
      <SharedKey key={t.id} set={!!t.key} onKey={(key) => set((o) => { o.key = key; })} />
      <div className="span-2"><Copied label="Copy settings for the other side" text={tunnelSheet(d, t, lines(d).find((p) => p.staticWan?.address)?.staticWan?.address.split("/")[0] ?? "")} /></div>
    </Editor>}
  </Panel>;
}
function Copied({ label, text }: { label: string; text: string }) {
  const [said, setSaid] = useState("");
  return <><button type="button" className="btn btn-sm" onClick={() => navigator.clipboard.writeText(text).then(() => setSaid("Copied"), () => setSaid("Your browser did not allow copying"))}><Copy size={15} /> {label}</button> <span role="status" className="cx-hint">{said}</span></>;
}
/** The key goes straight to the gateway. The plan only holds its number, so it never shows up in a review or the history. */
export function SharedKey({ set, onKey, path = "/tunnel-key", min = 16, max }: { set: boolean; onKey: (key: string) => void; path?: string; min?: number; max?: number }) {
  const { token } = useCmsAuth();
  const [typed, setTyped] = useState(""), [made, setMade] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const save = async (secret?: string) => {
    setBusy(true); setError("");
    try {
      const got = await api<{ key: string; secret?: string }>(token!, GATEWAY + path, { method: "POST", body: secret ? { secret } : {} });
      onKey(got.key); setMade(got.secret ?? ""); setTyped("");
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <fieldset className="span-2 cx-plain"><legend className="cx-label">Shared key</legend>
    {made ? <><p className="notice">Give this to the other side now. It isn’t shown again.</p><p className="mono cx-key">{made}</p><Copied label="Copy key" text={made} /></>
      : <><p className="cx-hint">{set ? "A key is saved. Enter another one only to replace it." : "Both sides need the same key."}{max && ` It has ${min} to ${max} characters.`}</p>
        <div className="cx-buttons"><input className="input mono" type="password" autoComplete="new-password" aria-label="Key from the other side" placeholder="Key from the other side" maxLength={max} value={typed} onChange={(e) => setTyped(e.target.value)} />
          <button type="button" className="btn btn-sm" disabled={busy || typed.length < min} onClick={() => void save(typed)}>Save key</button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void save()}>Create a strong key</button></div></>}
    {error && <p className="notice notice-error" role="alert">{error}</p>}
  </fieldset>;
}
