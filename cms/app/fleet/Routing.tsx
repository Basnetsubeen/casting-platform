import { RoutingHealth } from "../components/gateway/RoutingHealth";
import { useState } from "react";

import type { State } from "../lib/gateway";
export type RoutingState = Pick<State, "routingPeers" | "routingWatch"> & {
  base: string;
  status: "off" | "waiting" | "learned";
  settings: Record<string, unknown>;
  pending: null | { id: string; central: boolean; deadline: number };
};
const format = (value: unknown) => JSON.stringify(value, null, 2);

export function Routing({
  state,
  active,
  refresh,
  submit,
}: {
  state?: RoutingState;
  active: boolean;
  refresh: () => void;
  submit: (title: string, message: string, payload: object) => void;
}) {
  const [draft, edit] = useState<{ base: string; text: string }>();
  const [preview, review] = useState(false);
  if (!state)
    return (
      <p>
        This hotel hasn’t reported routing controls. Check local opt-in, gateway availability and service versions.
      </p>
    );
  const { settings, base, status, pending } = state;
  const text = draft?.text ?? format(settings);
  let candidate: Record<string, unknown> | undefined;
  try {
    const parsed = JSON.parse(text);
    if (parsed && Object.keys(parsed).sort().join() === Object.keys(settings).sort().join()) candidate = parsed;
  } catch {
    /* The document is still being typed. */
  }
  const changes = candidate && Object.keys(settings).filter((k) => format(settings[k]) !== format(candidate![k]));
  const stale = draft && draft.base !== base;
  const request = (action: string) => {
    const change = pending ? { action, changeId: pending.id } : { action, settings: candidate };
    submit(
      action === "apply" ? "Start trial" : action === "confirm" ? "Keep changes" : "Restore previous settings",
      pending
        ? "Trial " + pending.id.slice(0, 8)
        : "Replace " +
            changes?.join(", ") +
            ". Reconnect and confirm within two minutes or the previous configuration returns.",
      { kind: "routing", base, change },
    );
  };
  return (
    <section>
      <div className="fl-actions">
        <h3>Gateway revision {base.slice(0, 10)}</h3>
        <span>Dynamic route · {status}</span>
        <button className="fl-btn" onClick={refresh}>
          Refresh
        </button>
      </div>
      <RoutingHealth state={state} />
      {pending ? (
        <>
          <p role="status">
            {pending.central ? "Fleet" : "Local"} trial · automatic rollback at{" "}
            {new Date(pending.deadline).toLocaleTimeString()}
          </p>
          <pre style={{ overflow: "auto" }}>{format(settings)}</pre>
          {pending.central && (
            <div className="fl-actions">
              <button
                className="fl-btn fl-primary"
                disabled={!active || status === "waiting" || pending.deadline <= Date.now()}
                onClick={() => request("confirm")}
              >
                Keep changes
              </button>
              <button className="fl-btn" disabled={!active} onClick={() => request("revert")}>
                Revert now
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <p>
            Edit static routes, the transit peer, source addresses, port forwards and one-to-one mappings. Empty
            arrays remove those entries. The hotel checks the complete plan before starting a trial.
          </p>
          <textarea
            aria-label="Gateway configuration JSON"
            rows={15}
            style={{ width: "100%", fontFamily: "monospace" }}
            spellCheck={false}
            value={text}
            onChange={(e) => {
              edit({ base: draft?.base ?? base, text: e.target.value });
              review(false);
            }}
          />
          {stale ? (
            <p role="alert">A new revision arrived. Reset before editing.</p>
          ) : (
            !candidate && <p role="alert">Enter valid JSON with the original five sections.</p>
          )}
          {preview &&
            changes &&
            !stale &&
            changes.map((key) => (
              <div key={key}>
                <h4>{key}</h4>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(2,minmax(0,1fr))", gap: 16 }}>
                  <pre style={{ overflow: "auto" }}>
                    Current{"\n"}
                    {format(settings[key])}
                  </pre>
                  <pre style={{ overflow: "auto" }}>
                    Proposed{"\n"}
                    {format(candidate![key])}
                  </pre>
                </div>
              </div>
            ))}
          <div className="fl-actions">
            <button
              className="fl-btn"
              onClick={() => {
                edit(undefined);
                review(false);
              }}
            >
              Reset editor
            </button>
            <button
              className="fl-btn fl-primary"
              disabled={!active || stale || !changes?.length}
              onClick={() => (preview ? request("apply") : review(true))}
            >
              {preview ? "Start timed trial" : "Review differences"}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
