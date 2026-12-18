import { useEffect, useState } from "react";
import { KeyRound, ShieldCheck, RefreshCw } from "lucide-react";
import type { Client } from "./Dashboard";
import "./site-access.css";

type Summary = {
  id: string;
  name: string;
  region: string;
  revision: number | null;
  expires: string | null;
  total: number;
};
type Peer = {
  serial: number;
  address: string;
  port: number;
  username: string | null;
  expires: string | null;
  reason: string;
  actor: string;
  profile: string | null;
};
type Access = {
  id: string;
  name: string;
  enabled: boolean;
  expired: boolean;
  relayConfigured: boolean;
  pin: string;
  peers: Peer[];
  license: { term: string; actor: string; revision: number; expires: string; acknowledged: number } | null;
};
const date = (v: string) =>
  new Date(v).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const errorText = (e: unknown) => (e instanceof Error ? e.message : "Cannot load site access.");

export function SiteAccess({ call }: { call: Client }) {
  const [q, search] = useState(""),
    [page, go] = useState(1),
    [status, filter] = useState("all");
  const [rows, list] = useState<Summary[]>(),
    [id, choose] = useState(""),
    [error, fail] = useState("");
  const [version, refresh] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const data = await call(
          "/portfolio/licenses?" + new URLSearchParams({ q, status, page: String(page) }),
          undefined,
          ac.signal,
        );
        if (!ac.signal.aborted) {
          list(data as unknown as Summary[]);
          fail("");
        }
      } catch (e) {
        if (!ac.signal.aborted) fail(errorText(e));
      }
    }, 200);
    return () => {
      ac.abort();
      clearTimeout(timer);
    };
  }, [call, q, page, status, version]);
  const total = rows?.[0]?.total ?? 0;
  return (
    <section className="sa">
      <div className="fl-flex">
        <h1>Site access</h1>
        <button className="fl-btn" onClick={() => refresh((n) => n + 1)}>
          <RefreshCw size={16} /> Refresh
        </button>
      </div>
      <div className="sa-columns">
        <aside className="fl-panel">
          <input
            type="search"
            aria-label="Search hotels"
            placeholder="Hotel name or ID"
            maxLength={100}
            value={q}
            onChange={(e) => {
              search(e.target.value);
              go(1);
            }}
          />
          <select
            aria-label="License status"
            value={status}
            onChange={(e) => {
              filter(e.target.value);
              go(1);
            }}
          >
            <option value="all">All licenses</option>
            <option value="expired">Expired</option>
            <option value="due">Due in 30 days</option>
            <option value="pending">Awaiting activation</option>
            <option value="legacy">Legacy sites</option>
          </select>
          {error ? (
            <p role="alert">{error}</p>
          ) : !rows ? (
            <p>Loading hotels…</p>
          ) : !rows.length ? (
            <p>No matching hotels</p>
          ) : (
            rows.map((h) => (
              <button key={h.id} className="sa-site" aria-pressed={h.id === id} onClick={() => choose(h.id)}>
                <strong>{h.name}</strong>
                <span>
                  {h.region} · {h.id}
                </span>
                <small>
                  {h.revision === null
                    ? "Legacy"
                    : !h.revision
                      ? "Needs activation"
                      : h.expires &&
                        (Date.parse(h.expires) <= Date.now() ? "Expired" : "Due") + " · " + date(h.expires)}
                </small>
              </button>
            ))
          )}
          <div className="fl-flex">
            <button disabled={page === 1} className="fl-btn" onClick={() => go(page - 1)}>
              Previous
            </button>
            {total} hotels
            <button disabled={page * 12 >= total} className="fl-btn" onClick={() => go(page + 1)}>
              Next
            </button>
          </div>
        </aside>
        {id ? (
          <Settings key={id} id={id} call={call} version={version} changed={() => refresh((n) => n + 1)} />
        ) : (
          <article className="fl-panel sa-empty">
            <ShieldCheck size={36} />
            <h2>Choose a hotel</h2>
            <p>Activate a license, renew a site or give an engineer temporary VPN access.</p>
            <p>Hotels with the earliest expiry appear first.</p>
          </article>
        )}
      </div>
    </section>
  );
}

function Settings({
  id,
  call,
  version,
  changed,
}: {
  id: string;
  call: Client;
  version: number;
  changed: () => void;
}) {
  const [info, load] = useState<Access>(),
    [busy, save] = useState(false),
    [error, fail] = useState(""),
    [message, say] = useState("");
  const path = "/" + id + "/access";
  useEffect(() => {
    const ac = new AbortController();
    async function get() {
      try {
        const value = await call(path, undefined, ac.signal);
        if (!ac.signal.aborted) load(value as unknown as Access);
      } catch (e) {
        if (!ac.signal.aborted) {
          fail(errorText(e));
          load(undefined);
        }
      }
    }
    void get();
    const timer = setInterval(get, 30000);
    return () => {
      ac.abort();
      clearInterval(timer);
    };
  }, [version, call, path]);
  async function submit(body: object, action: string, form?: HTMLFormElement) {
    if (!info || busy || !window.confirm(action + " for " + info.name + " (" + id + ")?")) return;
    save(true);
    fail("");
    say("");
    try {
      await call(path, body);
      form?.reset();
      changed();
      say("Saved to the fleet. Check the status below.");
    } catch (e) {
      fail(errorText(e));
    } finally {
      save(false);
    }
  }
  if (!info) return <p role="status">{error || "Loading site…"}</p>;
  const { license: l, peers } = info;
  const title = !l?.revision
    ? "Activate for one year"
    : info.expired
      ? "Restore for one year"
      : "Extend by one year";
  const enrolled = peers.length > 0;
  return (
    <div className="sa-detail">
      <article className="fl-panel">
        <small>{info.id}</small>
        <h2>{info.name}</h2>
        {!info.enabled && (
          <p role="alert">Reporting key revoked. Re-enroll this property before making changes.</p>
        )}
        {message && <p role="status">{message}</p>}
        {error && <p role="alert">{error}</p>}
        <h3>
          <KeyRound size={19} /> Fleet management license
        </h3>
        {!l ? (
          <p>Legacy site · No license required until activation.</p>
        ) : !l.revision ? (
          <p>Waiting for activation</p>
        ) : (
          <>
            <p>
              <b>{info.expired ? "Expired" : l.term === "annual" ? "Annual" : "Temporary"}</b> ·{" "}
              {date(l.expires)}
            </p>
            <p>
              Revision {l.revision} by {l.actor} ·{" "}
              {l.acknowledged === l.revision
                ? "Site acknowledged"
                : "Waiting for signed license acknowledgement"}
            </p>
          </>
        )}
        <div className="fl-actions">
          <button
            disabled={busy || !info.enabled}
            className="fl-btn fl-primary"
            onClick={() => submit({ action: "renew", revision: l?.revision ?? 0 }, title)}
          >
            {title}
          </button>
          {!l?.revision && (
            <button
              disabled={busy || !info.enabled}
              className="fl-btn"
              onClick={() =>
                submit({ action: "temporary", revision: 0 }, "Activate a one-time temporary license")
              }
            >
              Temporary · 1 month
            </button>
          )}
        </div>
        <p>
          Expiry pauses fleet publishing, settings and remote restarts. Guest services, diagnostics and
          rollback stay available.
        </p>
        <details>
          <summary>Appliance verification key</summary>
          <code>{info.pin}</code>
        </details>
      </article>
      <article className="fl-panel">
        <h3>
          <ShieldCheck size={20} /> Engineer VPN
        </h3>
        <p>
          {info.relayConfigured
            ? "Relay configured. Connectivity requires a running relay and installed profiles."
            : "Relay is not configured. Profiles are unavailable. No tunnel is active through this console."}
        </p>
        {peers.map((p) => (
          <div className="sa-peer" key={p.serial}>
            <div className="fl-flex">
              <strong>
                {p.port ? p.username + " · " + (p.port === 22 ? "SSH" : "HTTPS") : "Site appliance"} ·{" "}
                {p.address}
              </strong>
              <button
                className="fl-btn"
                disabled={busy}
                onClick={() =>
                  submit(
                    { action: "revoke", serial: p.serial },
                    p.port ? "Revoke this grant" : "Revoke the appliance and all engineer grants",
                  )
                }
              >
                Revoke
              </button>
            </div>
            <p>
              {p.reason} · Approved by {p.actor}
              {p.expires ? " · Ends " + date(p.expires) : ""}
            </p>
            {p.profile && (
              <details>
                <summary>WireGuard profile template</summary>
                <pre>{p.profile}</pre>
              </details>
            )}
          </div>
        ))}
        {info.enabled && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget,
                values = Object.fromEntries(new FormData(form));
              void submit(
                enrolled
                  ? { ...values, action: "grant", port: Number(values.port), minutes: Number(values.minutes) }
                  : { ...values, action: "enroll" },
                enrolled
                  ? "Grant " +
                      (values.port === "22" ? "SSH" : "HTTPS") +
                      " access to " +
                      values.username +
                      " for " +
                      values.minutes +
                      " minutes"
                  : "Enroll this site public key",
                form,
              );
            }}
          >
            <h4>{enrolled ? "New time-limited grant" : "Enroll this appliance"}</h4>
            {enrolled && (
              <>
                <p>
                  IT technicians can reach HTTPS for assigned hotels. SSH requires a fleet administrator. Both
                  require a separate site login.
                </p>
                <label>
                  Fleet username
                  <input required name="username" autoComplete="off" />
                </label>
                <div className="fl-actions">
                  <label>
                    Protocol
                    <select name="port">
                      <option value="443">HTTPS · 443</option>
                      <option value="22">SSH · 22</option>
                    </select>
                  </label>
                  <label>
                    Duration
                    <select name="minutes">
                      {[15, 30, 60].map((n) => (
                        <option key={n} value={n}>
                          {n} minutes
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </>
            )}
            <label>
              {enrolled ? "Engineer" : "Appliance"} WireGuard public key
              <input
                required
                name="key"
                autoComplete="off"
                maxLength={44}
                minLength={44}
                placeholder="Public key only"
              />
            </label>
            <label>
              Reason or ticket
              <input
                required
                minLength={4}
                maxLength={100}
                name="reason"
                placeholder="No guest information"
              />
            </label>
            <button className="fl-btn fl-primary" disabled={busy || !info.relayConfigured}>
              {enrolled ? "Grant access" : "Enroll appliance"}
            </button>
          </form>
        )}
      </article>
    </div>
  );
}
