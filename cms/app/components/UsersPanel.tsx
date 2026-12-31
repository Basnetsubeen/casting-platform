"use client";

import { useCallback, useEffect, useState } from "react";
import { accessBody, accessEmpty, accessLabel, initialChoice, ViewerAccess } from "../fleet/ViewerAccess";
import { indexTree, type Tree } from "../fleet/tree";
import { initialSite, SiteStaffAccess, siteBody } from "../fleet/SiteStaffAccess";
import { api } from "../lib/api";
import { ROLE_DESCRIPTION, ROLE_LABEL, type PublicUser, type Role } from "../lib/permissions";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { timeAgo } from "../hooks/useDeviceManager";
import Drawer from "./Drawer";
import { Icon } from "./icons";

type Mode = "review" | "ready" | "restricted" | "unconfigured";
type Reviewed = { reviewed: true };
const recorded = "Review recorded. No account changed. The designated administrator has five minutes to submit the same change.";
const ROLES = Object.keys(ROLE_LABEL) as Role[];

function statusOf(u: PublicUser) {
  if (!u.active) return { label: "Disabled", cls: "status-offline" };
  if (u.locked) return { label: "Locked", cls: "status-degraded" };
  return { label: "Active", cls: "status-online" };
}

export default function UsersPanel({ fleet = false }: { fleet?: boolean }) {
  const { token, user: me } = useCmsAuth();
  const [users, setUsers] = useState<PublicUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<PublicUser | null>(null);
  const [mode, setMode] = useState<Mode>();
  const [notice, notify] = useState("");
  useEffect(() => {
    if (fleet && token) api<{mode:Mode}>(token, "/api/users/approval")
      .then(r => setMode(r.mode), () => setMode("restricted"));
  }, [fleet, token]);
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
  const [places, setPlaces] = useState<Map<string, string>>();
  useEffect(() => {
    if (fleet && token) api<Tree>(token, "/api/fleet/hotels/portfolio/tree").then((t) => setPlaces(new Map(indexTree(t).places)), () => {});
  }, [fleet, token, users]);

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          {fleet && <h2 className="panel-title">Users and roles</h2>}
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>{fleet ? "Central operations accounts" : "Console accounts on this gateway"}</div>
        </div>
        <button type="button" className="btn btn-primary btn-sm" style={{ whiteSpace: "nowrap" }} onClick={() => setAdding(true)}>
          <Icon name="plus" /> Add user
        </button>
      </div>
      {fleet && <p className="notice" style={{ margin: 16 }}>
        {mode === "review" ? "You review administrator changes. Enter the intended account details. Only the second operator sets passwords." :
         mode === "ready" ? "Apply the same administrator change within five minutes of independent review." :
         mode === "unconfigured" ? "Set up both designated MFA operators on the fleet host before changing administrator accounts." :
         "Only the designated MFA operators can change administrator accounts."}
      </p>}
      {notice && <p role="status" className="notice notice-ok">{notice}</p>}
      {error && <p className="notice notice-error" style={{ margin: 16 }}>{error}</p>}
      <div className="table-wrap">
        <table className="dtable">
          <thead>
            <tr>
              <th>Name</th>
              <th>Username</th>
              <th>Role</th>
              {fleet && <th>Hotel access</th>}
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
                    {u.id === me?.id && <span className="muted"> (you)</span>}
                  </td>
                  <td className="mono">{u.username}</td>
                  <td>{u.roleLabel}</td>
                  {fleet && <td className="fa-label">{accessLabel(u, places)}</td>}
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
        <AddUserDrawer mode={mode}
          fleet={fleet}
          token={token}
          onClose={() => setAdding(false)}
          onSaved={(reviewed) => {
            notify(reviewed ? recorded : "");
            setAdding(false);
            load();
          }}
        />
      )}
      {selected && token && (
        <EditUserDrawer mode={mode}
          fleet={fleet}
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

function RoleSelect({ fleet, value, onChange }: { fleet: boolean; value: Role; onChange: (r: Role) => void }) {
  return (
    <label className="field">
      <span>Role</span>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value as Role)}>
        {ROLES.filter(r => fleet ? ["ADMINISTRATOR", "VIEWER", "IT_TECHNICIAN", "SITE_STAFF"].includes(r) : r !== "SITE_STAFF").map((r) => (
          <option key={r} value={r}>{fleet && r==="IT_TECHNICIAN"?"IT manager / technician":ROLE_LABEL[r]}</option>
        ))}
      </select>
      <span className="muted" style={{ fontSize: 13, fontWeight: 400 }}>{fleet ? (value === "IT_TECHNICIAN" ? "View assigned sites, local accounts and audit activity. Eligible for time-limited HTTPS grants." : value === "VIEWER" ? "Monitor assigned hotels with read-only access" : value === "SITE_STAFF" ? "Hotel staff: their own hotels only" : "Manage all hotels, reporting keys and accounts") : ROLE_DESCRIPTION[value]}</span>
    </label>
  );
}

/** Hub only: the email that work directory sign-in matches, and whether a password also works. */
function SignInFields({ email, setEmail, passwordLogin, setPasswordLogin }: {
  email: string;
  setEmail: (v: string) => void;
  passwordLogin: boolean;
  setPasswordLogin: (v: boolean) => void;
}) {
  return (
    <>
      <label className="field">
        <span>Work email</span>
        <input className="input" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" required={!passwordLogin} />
        <span className="muted" style={{ fontSize: 13, fontWeight: 400 }}>Their first approved work sign-in with this email links the account to that provider.</span>
      </label>
      <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
        <input type="checkbox" checked={passwordLogin} onChange={(e) => setPasswordLogin(e.target.checked)} />
        Allow password sign-in
      </label>
    </>
  );
}

function AddUserDrawer({ fleet, token, onClose, onSaved, mode }: { fleet: boolean; token: string; onClose: () => void; onSaved: (reviewed: boolean) => void; mode?: Mode }) {
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [role, setRole] = useState<Role>(fleet ? "VIEWER" : "FRONT_DESK");
  const [access, setAccess] = useState(() => initialChoice());
  const [site, setSite] = useState(() => initialSite());
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState("");
  const [passwordLogin, setPasswordLogin] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const incomplete = fleet && (((role === "VIEWER" || role === "IT_TECHNICIAN") && accessEmpty(access)) ||
    (role === "SITE_STAFF" && !site.hotels.length));

  const reviewing = mode === "review" && role === "ADMINISTRATOR";
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const signIn = fleet ? { passwordLogin, ...(email.trim() ? { email: email.trim() } : {}) } : {};
      const result = await api<Reviewed | PublicUser>(token, "/api/users", {
        method: "POST",
        body: { displayName, username, role, ...signIn, ...(passwordLogin && !reviewing ? { password } : {}), ...(fleet && (role === "VIEWER" || role === "IT_TECHNICIAN") ? accessBody(access) : {}), ...(fleet && role === "SITE_STAFF" ? siteBody(site) : {}) },
      });
      onSaved("reviewed" in result);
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
        <RoleSelect fleet={fleet} value={role} onChange={setRole} />
        {fleet && (role === "VIEWER" || role === "IT_TECHNICIAN") && <ViewerAccess token={token} value={access} change={setAccess} />}
        {fleet && role === "SITE_STAFF" && <SiteStaffAccess token={token} value={site} change={setSite} />}
        {fleet && <SignInFields email={email} setEmail={setEmail} passwordLogin={passwordLogin} setPasswordLogin={setPasswordLogin} />}
        {passwordLogin && !reviewing && (
          <label className="field">
            <span>Initial password</span>
            <input className="input" type="password" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} />
            <span className="muted" style={{ fontSize: 13, fontWeight: 400 }}>At least 10 characters. They can change it from the account menu.</span>
          </label>
        )}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="btn btn-sm" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || incomplete}>{busy ? "Submitting…" : reviewing ? "Record review" : "Add user"}</button>
        </div>
      </form>
    </Drawer>
  );
}

function EditUserDrawer({
  mode, fleet,
  token,
  user,
  isMe,
  onClose,
  onChanged,
}: {
  fleet: boolean;
  token: string;
  user: PublicUser;
  mode?: Mode;
  isMe: boolean;
  onClose: () => void;
  onChanged: (u?: PublicUser) => void;
}) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [role, setRole] = useState<Role>(user.role);
  const [access, setAccess] = useState(() => initialChoice(user));
  const [site, setSite] = useState(() => initialSite(user));
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState(user.email ?? "");
  const [passwordLogin, setPasswordLogin] = useState(user.passwordLogin ?? true);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const incomplete = fleet && (((role === "VIEWER" || role === "IT_TECHNICIAN") && accessEmpty(access)) ||
    (role === "SITE_STAFF" && !site.hotels.length));

  const reviewing = mode === "review" && user.role === "ADMINISTRATOR";
  async function run(label: string, fn: () => Promise<PublicUser | Reviewed | void>) {
    setBusy(true);
    setMessage(null);
    try {
      const updated = await fn();
      if (updated && "reviewed" in updated) { setMessage({ ok: true, text: recorded }); return; }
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
      {mode === "review" && (reviewing || role === "ADMINISTRATOR") && <p className="notice">These actions record a review. A second operator applies the change.</p>}
      <dl className="facts" style={{ marginBottom: 24 }}>
        <dt>Username</dt>
        <dd className="mono">{user.username}</dd>
        {fleet && user.role === "ADMINISTRATOR" && <>
          <dt>Fleet account ID</dt>
          <dd className="mono" style={{ overflowWrap: "anywhere" }}>{user.id}</dd>
        </>}
        <dt>Status</dt>
        <dd>{statusOf(user).label}</dd>
        <dt>Last sign-in</dt>
        <dd>{user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleString() : "never"}</dd>
        {fleet && (
          <>
            <dt>Single sign-on</dt>
            <dd>{user.ssoLinked ? "Linked" : user.email ? "Invited, not signed in yet" : "Not set up"}</dd>
          </>
        )}
      </dl>

      <form
        style={{ display: "grid", gap: 16 }}
        onSubmit={(e) => {
          e.preventDefault();
          const signIn = fleet ? { email: email.trim() || null, passwordLogin } : {};
          run("Saved.", () => patch({ displayName, role, ...signIn, ...(fleet && (role === "VIEWER" || role === "IT_TECHNICIAN") ? accessBody(access) : {}), ...(fleet && role === "SITE_STAFF" ? siteBody(site) : {}) }));
        }}
      >
        <label className="field">
          <span>Name</span>
          <input className="input" required value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        </label>
        <RoleSelect fleet={fleet} value={role} onChange={setRole} />
        {fleet && (role === "VIEWER" || role === "IT_TECHNICIAN") && <ViewerAccess token={token} value={access} change={setAccess} />}
        {fleet && role === "SITE_STAFF" && <SiteStaffAccess token={token} value={site} change={setSite} />}
        {fleet && <SignInFields email={email} setEmail={setEmail} passwordLogin={passwordLogin} setPasswordLogin={setPasswordLogin} />}
        <div>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || incomplete}>Save changes</button>
        </div>
      </form>

      <h3 style={{ margin: "32px 0 12px", fontSize: 14, fontWeight: 600 }}>Reset password</h3>
      <form
        style={{ display: "flex", gap: 8, alignItems: "flex-end" }}
        onSubmit={(e) => {
          e.preventDefault();
          run("Password reset. The account is unlocked.", async () => {
            const result = await api<Reviewed | void>(token, `/api/users/${user.id}/password`, { method: "POST", body: { password: reviewing ? "" : password } });
            setPassword("");
            return result;
          });
        }}
      >
        {!reviewing && <label className="field" style={{ flex: 1 }}>
          <span>New password</span>
          <input className="input" type="password" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>}
        <button type="submit" className="btn btn-sm" disabled={busy}>{reviewing ? "Review password reset" : "Reset"}</button>
      </form>

      <div style={{ display: "flex", gap: 8, marginTop: 32 }}>
        {fleet && user.mfaEnabled && <span className="muted" style={{ marginRight: "auto", alignSelf: "center" }}>
          {user.passkeyOnly ? "Signs in only with a passkey" : user.passkeys ? "Has a passkey, and codes still work" : "Signs in with codes. No passkey yet"}
        </span>}
        {fleet && user.mfaEnabled && !isMe && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Reset ${user.displayName}'s authenticator and passkeys? They are signed out and set it up again at their next sign-in.`)) {
                run("Authenticator reset.", () => api(token, `/api/users/${user.id}/mfa/reset`, { method: "POST" }));
              }
            }}
          >
            Reset authenticator
          </button>
        )}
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
