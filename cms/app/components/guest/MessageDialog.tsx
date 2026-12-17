"use client";

import { useState } from "react";

/** Compose a message for a room (or every occupied room). Server errors stay inline. */
export default function MessageDialog({ heading, onSend, onClose }: {
  heading: string;
  onSend: (title: string, body: string) => Promise<void>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    setError("");
    try { await onSend(title.trim(), body.trim()); onClose(); }
    catch (e) { setError((e as Error).message); setBusy(false); }
  }
  return <div role="dialog" aria-modal="true" aria-label={heading}
    style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.4)", display: "grid", placeItems: "center", zIndex: 50 }}>
    <div style={{ background: "white", padding: 24, borderRadius: 12, width: "min(480px, 92vw)", display: "grid", gap: 10 }}>
      <h3 style={{ margin: 0 }}>{heading}</h3>
      <label>Title<input className="input" maxLength={60} value={title} onChange={e => setTitle(e.target.value)} /></label>
      <small>{title.length}/60</small>
      <label>Message<textarea className="input" rows={5} maxLength={500} value={body} onChange={e => setBody(e.target.value)} /></label>
      <small>{body.length}/500</small>
      {error && <p role="alert" style={{ color: "var(--danger)", margin: 0 }}>{error}</p>}
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
        <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="btn" onClick={submit} disabled={busy || !title.trim() || !body.trim()}>{busy ? "Sending…" : "Send"}</button>
      </div>
    </div>
  </div>;
}
