"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { Panel, Table } from "../gateway/kit";

type View = { classes: { id: string; name: string; isDefault: boolean }[]; groups: { id: string; name: string; channels: number }[]; hidden: Record<string, string[]>; locked: string[]; pinSet: boolean };
const URL = "/api/admin/iptv/packages";

/** TV and IPTV → Channels → Packages: which channel groups each TV class gets, and which ask for a PIN. */
export default function Packages() {
  const { token } = useCmsAuth();
  const [saved, setSaved] = useState<View | null>(null), [draft, setDraft] = useState<View | null>(null), [pin, setPin] = useState(""), [busy, setBusy] = useState(false), [note, say] = useState<{ text: string; bad?: boolean }>();
  const take = (v: View) => { setSaved(v); setDraft(v); setPin(""); };
  useEffect(() => { api<View>(token!, URL).then(take, (e: Error) => say({ text: e.message, bad: true })); }, [token]);
  if (!draft) return <Panel title="Channel packages"><div className="empty">{note ? <p role="alert">{note.text}</p> : "Loading…"}</div></Panel>;
  const swap = (list: string[], id: string) => (list.includes(id) ? list.filter((v) => v !== id) : [...list, id]);
  const dirty = !!pin || JSON.stringify([draft.hidden, draft.locked]) !== JSON.stringify([saved?.hidden, saved?.locked]);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); say(undefined);
    try { take(await api<View>(token!, URL, { method: "PUT", body: { hidden: draft.hidden, locked: draft.locked, ...(pin && { pin }) } })); say({ text: "Saved. TVs pick it up within a minute." }); } catch (x) { say({ text: (x as Error).message, bad: true }); }
    setBusy(false);
  };
  const shown = (id: string) => draft.groups.filter((g) => !draft.hidden[id]?.includes(g.id)).reduce((n, g) => n + g.channels, 0);
  return <form onSubmit={save}>
    {note && <p className={"notice" + (note.bad ? " notice-error" : " notice-ok")} role={note.bad ? "alert" : "status"}>{note.text}</p>}
    <Panel title="Channel groups for each TV class" note={<>Untick a group to leave it out for that class. Rooms get their class under <Link href="/iptv/assignments">Room assignments</Link>, and a channel gets its group on the <Link href="/iptv/channels">channel list</Link>.</>}>
      <Table head={["Channel group", ...draft.classes.map((c) => c.name + (c.isDefault ? " (default)" : "")), "Needs the PIN"]} empty={<>No channels yet. <Link href="/iptv/channels">Add channels</Link> first.</>}>
        {draft.groups.map((g) => <tr key={g.id} style={{ cursor: "default" }}><td><strong>{g.name}</strong><small className="cx-hint" style={{ display: "block" }}>{g.channels === 1 ? "1 channel" : g.channels + " channels"}</small></td>
          {draft.classes.map((c) => <td key={c.id}><input type="checkbox" aria-label={`${g.name} in ${c.name}`} checked={!draft.hidden[c.id]?.includes(g.id)} onChange={() => setDraft({ ...draft, hidden: { ...draft.hidden, [c.id]: swap(draft.hidden[c.id] ?? [], g.id) } })} /></td>)}
          <td><input type="checkbox" aria-label={`${g.name} needs the PIN`} checked={draft.locked.includes(g.id)} onChange={() => setDraft({ ...draft, locked: swap(draft.locked, g.id) })} /></td></tr>)}
      </Table>
      {draft.groups.length > 0 && draft.classes.length > 0 && <p className="cx-pad cx-hint">{draft.classes.map((c) => `${c.name} gets ${shown(c.id)}`).join(", ")} of {draft.groups.reduce((n, g) => n + g.channels, 0)} channels.</p>}
    </Panel>
    <Panel title="PIN" note="The guest types it on the TV. It is checked here, and the TV is only told where a locked channel is once it is right. Phones never show locked channels.">
      <div className="cx-pad"><div className="form-grid"><label className="field"><span>{draft.pinSet ? "New PIN" : "PIN"}</span>
        <input className="input" type="password" inputMode="numeric" autoComplete="new-password" pattern="\d{4,6}" title="4 to 6 digits" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
        <small className="cx-hint">{draft.pinSet ? "A PIN is set. Leave this empty to keep it. A new one locks every TV again." : "4 to 6 digits. Give it to reception."}</small></label></div>
        <div className="cx-actions"><span className="cx-grow" /><button className="btn btn-primary" disabled={busy || !dirty}>{busy ? "Saving…" : "Save"}</button></div></div>
    </Panel>
  </form>;
}
