"use client";

import { useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { useAct } from "../../hooks/useAct";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { Panel, Pick, Table, Text, Tick } from "../gateway/kit";
import Said from "../Said";
import { when } from "../wifi/shared";

type State = { on: boolean; host: string | null; bills: "us" | "till"; uncoded: number; fault: { why: string; waiting: number } | null; last: number | null };

/** Rooms and devices → Room orders: hands every new order to the hotel's till. */
export default function Till() {
  const { act, busy, version, said } = useAct(), { can, token } = useCmsAuth(), edit = can("config.manage");
  const [turn, setTurn] = useState(0), data = usePoll<State>("/api/ops/till?v=" + version + "." + turn, 10_000);
  const [form, setForm] = useState<{ on: boolean; address: string; bills: State["bills"]; newSecret: boolean } | null>(null), [secret, setSecret] = useState<string | null>(null), [error, setError] = useState(""), [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true); setError("");
    try {
      const { on, address, bills, newSecret } = form!;
      const r = await api<{ secret: string | null }>(token!, "/api/ops/till", { method: "PUT", body: JSON.stringify({ on, bills, ...(address.trim() && { address: address.trim() }), ...(newSecret && { newSecret }) }) });
      setSecret(r.secret); setTurn((n) => n + 1); setForm(null);
    } catch (e) { setError((e as Error).message); }
    finally { setSaving(false); }
  };
  return <>
    {!form && <Said said={said} />}
    {secret && <div className="notice" role="status">Give this signing secret to whoever runs the till link. It isn’t shown again. <code style={{ overflowWrap: "anywhere" }}>{secret}</code> <button type="button" className="btn btn-sm" onClick={() => setSecret(null)}>I’ve saved it</button></div>}
    <Panel title="Till" note="Every new order is sent to the till, and so is a cancellation." action={edit && data && <div className="cx-buttons">
      {data.host && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void act("POST", "/api/ops/till/test", {}, "The till answered.")}>Send a test</button>}
      <button type="button" className="btn btn-sm" onClick={() => { setError(""); setForm({ on: data.host ? data.on : true, address: "", bills: data.bills, newSecret: false }); }}>{data.host ? "Change" : "Connect a till"}</button></div>}>
      <Table head={["Address", "On the room bill", "Last order", "State"]} empty={data === null ? "Can’t be read right now." : data ? "No till connected." : "Loading…"}>{(data?.host ? [data] : []).map((data) => <tr key="till" style={{ cursor: "default" }}>
        <td className="mono">{data.host}</td><td>{data.bills === "till" ? "Put there by the till" : "Put there by this system"}</td><td>{data.last ? when(new Date(data.last).toISOString()) : "None since the server started"}</td>
        <td style={{ whiteSpace: "normal" }}>{!data.on ? <span className="muted">Off</span> : data.fault ? <><span className="status status-offline">Not sending, {data.fault.waiting} waiting</span><small className="cx-hint">{data.fault.why}</small></> : data.last ? <span className="status status-online">Sending</span> : <span className="muted">Not used yet</span>}</td></tr>)}</Table>
      {data?.on && data.uncoded > 0 && <p className="cx-pad cx-hint">{data.uncoded} {data.uncoded === 1 ? "dish has" : "dishes have"} no till code yet. Add them under Hotel menus, or the till may not know what was ordered.</p>}</Panel>
    {form && <Drawer title={data?.host ? "Change the till" : "Connect a till"} onClose={() => setForm(null)}>
      <Tick label="Send orders to the till" checked={form.on} onChange={(on) => setForm({ ...form, on })} />
      <div className="form-grid">
        <Text label="Address" wide mono value={form.address} placeholder={data?.host ? `Saved, at ${data.host}` : "https://"} hint={data?.host ? "Leave it empty to keep the saved one." : "The address your till supplier gives you for incoming orders. It must be on the internet and start with https://."} onChange={(address) => setForm({ ...form, address })} />
        <Pick label="Who puts orders on the room bill" wide value={form.bills} options={[["us", "This system, when the order is delivered"], ["till", "The till"]]} hint="Choose only one, or guests pay twice. Ask your till supplier if it already posts to the room." onChange={(v) => setForm({ ...form, bills: v as State["bills"] })} />
      </div>
      {data?.host && <Tick label="Make a new signing secret. The old one stops working at once." checked={form.newSecret} onChange={(newSecret) => setForm({ ...form, newSecret })} />}
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <div className="cx-actions"><span className="cx-grow" /><button type="button" className="btn" onClick={() => setForm(null)}>Cancel</button><button type="button" className="btn btn-primary" disabled={saving || (!data?.host && !form.address.trim())} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</button></div></Drawer>}
  </>;
}
