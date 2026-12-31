import { z } from "zod";
import { routing } from "./live-routing.js";
import { routingPreview } from "./routing-preview.js";
import { programs, uses } from "./transit.js";
import { range } from "./ipv4.js";
import type { PortsConfig } from "./types.js";

const scenario = z.strictObject({
  protocol: z.enum(["bgp", "ospf", "rip", "eigrp"]),
  prefix: z.cidrv4(),
  failed: z.array(z.number().int().min(1).max(8)).max(8),
});

// No command runner or writes. Use the same candidate validation and peer
// ordering as the live compiler, including protected and static networks.
export function simulatePolicy(config: PortsConfig, profile: unknown, input: unknown) {
  const parsed = scenario.safeParse(input);
  const policy = routing.safeParse(profile);
  if (!parsed.success || !policy.success || !policy.data.peers)
    return { error: "Choose an authenticated profile, source protocol, network and unavailable peers." };
  const p = policy.data;
  const { forwardFrom, ...candidate } = p;
  const preview = routingPreview(config, candidate);
  if (preview.error) return { error: preview.error };
  const { protocol, prefix, failed } = parsed.data;
  const slots = policy.data.peers.map((_, i) => i + 1);
  if (failed.some((n) => !slots.includes(n)) || new Set(failed).size !== failed.length)
    return { error: "Choose each configured peer at most once." };
  if (range(prefix).value !== range(prefix).start) return { error: "Enter the network address of the prefix." };
  const rows = programs(p);
  const source = rows.find((r) => r.protocol === protocol);
  if (!source) return { error: "Select an enabled source protocol." };
  function run(missing: number[]) {
    const available = (r: (typeof rows)[number]) => slots.filter((n) => uses(r, n - 1) && !missing.includes(n));
    const allowed = source!.imports.includes(prefix);
    const paths = allowed ? available(source!) : [];
    const destinations = rows
      .filter((row) => row.protocol !== protocol)
      .map((row) => {
        const rule = p.redistribute?.some(
          (r) => r.from === protocol && r.to === row.protocol && r.prefixes.includes(prefix),
        );
        const peers = rule && paths.length ? available(row) : [];
        const reason = !paths.length
          ? "No imported route"
          : !rule
            ? "No exact sharing rule"
            : !peers.length
              ? "Destination unavailable"
              : "Permitted";
        return { protocol: row.protocol, peers, reason };
      });
    const unreachable = rows.filter((row) => !available(row).length).flatMap((row) => row.imports);
    return {
      decision: !allowed ? "Denied by import policy" : paths.length ? "Permitted" : "No available source",
      paths,
      preferred: protocol === "bgp" && paths.length ? paths[0] : null,
      destinations,
      unreachable,
    };
  }
  return { simulation: { protocol, prefix, failed, normal: run([]), scenario: run(failed) } };
}
