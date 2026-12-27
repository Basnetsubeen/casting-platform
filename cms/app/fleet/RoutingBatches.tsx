import { useEffect, useState } from "react";
import { Picker } from "./Bulk";
import type { Client } from "./Dashboard";

const root = "/bulk/routing";
const format = (v: unknown) => JSON.stringify(v, null, 2);
type Target = { id: string; name: string; rooms: string[] | null };
type Task = {
  target: string;
  actor: string;
  created: string;
  hotelId: string;
  state: string;
  live?: string;
  outcome?: string;
};
type Preview = {
  review: { until: number; id: string };
  rows: {
    hotelId: string;
    name: string;
    before: object;
    rollback?: object;
    payload: { base: string; change: { action: string; settings?: object } };
  }[];
};
const example = { shared: {}, overrides: {} };
const actions = {
  apply: "Start timed trials",
  confirm: "Confirm trials",
  revert: "Revert trials",
  restore: "Restore as new trials",
};

export function RoutingBatches({ call }: { call: Client }) {
  const [open, toggle] = useState(false);
  return (
    <details className="fl-panel bp-card" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary style={{ cursor: "pointer", fontWeight: 700 }}>NAT &amp; routing · Deploy to multiple hotels</summary>
      {open && <Editor call={call} />}
    </details>
  );
}

function Editor({ call }: { call: Client }) {
  const [targets, select] = useState<Target[]>([]);
  const [text, edit] = useState(format(example));
  const [action, choose] = useState<keyof typeof actions>("apply");
  const [source, track] = useState("");
  const [history, list] = useState<Task[]>([]);
  const [tasks, show] = useState<Task[]>([]);
  const [preview, review] = useState<Preview>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [tick, refresh] = useState(0);
  const [message, notify] = useState("");
  useEffect(() => {
    const ctl = new AbortController();
    const load = async () => {
      try {
        const batches = await call(root, undefined, ctl.signal);
        if (!ctl.signal.aborted) list(batches as unknown as Task[]);
        if (source) {
          const outcomes = await call(root + "/" + source, undefined, ctl.signal);
          if (!ctl.signal.aborted) show(outcomes as unknown as Task[]);
        }
      } catch (e) {
        if (!ctl.signal.aborted) fail((e as Error).message);
      }
    };
    void load();
    const timer = source ? setInterval(load, 6000) : undefined;
    return () => {
      ctl.abort();
      clearInterval(timer);
    };
  }, [source, call, tick]);
  const reset = () => {
    review(undefined);
    fail("");
    notify("");
  };
  const run = async () => {
    wait(true);
    fail("");
    notify("");
    try {
      const plan = action === "apply" ? { ...JSON.parse(text), action } : { action, source };
      const data = (await call(root, {
        ids: targets.map((t) => t.id),
        plan,
        review: preview?.review,
      })) as unknown as Preview & { id: string; queued: number };
      if (!preview) {
        review(data);
        return;
      }
      reset();
      track(data.id);
      show([]);
      refresh(tick + 1);
      notify("Queued for " + data.queued + " hotels. Watch for delivery and check each gateway before confirming.");
      choose("confirm");
    } catch (e) {
      review(undefined);
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  };
  return (
    <>
      <p>
        Each gateway checks its own plan and restores its previous settings after two minutes without confirmation.
        Start with one hotel.
      </p>
      <fieldset disabled={busy} style={{ border: 0, padding: 0, minWidth: 0 }}>
        <div className="fl-actions">
          <label>
            Deployment{" "}
            <select
              value={source}
              onChange={(e) => {
                reset();
                track(e.target.value);
                show([]);
                choose(e.target.value ? "confirm" : "apply");
                select([]);
              }}
            >
              <option value="">New trial</option>
              {history.map((t) => {
                const id = t.target.split(" ").pop()!;
                return (
                  <option key={id} value={id}>
                    {new Date(t.created).toLocaleString()} · {t.actor} · {id.slice(0, 8)}
                  </option>
                );
              })}
            </select>
          </label>
          <button className="fl-btn" onClick={() => refresh(tick + 1)}>
            Refresh results
          </button>
        </div>
        {source && (
          <>
            <p>Trial {source}</p>
            <div className="bp-list" aria-live="polite">
              {tasks.map((t, i) => (
                <div className="bp-selected" key={i}>
                  <strong>{t.hotelId}</strong>
                  <span>
                    {t.target.split(" ")[0]} · {t.state} · {t.actor}
                  </span>
                  <small>{t.live ?? t.outcome}</small>
                  {t.live && t.state !== "completed" && <small>{t.outcome}</small>}
                </div>
              ))}
            </div>
            <div className="fl-actions">
              <button
                className="fl-btn"
                disabled={!tasks.length}
                onClick={() => {
                  reset();
                  select([...new Set(tasks.map((t) => t.hotelId))].map((id) => ({ id, name: id, rooms: null })));
                }}
              >
                Select these hotels
              </button>
              <select
                aria-label="Trial action"
                value={action}
                onChange={(e) => {
                  reset();
                  choose(e.target.value as typeof action);
                }}
              >
                {(["confirm", "revert", "restore"] as const).map((k) => (
                  <option key={k} value={k}>
                    {actions[k]}
                  </option>
                ))}
              </select>
            </div>
          </>
        )}
        <Picker
          call={call}
          targets={targets}
          update={(v) => {
            reset();
            select(v);
          }}
          wireless
          routing
          open={() => {}}
        />
        {!source && (
          <>
            <h3>Gateway settings</h3>
            <p>
              Replace only the sections named in shared. For individual hotels, enter each hotel ID under overrides
              with its own sections. Use dynamic, routes, nat, forwards or mappings. Empty lists remove entries.
              Changes to dynamic routing require authenticated peers. Use public keys only.
            </p>
            <details>
              <summary>Example with a hotel override</summary>
              <pre style={{ overflow: "auto" }}>
                {format({
                  shared: {
                    routes: [{ portId: "port4", destination: "172.25.0.0/24", gateway: "10.20.0.2", metric: 20 }],
                  },
                  overrides: {
                    "pilot-01": { nat: [{ name: "Staff", from: "port5", wan: "port1", address: "192.0.2.3" }] },
                  },
                })}
              </pre>
            </details>
            <textarea
              aria-label="Routing template"
              style={{ width: "100%", fontFamily: "monospace" }}
              rows={10}
              spellCheck={false}
              value={text}
              onChange={(e) => {
                reset();
                edit(e.target.value);
              }}
            />
          </>
        )}
        {preview && (
          <>
            <h3>
              {preview.rows.length} gateways · review by {new Date(preview.review.until).toLocaleTimeString()}
            </h3>
            {preview.rows.map((r) => (
              <details key={r.hotelId}>
                <summary>
                  {r.name} · {r.hotelId} · revision {r.payload.base.slice(0, 10)} · {r.payload.change.action}
                </summary>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(2,minmax(0,1fr))", gap: 12 }}>
                  <pre style={{ overflow: "auto" }}>
                    Current{"\n"}
                    {format(r.before)}
                  </pre>
                  <pre style={{ overflow: "auto" }}>
                    Requested{"\n"}
                    {format(r.rollback ?? r.payload.change.settings ?? r.payload.change)}
                  </pre>
                </div>
              </details>
            ))}
          </>
        )}
        <div className="fl-actions">
          {preview && (
            <button className="fl-btn" onClick={reset}>
              Cancel review
            </button>
          )}
          <button className="fl-btn fl-primary" disabled={!targets.length || targets.length > 100} onClick={run}>
            {busy ? "Checking…" : preview ? actions[action] : "Preview deployment"}
          </button>
        </div>
      </fieldset>
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
