"use client";

import { useEffect, useRef, useState } from "react";
import { leaveRemote, remote } from "../lib/cms-config";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { Icon } from "./icons";
import { PasskeysDialog } from "./PasskeysDialog";

export default function AccountMenu() {
  const { user, signOut, token } = useCmsAuth();
  const [open, setOpen] = useState(false);
  const [changing, setChanging] = useState(false);
  const [keys, setKeys] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  if (!user) return null;

  return (
    <div className="account" ref={ref}>
      <button type="button" className="account-button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="account-name">{user.displayName}</span>
        <span className="account-role">{user.roleLabel}</span>
      </button>
      {open && (
        <div className="account-menu" role="menu">
          <div className="account-menu-head">
            <div style={{ fontWeight: 500 }}>{user.displayName}</div>
            <div className="muted mono" style={{ fontSize: 12 }}>{user.username}</div>
          </div>
          {!remote && <button type="button" role="menuitem" onClick={() => { setOpen(false); setChanging(true); }}>
            Change password
          </button>}
          {!remote && user.mfaEnabled && <button type="button" role="menuitem" onClick={() => { setOpen(false); setKeys(true); }}>Passkeys</button>}
          <button type="button" role="menuitem" onClick={remote ? () => leaveRemote(token) : signOut}>
            <Icon name="signOut" /> {remote ? "Back to the hub" : "Sign out"}
          </button>
        </div>
      )}
      {changing && <ChangePasswordDialog onClose={() => setChanging(false)} />}
      {keys && <PasskeysDialog onClose={() => setKeys(false)} />}
    </div>
  );
}

function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const { token, backendUrl, signOut } = useCmsAuth();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (next !== confirm) {
      setError("The new passwords don't match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`${backendUrl}/api/auth/password`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      if (res.status === 204) signOut();
      else setError(((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? `HTTP ${res.status}`);
    } catch {
      setError("Can't reach the server.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <div className="dialog" role="dialog" aria-label="Change password">
        <div className="drawer-head" style={{ padding: "16px 20px" }}>
          <div style={{ fontSize: 17, fontWeight: 500 }}>Change password</div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
          <form onSubmit={submit} style={{ display: "grid", gap: 14, padding: 20 }}>
            {error && <p className="notice notice-error" role="alert" style={{ margin: 0 }}>{error}</p>}
            <label className="field">
              <span>Current password</span>
              <input className="input" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} autoFocus />
            </label>
            <label className="field">
              <span>New password</span>
              <input className="input" type="password" autoComplete="new-password" required minLength={10} value={next} onChange={(e) => setNext(e.target.value)} />
            </label>
            <label className="field">
              <span>Repeat new password</span>
              <input className="input" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </label>
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>At least 10 characters. You’ll need to sign in again.</p>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="btn btn-sm" onClick={onClose}>Cancel</button>
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? "Saving…" : "Change password"}</button>
            </div>
          </form>
      </div>
    </>
  );
}
