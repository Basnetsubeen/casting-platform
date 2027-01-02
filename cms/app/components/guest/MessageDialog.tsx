"use client";

import { useState } from "react";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { Pick } from "../gateway/kit";
import OtherLanguages, { complete, type Words } from "../rooms/OtherLanguages";

/** Compose a message for a room (or every occupied room). Server errors stay inline. */
export default function MessageDialog({ heading, onSend, onClose }: {
  heading: string;
  onSend: (title: string, body: string, words: Words) => Promise<void>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [words, setWords] = useState<Words>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const templates = usePoll<{ id: string; name: string; title: string; body: string; words?: Words }[]>("/api/ops/message-templates", 300_000);
  async function submit() {
    setBusy(true);
    setError("");
    try { await onSend(title.trim(), body.trim(), words); onClose(); }
    catch (e) { setError((e as Error).message); setBusy(false); }
  }
  return <Drawer title={heading} onClose={onClose}>
    <div className="form-grid">
      {!!templates?.length && <Pick label="Start from" wide value="" none="Choose a template" options={templates.map((t) => [t.id, t.name])} onChange={(id) => { const t = templates.find((x) => x.id === id); if (t) { setTitle(t.title); setBody(t.body); setWords(t.words ?? {}); } }} />}
      <label className="field span-2"><span>Title</span><input className="input" maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <label className="field span-2"><span>Message</span><textarea className="input" rows={5} maxLength={500} value={body} onChange={(e) => setBody(e.target.value)} /><small className="cx-hint">{"{guest} becomes the guest’s name and {room} the room number."} {500 - body.length} characters left.</small></label>
      <OtherLanguages value={words} onChange={setWords} />
    </div>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    <div className="cx-actions"><span className="cx-grow" />
      <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
      <button type="button" className="btn btn-primary" onClick={submit} disabled={busy || !title.trim() || !body.trim() || !complete(words)}>{busy ? "Sending…" : "Send"}</button>
    </div>
  </Drawer>;
}
