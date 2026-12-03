"use client";

import { useCallback, useEffect, useState } from "react";
import { backendUrl } from "../lib/cms-config";
import { ROLE_DESCRIPTION, ROLE_LABEL, type PublicUser, type Role } from "../lib/permissions";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { timeAgo } from "../hooks/useDeviceManager";
import { Icon } from "./icons";

/** JSON call to the backend; throws the API's own message on failure. */
export async function api<T>(token: string, path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`${backendUrl}${path}`, {
    method: init?.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error((body as { message?: string } | null)?.message ?? `HTTP ${res.status}`);
  return body as T;
}

const ROLES = Object.keys(ROLE_LABEL) as Role[];

function statusOf(u: PublicUser) {
  if (!u.active) return { label: "Disabled", cls: "status-offline" };
  if (u.locked) return { label: "Locked", cls: "status-degraded" };
  return { label: "Active", cls: "status-online" };
}

export default function UsersPanel() {
  const { token, user: me } = useCmsAuth();
  const [users, setUsers] = useState<PublicUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<PublicUser | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const list = await api<PublicUser[]>(token, "/api/users");
      setUsers(list);
      // Keep an open drawer in step (unlock and password reset return no body).
      setSelected((cur) => (cur ? list.find((u) => u.id === cur.id) ?? null : null));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Users and roles</h2>
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>Console accounts on this gateway</div>
        </div>
        <button type="button" className="btn btn-primary btn-sm" style={{ whiteSpace: "nowrap" }} onClick={() => setAdding(true)}>
          <Icon name="plus" /> Add user
        </button>
      </div>
      {error && <p className="notice notice-error" style={{ margin: 16 }}>{error}</p>}
      <div className="table-wrap">
        <table className="dtable">
          <thead>
            <tr>
              <th>Name</th>
              <th>Username</th>
              <th>Role</th>
              <th>Status</th>
              <th>Last sign-in</th>
            </tr>
          </thead>
          <tbody>
            {(users ?? []).map((u) => {
              const st = statusOf(u);
              return (
                <tr key={u.id} onClick={() => setSelected(u)}>
                  <td style={{ fontWeight: 500 }}>
                    {u.displayName}
                    {u.id === me?.id && <span className="muted"> · you</span>}
                  </td>
                  <td className="mono">{u.username}</td>
                  <td>{u.roleLabel}</td>
                  <td><span className={`status ${st.cls}`}>{st.label}</span></td>
                  <td className="muted">{u.lastLoginAt ? timeAgo(u.lastLoginAt) : "never"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!users && !error && <div className="empty">Loading…</div>}
      </div>

      {adding && token && (
        <AddUserDrawer
          token={token}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            load();
          }}
        />
      )}
      {selected && token && (
        <EditUserDrawer
          key={selected.id}
          token={token}
          user={selected}
          isMe={selected.id === me?.id}
          onClose={() => setSelected(null)}
          onChanged={() => load()}
        />
      )}
    </section>
  );
}

function RoleSelect({ value, onChange }: { value: Role; onChange: (r: Role) => void }) {
  return (
    <label className="field">
      <span>Role</span>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value as Role)}>
        {ROLES.map((r) => (
          <option key={r} value={r}>{ROLE_LABEL[r]}</option>
        ))}
      </select>
      <span className="muted" style={{ fontSize: 13, fontWeight: 400 }}>{ROLE_DESCRIPTION[value]}</span>
    </label>
  );
}

function Drawer({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label={title}>
        <div className="drawer-head">
          <div style={{ fontSize: 18, fontWeight: 500 }}>{title}</div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className="drawer-body">{children}</div>
      </aside>
    </>
  );
}

function AddUserDrawer({ token, onClose, onSaved }: { token: string; onClose: () => void; onSaved: () => void }) {
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [role, setRole] = useState<Role>("FRONT_DESK");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(token, "/api/users", { method: "POST", body: { displayName, username, role, password } });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer title="Add user" onClose={onClose}>
      <form onSubmit={submit} style={{ display: "grid", gap: 16 }}>
        {error && <p className="notice notice-error" role="alert" style={{ margin: 0 }}>{error}</p>}
        <label className="field">
          <span>Name</span>
          <input className="input" required value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Front desk, morning shift" autoFocus />
        </label>
        <label className="field">
          <span>Username</span>
          <input className="input mono" required autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="frontdesk1" />
        </label>
        <RoleSelect value={role} onChange={setRole} />
        <label className="field">
          <span>Initial password</span>
          <input className="input" type="password" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} />
          <span className="muted" style={{ fontSize: 13, fontWeight: 400 }}>At least 10 characters. They can change it from the account menu.</span>
        </label>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="btn btn-sm" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? "Adding…" : "Add user"}</button>
        </div>
      </form>
    </Drawer>
  );
}

function EditUserDrawer({
  token,
  user,
  isMe,
  onClose,
  onChanged,
}: {
  token: string;
  user: PublicUser;
  isMe: boolean;
  onClose: () => void;
  onChanged: (u?: PublicUser) => void;
}) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [role, setRole] = useState<Role>(user.role);
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(label: string, fn: () => Promise<PublicUser | void>) {
    setBusy(true);
    setMessage(null);
    try {
      const updated = await fn();
      setMessage({ ok: true, text: label });
      onChanged(updated ?? undefined);
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const patch = (body: Record<string, unknown>) => api<PublicUser>(token, `/api/users/${user.id}`, { method: "PATCH", body });

  return (
    <Drawer title={user.displayName} onClose={onClose}>
      {message && (
        <p className={`notice ${message.ok ? "notice-ok" : "notice-error"}`} role="status">{message.text}</p>
      )}
      <dl className="facts" style={{ marginBottom: 24 }}>
        <dt>Username</dt>
        <dd className="mono">{user.username}</dd>
        <dt>Status</dt>
        <dd>{statusOf(user).label}</dd>
        <dt>Last sign-in</dt>
        <dd>{user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleString() : "never"}</dd>
      </dl>

      <form
        style={{ display: "grid", gap: 16 }}
        onSubmit={(e) => {
          e.preventDefault();
          run("Saved.", () => patch({ displayName, role }));
        }}
      >
        <label className="field">
          <span>Name</span>
          <input className="input" required value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        </label>
        <RoleSelect value={role} onChange={setRole} />
        <div>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Save changes</button>
        </div>
      </form>

      <h3 style={{ margin: "32px 0 12px", fontSize: 14, fontWeight: 600 }}>Reset password</h3>
      <form
        style={{ display: "flex", gap: 8, alignItems: "flex-end" }}
        onSubmit={(e) => {
          e.preventDefault();
          run("Password reset. The account is unlocked.", async () => {
            await api(token, `/api/users/${user.id}/password`, { method: "POST", body: { password } });
            setPassword("");
          });
        }}
      >
        <label className="field" style={{ flex: 1 }}>
          <span>New password</span>
          <input className="input" type="password" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <button type="submit" className="btn btn-sm" disabled={busy}>Reset</button>
      </form>

      <div style={{ display: "flex", gap: 8, marginTop: 32 }}>
        {user.locked && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => run("Unlocked.", () => api(token, `/api/users/${user.id}/unlock`, { method: "POST" }))}>
            Unlock
          </button>
        )}
        {user.active ? (
          <button
            type="button"
            className="btn btn-sm btn-danger"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Disable ${user.displayName}? They are signed out on their next click.`)) run("Disabled.", () => patch({ active: false }));
            }}
          >
            {isMe ? "Disable my account" : "Disable"}
          </button>
        ) : (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => run("Enabled.", () => patch({ active: true }))}>
            Enable
          </button>
        )}
      </div>
    </Drawer>
  );
}
