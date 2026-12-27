import type { State } from "../../lib/gateway";
export function RoutingHealth({ state }: { state?: Pick<State, "routingWatch" | "routingPeers"> }) {
  const watch = state?.routingWatch;
  return (
    <>
      {watch && (
        <div role={watch.total || !watch.online ? "alert" : "status"}>
          <strong>{watch.online ? "Route monitoring active" : "Route monitoring unavailable"}</strong>
          {watch.total > 0 && (
            <>
              {" "}
              · {watch.total} unstable {watch.total === 1 ? "route" : "routes"}
              {watch.alerts.map((a) => (
                <p key={a.protocol + a.prefix}>
                  {a.protocol.toUpperCase()} · <code>{a.prefix}</code> · {a.changes >= 64 ? "64+" : a.changes} changes
                  in 2 min · {a.withdrawn ? "Withdrawn" : "Last seen installed"} ·{" "}
                  {new Date(a.last).toLocaleTimeString()}
                </p>
              ))}
              {watch.total > watch.alerts.length && (
                <p>Showing {watch.alerts.length} affected routes. Check gateway history for the full list.</p>
              )}
            </>
          )}
        </div>
      )}
      {state?.routingPeers?.map((p) => (
        <p key={p.protocol + "-" + p.endpoint}>
          <strong>
            {p.protocol?.toUpperCase()} {p.endpoint}
          </strong>{" "}
          · {p.authenticated ? "Authenticated" : "No recent handshake"}
          {p.bfd && <strong> · BFD {p.bfd}</strong>}
          {p.bfdDetectMs && <> · Detection timer {p.bfdDetectMs} ms</>}
          {p.bfdMismatch && (
            <strong role="alert"> · Check both routers against the selected BFD intervals and multipliers</strong>
          )}
          {p.established === undefined ? "" : p.established ? " · Adjacency ready" : " · Waiting for routing updates"}
          {p.active ? " · First prefix in use" : ""}
        </p>
      ))}
    </>
  );
}
