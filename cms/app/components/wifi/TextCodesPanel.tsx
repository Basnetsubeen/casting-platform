"use client";

import { useCallback, useEffect, useState } from "react";
import { useAct } from "../../hooks/useAct";
import { api } from "../../lib/api";
import Said from "../Said";
import { Num, Panel, Pick, Text, Tick } from "../gateway/kit";
import SaveDrawer from "./SaveDrawer";
import { when } from "./shared";

type Settings = { on: boolean; account: string; key: string; from: string; countries: string[]; perDay: number };
type State = { settings: Settings | null; hasSecret: boolean; ready: boolean; today: number; problem: { at: string; text: string; code: number | null } | null; countries: { iso: string; dial: string }[] };
const NEW: Settings = { on: true, account: "", key: "", from: "", countries: [], perDay: 200 };
const names = new Intl.DisplayNames(undefined, { type: "region" }), named = (iso: string) => names.of(iso) ?? iso;

/** Guest gateway → Service areas: the hotel's own account for the texts that sign guests in. */
export default function TextCodesPanel({ token, onSaved }: { token: string; onSaved: () => Promise<void> }) {
  const [now, setNow] = useState<State | null>(null), [error, setError] = useState(""), [open, setOpen] = useState(false), [number, setNumber] = useState(""), { act, busy, said } = useAct();
  const load = useCallback(() => api<State>(token, "/api/wifi/texts").then((s) => { setNow(s); setError(""); }, (e: Error) => setError(e.message)), [token]);
  useEffect(() => { void load(); }, [load]);
  const s = now?.settings;
  return <>
    <Panel id="texts" title="Codes by text message" note="Guests type their mobile number and get a code. Good for lobbies, restaurants and events, where nobody has a room. The hotel’s own Twilio account sends the texts and pays for them."
      action={now && <button type="button" className={"btn btn-sm" + (s ? "" : " btn-primary")} onClick={() => setOpen(true)}>{s ? "Change" : "Set up"}</button>}>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {now?.problem && <p className="notice notice-error" role="alert">{when(now.problem.at)}: {now.problem.text} {now.problem.code && <a href={"https://www.twilio.com/docs/api/errors/" + now.problem.code} target="_blank" rel="noopener noreferrer">What this means</a>}</p>}
      {!now ? !error && <div className="empty">Loading…</div> : !s ? <div className="empty">Not set up. Once it is, tick “Code by text message” in a service area.</div> : <>
        <div className="cx-pad"><dl className="facts"><dt>Now</dt><dd><span className={"status " + (now.ready ? "status-online" : "status-offline")}>{now.ready ? "On" : "Off"}</span></dd><dt>Sent today</dt><dd>{now.today} of {s.perDay} at most</dd><dt>Sent from</dt><dd className="mono">{s.from}</dd><dt>Countries</dt><dd>{s.countries.map(named).join(", ")}</dd></dl></div>
        <Said said={said} />
        <form className="cx-pad cx-line" onSubmit={(e) => { e.preventDefault(); void act("POST", "/api/wifi/texts/test", { number }, "Sent. It should arrive within a minute.").then(load); }}>
          <Text label="Try it on your own phone" value={number} placeholder="+61 400 000 000" mono onChange={setNumber} /><button className="btn" disabled={busy || !number.trim()}>{busy ? "Sending…" : "Send a test"}</button>
        </form></>}
    </Panel>
    {open && now && <Form token={token} now={now} onClose={() => setOpen(false)} onSaved={async () => { await load(); await onSaved(); }} />}
  </>;
}

function Form({ token, now, onClose, onSaved }: { token: string; now: State; onClose: () => void; onSaved: () => Promise<void> }) {
  const [f, setF] = useState(now.settings ?? NEW), [secret, setSecret] = useState(""), set = (patch: Partial<Settings>) => setF((v) => ({ ...v, ...patch }));
  const rest = now.countries.filter((c) => !f.countries.includes(c.iso)).map((c): [string, string] => [c.iso, `${named(c.iso)} +${c.dial}`]).sort((a, b) => a[1].localeCompare(b[1]));
  return <SaveDrawer title="Codes by text message" onClose={onClose} save={async () => { await api(token, "/api/wifi/texts", { method: "PUT", body: { ...f, ...(secret.trim() && { secret: secret.trim() }) } }); await onSaved(); }}>
    <div className="form-grid">
      <Tick label="Send texts" checked={f.on} onChange={(on) => set({ on })} hint="Off hides this way to sign in from every guest." />
      <Text label="Account SID" mono required value={f.account} placeholder="AC…" onChange={(account) => set({ account: account.trim() })} hint="On the first page of the Twilio console." />
      <Text label="Send from" mono required value={f.from} placeholder="+61 400 000 000" onChange={(from) => set({ from: from.startsWith("+") ? from.replace(/\s/g, "") : from })} hint="A Twilio number, a name of up to 11 letters, or a messaging service (MG…). Some countries don’t allow names." />
      <Text label="API key SID" mono required value={f.key} placeholder="SK…" onChange={(key) => set({ key: key.trim() })} hint="Make a key for this hotel alone, so it can be cancelled alone." />
      <label className="field"><span>API key secret</span><input className="input mono" type="password" autoComplete="new-password" value={secret} required={!now.hasSecret} maxLength={128} placeholder={now.hasSecret ? "Unchanged" : ""} onChange={(e) => setSecret(e.target.value)} /><small className="cx-hint">It isn’t shown again.</small></label>
      <fieldset className="cx-sub cx-plain span-2"><legend className="cx-subhead">Countries guests’ phones may be from</legend>
        {f.countries.map((c) => <div key={c} className="cx-row"><span className="cx-grow">{named(c)}</span><button type="button" className="btn btn-sm" aria-label={"Remove " + named(c)} onClick={() => set({ countries: f.countries.filter((v) => v !== c) })}>Remove</button></div>)}
        <Pick label="Add a country" value="" none="Choose" options={rest} onChange={(c) => { if (c) set({ countries: [...f.countries, c] }); }} hint="Guests see the first one first. Choose only what you need: criminals earn money from texts to expensive countries. Switch the others off in Twilio too." />
      </fieldset>
      <Num label="Texts a day, at most" min={1} max={5000} value={f.perDay} onChange={(perDay) => set({ perDay })} hint="Each phone and each number gets three an hour." />
    </div>
  </SaveDrawer>;
}
