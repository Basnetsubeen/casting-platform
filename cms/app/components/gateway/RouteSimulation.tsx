import { useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { GATEWAY } from "./GatewayProvider";
import { Pick, Text } from "./kit";

type Decision = {
  decision: string;
  paths: number[];
  preferred: number | null;
  destinations: { protocol: string; peers: number[]; reason: string }[];
  unreachable: string[];
};
type Outcome = { prefix: string; protocol: string; normal: Decision; scenario: Decision };
type Source = { protocol: string; imports: string[] };
export function RouteSimulation({
  sources,
  profile,
  endpoints,
  base,
}: {
  sources: Source[];
  profile: object;
  endpoints: string[];
  base?: string;
}) {
  const { token } = useCmsAuth();
  const [selected, choose] = useState("");
  const source = sources.find((row) => row.protocol === selected) ?? sources[0];
  const [prefix, edit] = useState<string>();
  const [down, toggle] = useState<number[]>([]);
  const [busy, wait] = useState(false);
  const [result, show] = useState<{ key: string; simulation?: Outcome; error?: string }>();
  const scenario = {
    protocol: source.protocol,
    prefix: prefix ?? source.imports[0] ?? "",
    failed: down.filter((slot) => slot <= endpoints.length),
  };
  const key = JSON.stringify([profile, base, scenario]);
  async function simulate() {
    wait(true);
    try {
      const { simulation } = await api<{ simulation: Outcome }>(token!, GATEWAY + "/routing-preview", {
        method: "POST",
        body: { profile, scenario },
      });
      if (!simulation) throw new Error("The gateway needs a service update before it can simulate routes.");
      show({ key, simulation });
    } catch (e) {
      show({ key, error: (e as Error).message });
    } finally {
      wait(false);
    }
  }
  return (
    <details style={{ marginBlock: 18 }}>
      <summary>Simulate routing policy</summary>
      <p>
        Test an advertised network and take peers offline in the model. The gateway stays unchanged. Each available
        source peer is assumed to offer the prefix. Firewall permissions and remote routing metrics are outside this
        check.
      </p>
      <Pick
        label="Source protocol"
        value={source.protocol}
        options={sources.map((row) => [row.protocol, row.protocol.toUpperCase()])}
        onChange={(next) => {
          choose(next);
          edit(undefined);
        }}
      />
      <Text label="Test prefix" value={scenario.prefix} onChange={edit} />
      <fieldset style={{ marginBlock: 12 }}>
        <legend>Simulated outages</legend>
        {endpoints.map((ip, i) => (
          <label key={i} style={{ display: "inline-block", marginRight: 16 }}>
            <input
              type="checkbox"
              checked={scenario.failed.includes(i + 1)}
              onChange={(e) =>
                toggle(e.target.checked ? [...scenario.failed, i + 1] : scenario.failed.filter((n) => n !== i + 1))
              }
            />{" "}
            Peer {i + 1} · {ip || "Address required"}
          </label>
        ))}
      </fieldset>
      <button type="button" className="btn" disabled={!scenario.prefix || busy} onClick={simulate}>
        Run simulation
      </button>
      {key === result?.key && (
        <div aria-live="polite">
          {result.error && <p role="alert">{result.error}</p>}
          {result.simulation && (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,230px),1fr))",
                gap: 12,
              }}
            >
              {[result.simulation.normal, result.simulation.scenario].map((d, index) => (
                <div
                  key={index}
                  style={{ padding: 14, border: "1px solid currentColor", borderRadius: 10, marginTop: 12 }}
                >
                  <strong>{index ? "With selected outages" : "All peers available"}</strong>
                  <p>
                    {d.decision}
                    {d.paths.length ? " · Peers " + d.paths.join(", ") : ""}
                  </p>
                  {d.preferred && <p>Preferred BGP peer {d.preferred}</p>}
                  {d.destinations.map((dest) => (
                    <p key={dest.protocol}>
                      → {dest.protocol.toUpperCase()} · {dest.reason}
                      {dest.peers.length ? " · Peers " + dest.peers.join(", ") : ""}
                    </p>
                  ))}
                  {!!d.unreachable.length && (
                    <details>
                      <summary>{d.unreachable.length} imports without a path</summary>
                      {d.unreachable.join(", ")}
                    </details>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </details>
  );
}
