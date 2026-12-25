"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import Drawer from "../Drawer";
import { Open, Panel, Table, Text } from "../gateway/kit";
import s from "../security.module.css";
import { ACTIONS, Choice, type OwnSignature, type Ready } from "./useSecurity";

/** Starting points. Each is a complete signature, so nobody begins with an empty box. */
const START: [string, string][] = [
  ["A web page or file name", 'alert http any any -> any any (flow:to_server,established; http.uri; content:"/admin/setup"; nocase;)'],
  ["A website name, encrypted or not", 'alert tls any any -> any any (flow:to_server,established; tls.sni; content:"example.com"; nocase; endswith;)'],
  ["A program’s own name", 'alert http any any -> any any (flow:to_server,established; http.user_agent; content:"BadTool"; nocase;)'],
  ["Anything on one port", "alert tcp $HOME_NET any -> any 23 (flow:to_server; flags:S;)"],
];

/** The hotel's own signatures, or ones from an advisory. */
export default function OwnSignatures({ use }: { use: Ready }) {
  const { policy, data, busy, now, failed } = use, own = policy.own ?? [];
  const [one, setOne] = useState<OwnSignature | null>(null);
  const close = () => { setOne(null); use.forget(); };
  const hits = (o: OwnSignature) => data.events.threats.filter((t) => t.sid === 1_100_000 + o.id).reduce((n, t) => n + t.count, 0);
  const add = () => setOne({ id: Array.from({ length: 9999 }, (_, i) => i + 1).find((i) => !own.some((o) => o.id === i))!, name: "", action: "watch", rule: START[0][1] });
  const save = async (list: OwnSignature[]) => { if (await now(() => ({ own: list }))) close(); };
  return <Panel title="Your own signatures" note="Write one, or paste one from a security advisory. They work even when threat protection is off."
    action={<button type="button" className="btn btn-primary btn-sm" disabled={own.length >= 200} onClick={add}><Plus size={15} /> Add signature</button>}>
    <Table head={["Name", "Action", "Matches, 7 days"]} empty="No signatures of your own.">
      {own.map((o) => <tr key={o.id} onClick={() => setOne(o)}><td><Open onClick={() => setOne(o)}>{o.name}</Open></td><td>{ACTIONS[o.action]}</td><td className="cx-num">{hits(o).toLocaleString()}</td></tr>)}
    </Table>
    {one && <Drawer title={own.some((o) => o.id === one.id) ? one.name || "Signature" : "Add signature"} onClose={close}>
      <form onSubmit={(e) => { e.preventDefault(); void save([...own.filter((o) => o.id !== one.id), one].sort((a, b) => a.id - b.id)); }}>
        <div className="form-grid">
          <Text label="Name" wide value={one.name} placeholder="Old camera login page" onChange={(name) => setOne({ ...one, name })} />
          <fieldset className="cx-plain span-2"><legend className="cx-label">When it matches</legend><Choice hidden label="When it matches" value={one.action} options={[["watch", "Report only"], ["block", "Block"]]} onChange={(action) => setOne({ ...one, action })} /></fieldset>
          <label className="field span-2"><span>Start from</span><select className="input" value={START.find(([, r]) => r === one.rule)?.[1] ?? ""} onChange={(e) => e.target.value && setOne({ ...one, rule: e.target.value })}>
            <option value="">What is written below</option>{START.map(([name, rule]) => <option key={name} value={rule}>{name}</option>)}</select></label>
          <label className="field span-2"><span>Signature, in Suricata’s format</span><textarea className="input mono" rows={7} spellCheck={false} value={one.rule} onChange={(e) => setOne({ ...one, rule: e.target.value.replace(/\s*\n\s*/g, " ") })} />
            <span className={s.hint}>The name, number and action above replace the ones in a pasted signature. Inside encrypted connections only the website’s name can be read, unless SSL inspection is on.</span></label>
        </div>
        {failed && <p className="notice notice-error" role="alert">{failed}</p>}
        <div className="cx-actions">{own.some((o) => o.id === one.id) && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => confirm("Remove “" + one.name + "”?") && void save(own.filter((o) => o.id !== one.id))}>Remove</button>}<span className="cx-grow" />
          <button type="button" className="btn" onClick={close}>Cancel</button><button className="btn btn-primary" disabled={busy || !one.name.trim() || !one.rule.trim()}>{busy ? "Testing it…" : "Test and save"}</button></div>
      </form>
    </Drawer>}
  </Panel>;
}
