"use client";

import { useState } from "react";
import { countryName } from "../../lib/countries";
import { Panel, Text } from "../gateway/kit";
import CountryPicker from "./CountryPicker";
import s from "../security.module.css";
import { Check, Choice, Frame, time, useSecurity } from "./useSecurity";

const NONE = { search: false, youtube: "off" } as const;

/** Security, Countries and search: what is stopped before anything is inspected. */
export default function Boundaries() {
  const use = useSecurity(), [picking, setPicking] = useState(false);
  return <Frame use={use}>{({ status, policy, edit, nameOf }) => {
    const mine = policy.countries ?? [], theirs = (status.standard?.countries ?? []).filter((c) => !mine.includes(c)), safe = policy.safeSearch ?? NONE, asked = status.standard?.safeSearch ?? NONE;
    const guests = status.networks.some((n) => n.role === "HOTSPOT"), stopped = status.countries?.stopped, on = mine.length + theirs.length > 0;
    if (!status.countries) return <section className="panel"><div className="empty">Update this appliance to block countries and lock search.</div></section>;
    return <>
      <Panel title="Blocked countries" note="Stops connections in both directions, on every network." action={<button type="button" className="btn btn-sm" onClick={() => setPicking(true)}>Choose countries</button>}>
        <div className={s.body}>
          <p className="cx-chips">{mine.length ? mine.map((c) => <span key={c}>{countryName(c)}</span>) : <span className="muted" data-plain>None chosen here.</span>}</p>
          {theirs.length > 0 && <p className="cx-chips"><strong>Also from head office:</strong>{theirs.map((c) => <span key={c} data-from>{countryName(c)}</span>)}</p>}
          {status.countries.error && <p className="notice notice-error" role="alert">{status.countries.error}</p>}
          {on && !status.countries.error && <p className="cx-hint">{status.countries.updated ? `Stopped in the last 7 days: ${stopped!.in.toLocaleString()} from outside, ${stopped!.out.toLocaleString()} from here. Address list updated ${time(status.countries.updated)}.` : "Fetching the address list. Nothing is blocked by country yet."}</p>}
          <p className="cx-hint">An address counts for the country it is registered in. Someone using a VPN appears wherever the VPN is.</p>
        </div>
      </Panel>
      <Panel title="Safe search for guests" note="Leaves adult results out of search and YouTube on guest networks, whatever a guest chooses on the site.">
        <div className={s.body}>
          {!guests && <p className="cx-hint">There is no guest network yet.</p>}
          <Check label="Lock Google, Bing and DuckDuckGo to safe results" checked={safe.search || asked.search} disabled={asked.search} hint={asked.search ? "Head office asks for this." : undefined} onChange={(search) => edit({ safeSearch: { ...safe, search } })} />
          <Choice label="YouTube" value={safe.youtube} options={[["off", "Everything"], ["moderate", "Moderate"], ["strict", "Strict"]]} onChange={(youtube) => edit({ safeSearch: { ...safe, youtube } })} />
          {asked.youtube !== "off" && <p className="cx-hint">Head office asks for at least {asked.youtube}.</p>}
          {status.safeSearch!.on && status.safeSearch!.missing.length > 0 && <p className="notice notice-error" role="alert">Not locked yet, because the gateway couldn’t look up {status.safeSearch!.missing.join(", ")}. It tries again every hour.</p>}
          <p className="cx-hint">Guest devices must use this network’s DNS while this is on. To stop apps that hide their lookups, also block Hidden DNS and VPN apps under Apps and websites.</p>
        </div>
      </Panel>
      <Panel title="Decoy addresses" note="An address nothing uses. A device that calls it is looking around the network, so it is reported under Threat protection.">
        <div className={s.body}><div className="form-grid">{status.networks.map((n) => <Text key={n.id} label={nameOf(n.id)} mono value={policy.decoys?.[n.id] ?? ""} placeholder="No decoy" hint={"Free address in " + n.subnet}
          onChange={(v) => { const { [n.id]: _, ...rest } = policy.decoys ?? {}; edit({ decoys: v.trim() ? { ...rest, [n.id]: v.trim() } : rest }); }} />)}</div>
          <p className="cx-hint">{policy.autoIsolate ? "A device that tries several ports there is cut off and waits under Review." : "Turn on “Cut off a device that attacks” under Review, Automatic actions to stop a device that tries several ports there."}</p></div>
      </Panel>
      {picking && <CountryPicker value={mine} close={() => setPicking(false)} done={(countries) => { edit({ countries }); setPicking(false); }} />}
    </>;
  }}</Frame>;
}
