import { z } from "zod";
const slots = z.array(z.number().int().min(1).max(8)).min(1).max(8).optional();
const family = z.enum(["bgp", "ospf", "rip", "eigrp"]);
const selection = { slots, imports: z.array(z.cidrv4()).min(1).max(64) };
const policies = z
  .array(
    z.strictObject({
      from: family,
      to: z.enum(["bgp", "ospf", "rip"]),
      prefixes: z.array(z.cidrv4()).min(1).max(64),
    }),
  )
  .max(6)
  .optional();
const external = z
  .number()
  .int()
  .min(1)
  .max(4294967294)
  .refine((n) => n !== 23456 && n !== 65535);
const multiFields = {
  slots,
  fast: z.boolean().optional(),
  bfd: z.boolean().optional(),
  bfdAdaptive: z.boolean().optional(),
  bfdIntervalMs: z.union([z.literal(100), z.literal(200)]).optional(),
  additional: z
    .array(
      z.discriminatedUnion("protocol", [
        z.strictObject({
          ...selection,
          protocol: z.literal("bgp"),
          local: external,
          remote: external,
          exports: z.array(z.string().regex(/^(port[1-6]|vlan[1-9]\d{0,3})$/)).max(32),
        }),
        z.strictObject({ ...selection, protocol: z.literal("ospf"), area: z.ipv4() }),
        z.strictObject({ ...selection, protocol: z.literal("rip") }),
        z.strictObject({ ...selection, protocol: z.literal("eigrp"), local: z.number().int().min(1).max(65535) }),
      ]),
    )
    .max(3)
    .optional(),
  redistribute: policies,
};

const address = z.ipv4(),
  cidr = z.cidrv4(),
  port = z.number().int().min(1).max(65535);
const link = z.string().regex(/^(port[1-6]|vlan[1-9]\d{0,3})$/);
const peers = z
  .array(
    z.strictObject({
      endpoint: address,
      publicKey: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
      remote: z.number().int().positive().max(4294967294).optional(),
    }),
  )
  .min(1)
  .max(8)
  .optional();
const common = {
  ...multiFields,
  link,
  peers,
  peer: address,
  imports: z.array(cidr).min(1).max(64),
  forwardFrom: z.array(link).max(32).optional(),
};
const asn = z.number().int().positive().max(4294967294);
const dynamic = z
  .discriminatedUnion("protocol", [
    z.strictObject({
      ...common,
      protocol: z.literal("bgp"),
      local: asn,
      remote: asn,
      exports: z.array(link).max(32),
    }),
    z.strictObject({ ...common, protocol: z.literal("rip") }),
    z.strictObject({ ...common, protocol: z.literal("ospf"), area: address }),
    z.strictObject({ ...common, protocol: z.literal("eigrp"), local: port }),
  ])
  .refine((p) => {
    // Reject an unsafe template before it can enter any site's command queue.
    // The appliance also checks conflicts with its private addressing and services.
    if (p.bfdAdaptive && p.bfdIntervalMs !== 100) return false;
    if (p.bfdIntervalMs && !p.bfd) return false;
    if (!p.additional?.length && !p.redistribute?.length && !p.slots && !p.fast && !p.bfd) return true;
    const peers = p.peers;
    if (
      !peers ||
      peers[0].endpoint !== p.peer ||
      new Set(peers.map((n) => n.endpoint)).size !== peers.length ||
      new Set(peers.map((n) => n.publicKey)).size !== peers.length
    )
      return false;
    const every = peers.map((_, i) => i + 1);
    const rows = [p, ...(p.additional ?? [])].map((row) => ({ ...row, slots: row.slots ?? every }));
    if (
      new Set(rows.map((r) => r.protocol)).size !== rows.length ||
      rows.some((r) => new Set(r.slots).size !== r.slots.length || r.slots.some((n) => n > peers.length)) ||
      every.some((n) => !rows.some((r) => r.slots.includes(n)))
    )
      return false;
    if (p.bfd && !rows.some((row) => row.protocol === "bgp" || row.protocol === "ospf")) return false;
    const ranges = rows
      .flatMap((row) => row.imports)
      .map((prefix) => {
        const [ip, bits] = prefix.split("/");
        const start = ip.split(".").reduce((v, n) => v * 256 + Number(n), 0);
        return { start, size: 2 ** (32 - Number(bits)) };
      })
      .sort((a, b) => a.start - b.start);
    if (
      ranges.some(
        ({ start, size }, i) =>
          size > 2 ** 24 || start % size !== 0 || (i > 0 && ranges[i - 1].start + ranges[i - 1].size > start),
      )
    )
      return false;
    const edges = new Map<string, string[]>();
    const reaches = (a: string, b: string): boolean => a === b || !!edges.get(a)?.some((n) => reaches(n, b));
    for (const rule of p.redistribute ?? []) {
      const from = rows.find((r) => r.protocol === rule.from),
        to = rows.find((r) => r.protocol === rule.to);
      const next = edges.get(rule.from) ?? [];
      if (
        !from ||
        !to ||
        from.slots.some((n) => to.slots.includes(n)) ||
        new Set(rule.prefixes).size !== rule.prefixes.length ||
        rule.prefixes.some((n) => !from.imports.includes(n)) ||
        next.includes(rule.to) ||
        reaches(rule.to, rule.from)
      )
        return false;
      edges.set(rule.from, [...next, rule.to]);
    }
    return true;
  }, "Check peer assignments, distinct imports and exact, one-way redistribution.");
const name = z.string().min(1).max(40),
  wan = z.string().regex(/^port[1-6]$/);
const sources = z
  .array(z.union([address, cidr]))
  .min(1)
  .max(32)
  .optional();
const ports = z
  .array(z.string().regex(/^[1-9]\d{0,4}(-[1-9]\d{0,4})?$/))
  .min(1)
  .max(32)
  .optional();
// Complete replacement of only these five sections. No port edits, keys or arbitrary config.
export const routes = z.strictObject({
  dynamic: dynamic.nullable(),
  routes: z
    .array(
      z.strictObject({
        portId: wan,
        destination: cidr,
        gateway: address,
        alternate: address.optional(),
        metric: port,
      }),
    )
    .max(64),
  nat: z.array(z.strictObject({ name, from: link, wan: z.union([wan, z.literal("routed"), z.literal("relay")]), address })).max(32),
  forwards: z
    .array(
      z.strictObject({
        name,
        wan: wan.optional(),
        address: address.optional(),
        protocol: z.enum(["tcp", "udp"]),
        port,
        to: address,
        off: z.boolean().optional(),
        targetNetwork: link.optional(),
        toPort: port,
        sources,
      }),
    )
    .max(32),
  mappings: z.array(z.strictObject({ name, wan, address, to: address, tcp: ports, udp: ports, sources })).max(64),
});
const base = z.string().regex(/^[a-f0-9]{64}$/);
export const routingReport = z.strictObject({
  routingWatch: z
    .strictObject({
      online: z.boolean(),
      total: z.number().int().min(0).max(256),
      alerts: z
        .array(
          z.strictObject({
            protocol: family,
            prefix: cidr,
            changes: z.number().int().min(0).max(64),
            last: z.number().int().nonnegative(),
            withdrawn: z.boolean(),
          }),
        )
        .max(16),
    })
    .optional(),
  routingPeers: z
    .array(
      z.strictObject({
        endpoint: address,
        protocol: family.optional(),
        authenticated: z.boolean(),
        bfd: z.enum(["up", "down", "unknown"]).optional(),
        bfdMismatch: z.boolean().optional(),
        bfdDetectMs: z.number().int().min(1).max(918000000).optional(),
        active: z.boolean(),
        established: z.boolean().optional(),
      }),
    )
    .max(32)
    .optional(),
  base,
  settings: routes,
  status: z.enum(["off", "waiting", "learned"]),
  pending: z
    .strictObject({ id: z.guid(), deadline: z.number().int(), central: z.boolean(), rollout: z.guid().optional() })
    .nullable(),
});
export const routingAction = z.strictObject({
  kind: z.literal("routing"),
  base,
  rollout: z.guid().optional(),
  change: z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("apply"), settings: routes }),
    z.strictObject({ action: z.literal("confirm"), changeId: z.guid() }),
    z.strictObject({ action: z.literal("revert"), changeId: z.guid() }),
  ]),
});
type Action = z.infer<typeof routingAction>;
type Report = z.infer<typeof routingReport>;
type State = {
  routingPeers?: unknown;
  routingWatch?: unknown;
  config: Record<string, unknown>;
  base: string;
  routing: string;
  simulation: boolean;
  legacy: boolean;
  pending: null | { id: string; actor: string; deadline: number };
};

export function reportRoutes(s: State) {
  if (s.simulation || s.legacy) return;
  const { dynamic = null, routes = [], nat = [], forwards = [], mappings = [] } = s.config;
  const p = s.pending;
  const result = routingReport.safeParse({
    base: s.base,
    settings: { dynamic, routes, nat, forwards, mappings },
    status: s.routing,
    routingPeers: s.routingPeers,
    routingWatch: s.routingWatch,
    pending: p && {
      id: p.id,
      deadline: p.deadline,
      central: p.actor.startsWith("fleet:"),
      rollout: p.actor.match(/^fleet:\[([0-9a-f-]{36})\]/)?.[1],
    },
  });
  return result.success ? result.data : undefined;
}
export function refusal(current: Report | undefined, c: Action) {
  if (!current || current.base !== c.base) return "Refresh the gateway revision.";
  const p = current.pending;
  if (c.change.action === "apply") {
    if (current.settings.dynamic?.peers && c.change.settings.dynamic && !c.change.settings.dynamic.peers)
      return "Cannot downgrade authenticated routing to plaintext.";
    return p ? "Finish the pending trial first." : null;
  }
  if (!p?.central || (c.rollout && p.rollout !== c.rollout) || p.id !== c.change.changeId || p.deadline <= Date.now())
    return "No matching active fleet trial.";
  if (c.change.action === "confirm" && current.status === "waiting") return "Waiting for a learned route.";
  return null;
}
const call = async (cmd?: unknown) =>
  (await import("../network-config-client.js")).gatewayRequest(
    process.env.NETWORK_CONFIG_SOCKET_PATH ?? "/tmp/network-config-service/network-config.sock",
    cmd,
    "/gateway",
    AbortSignal.timeout(cmd ? 75000 : 3500),
  );
export async function readRoutes() {
  if (process.env.FLEET_ROUTING_ENABLED !== "1") return;
  const res = await call();
  return res.status === 200 ? reportRoutes(res.body as State) : undefined;
}
export async function changeRoutes(c: Action, actor: string, send = call) {
  const fail = (outcome: string) => ({ state: "failed" as const, outcome });
  if (process.env.FLEET_ROUTING_ENABLED !== "1") return fail("Remote routing is disabled.");
  const live = await send();
  if (live.status !== 200) return fail("Gateway unavailable.");
  const s = live.body as State;
  const issue = refusal(reportRoutes(s), c);
  if (issue) return fail(issue);
  const change = c.change;
  const cmd = {
    base: c.base,
    actor: "fleet:" + (c.rollout ? "[" + c.rollout + "]" : "") + actor,
    action: change.action,
  };
  const result =
    change.action === "apply"
      ? await send({
          ...cmd,
          plan: { ...s.config, ...change.settings, dynamic: change.settings.dynamic ?? undefined },
        })
      : await send({ ...cmd, changeId: change.changeId });
  if (result.status !== 200) return fail("Gateway rejected change. Review validation and local history.");
  return {
    state: "completed" as const,
    outcome:
      change.action === "apply"
        ? "Trial active. Confirm before automatic rollback."
        : change.action === "confirm"
          ? "Gateway trial confirmed."
          : "Gateway restored.",
  };
}
