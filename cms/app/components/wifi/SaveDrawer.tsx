import { useState } from "react";
import Drawer from "../Drawer";

/** A drawer that saves to the server and shows the server's own words when it refuses. */
export default function SaveDrawer({ title, onClose, save, remove, action = "Save", children }: {
  title: string; onClose: () => void; save: () => Promise<unknown>; remove?: { ask: string; run: () => Promise<unknown> }; action?: string; children: React.ReactNode;
}) {
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try { await work(); onClose(); } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return <Drawer title={title} onClose={onClose}>
    <form onSubmit={(e) => { e.preventDefault(); void run(save); }}>
      {children}
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <div className="cx-actions">
        {remove && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => { if (confirm(remove.ask)) void run(remove.run); }}>Delete</button>}
        <span className="cx-grow" />
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : action}</button>
      </div>
    </form>
  </Drawer>;
}
