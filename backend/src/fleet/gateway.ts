import { effectiveThreats, ruleProblem } from "../alerts/inspection.js";
import { z } from "zod";

/**
 * What a hotel's gateway tells the hub. Every value is a number or a word from a fixed list: no address,
 * switch name, guest detail or free text can get in, so it is also safe to hand to the assistant.
 */
const int = (max: number) => z.number().int().min(0).max(max);
const port = z.enum(["port1", "port2", "port3", "port4", "port5", "port6", "port7", "port8"]);
export const services = ["casting-proxy", "portal-service", "iptv-hls", "backend", "tv-landing", "dnsmasq", "nftables", "systemd-networkd",
  "network-config-service", "device-manager", "cms", "pms-service", "iptv-probe", "security-service"] as const;
const problem = z.strictObject({
  id: z.enum(["firewall", "program", "files", "disk", "memory", "inspection", "infected", "pair", "internet", "heat:Processor", "heat:Storage",
    ...port.options.map((p) => `port:${p}` as const), ...services.map((s) => `service:${s}` as const)]),
  level: z.enum(["alarm", "fault", "offline", "attention"]),
});
const socket = z.strictObject({
  id: port,
  role: z.enum(["WAN", "HOTSPOT", "VLAN_TRUNK", "CORPORATE", "SPARE", "IPTV", "PMS", "LAN", "MGMT", "PAIR"]),
  light: z.enum(["ok", "attention", "lost", "off", "absent"]),
  cause: z.enum(["lost", "drops", "damaged", "slow", "weak"]).optional(),
  speed: int(1_000_000), devices: int(100_000).nullable(),
  mbpsIn: z.number().min(0).max(1_000_000).nullable(), mbpsOut: z.number().min(0).max(1_000_000).nullable(),
});
const hour = z.strictObject({ at: z.number().int().positive(), checks: int(10_000), failed: int(10_000), ms: int(60_000).nullable() });
const uplink = z.strictObject({ id: port, healthy: z.boolean(), active: z.boolean(), latencyMs: int(60_000).nullable() });
const heat = z.strictObject({ name: z.enum(["Processor", "Storage"]), celsius: int(200), limit: int(200) });
const inspection = z.strictObject({
  state: z.enum(["off", "starting", "running", "down"]), threats: z.enum(["off", "watch", "block"]), infected: int(100_000), isolated: int(100_000),
});
const once = <T extends { id: string }>(rows: T[]) => new Set(rows.map((r) => r.id)).size === rows.length;
export const gateway = z.strictObject({
  at: z.number().int().positive(),
  light: z.enum(["healthy", "starting", "working", "attention", "offline", "fault", "alarm", "unknown", "locate"]),
  internet: z.enum(["ok", "names", "down", "unknown"]), latencyMs: int(60_000).nullable(), hours: z.array(hour).max(25),
  ports: z.array(socket).max(7).refine(once), uplinks: z.array(uplink).max(7).refine(once), problems: z.array(problem).max(40).refine(once),
  heat: z.array(heat).max(2), uptimeSeconds: int(2_147_483_647),
  release: z.string().regex(/^\d{1,9}\.\d{1,9}\.\d{1,9}$/).nullable(),
  changedAt: z.number().int().positive().nullable(), pendingChange: z.boolean(),
  relayCheck: z.enum(["stale", "offline", "degraded"]).optional(),
  wanCheck: z.enum(["stale", "routing", "inactive", "limits"]).optional(),
  ruleCheck: z.enum(["clock", "stale", "missing", "rejected", "reload", "empty", "partial"]).optional(),
  inspection: inspection.nullable(), simulated: z.literal(true).optional(),
});
export type Gateway = z.infer<typeof gateway>;

type Loose = Record<string, any>;
/** Keeps the entries this version understands, so one new kind of problem can't stop a hotel's whole report. */
const known = <T,>(shape: z.ZodType<T>, rows: unknown): T[] =>
  (Array.isArray(rows) ? rows : []).flatMap((row) => { const r = shape.safeParse(row); return r.success ? [r.data] : []; });

/** Builds the report from the three host services. Undefined when the device can't say how it is. */
export async function gatewaySample(read: (service: "device" | "network" | "security") => Promise<unknown>, clock = Date.now): Promise<Gateway | undefined> {
  const [device, network, security] = await Promise.all((["device", "network", "security"] as const).map((s) => read(s).catch(() => null))) as (Loose | null)[];
  if (!device) return;
  const hours = new Map<number, { at: number; checks: number; failed: number; sum: number; n: number }>();
  for (const b of device.internet?.history ?? []) {
    const at = Math.floor(b.at / 3_600_000) * 3_600_000, h = hours.get(at) ?? { at, checks: 0, failed: 0, sum: 0, n: 0 };
    h.checks += b.checks; h.failed += b.failed;
    if (b.ms !== null) { h.sum += b.ms * b.checks; h.n += b.checks; }
    hours.set(at, h);
  }
  const now = clock();
  const links: Loose[] = Array.isArray(network?.uplinks?.links) ? network.uplinks.links : [];
  const wans: Loose[] = network?.config?.ports?.filter((p: Loose) => p.role === "WAN") ?? [];
  const monitored = wans.length > 1 || wans[0]?.uplink || links.length;
  const latest = Math.min(now, network?.sampledAt ?? now);
  const incomplete = !network || (monitored && (
    (wans.length && (wans.length !== links.length || wans.some(p => !links.some(l => l.id === p.portId)))) ||
    new Set(links.map(l => l.id)).size !== links.length ||
    links.some(l => !Number.isInteger(l.checked) || l.checked < now - 15_000 || l.checked > latest)
  ));
  const wanCheck = network?.simulation ? undefined : incomplete ? "stale" : network?.uplinks?.error ? "routing"
    : !links.length || links.some(l => l.healthy && l.active) ? undefined
    : links.some(l => l.active) ? "limits" : "inactive";
  const pair = network?.relay;
  const relayCheck = network?.simulation || (!pair && !network?.relayExpected) ? undefined
    : !pair || pair.stale || !Number.isInteger(pair.at) || pair.at > now || now - pair.at > 3000
      || !Array.isArray(pair.paths) || ![4,6].includes(pair.paths.length) ? "stale"
    : !pair.ready || !pair.paths[pair.active]?.healthy ? "offline"
    : pair.paths.every((p: Loose) => p?.healthy === true) ? undefined : "degraded";
  const parsed = gateway.safeParse({
    relayCheck,
    wanCheck, ruleCheck: security?.state === "running" ? ruleProblem(security, now) : undefined,
    at: device.checkedAt, light: device.light?.state, internet: device.internet?.state, latencyMs: device.internet?.latencyMs ?? null,
    hours: [...hours.values()].slice(-25).map(({ at, checks, failed, sum, n }) => ({ at, checks, failed, ms: n ? Math.round(sum / n) : null })),
    ports: known(socket, device.ports?.map((p: Loose) => ({ id: p.id, role: p.role, light: p.light, cause: p.cause, speed: p.speed, devices: p.devices, mbpsIn: p.mbpsIn, mbpsOut: p.mbpsOut }))),
    problems: known(problem, device.problems?.map((p: Loose) => ({ id: p.id, level: p.level }))),
    heat: known(heat, device.heat?.map((h: Loose) => ({ name: h.name, celsius: h.celsius, limit: h.limit }))),
    uplinks: known(uplink, (incomplete ? [] : links).map((l: Loose) => ({ id: l.id, healthy: l.healthy, active: l.active, latencyMs: l.latency === null ? null : Math.round(l.latency) }))),
    uptimeSeconds: device.uptimeSeconds, release: /^\d+\.\d+\.\d+$/.test(device.release ?? "") ? device.release : null,
    changedAt: network?.history?.find((h: Loose) => h.event === "Confirmed")?.time ?? null, pendingChange: !!network?.pending,
    inspection: security ? { state: security.state, threats: effectiveThreats(security), infected: security.infected, isolated: security.isolated?.length } : null,
    ...(network?.simulation ? { simulated: true } : {}),
  });
  return parsed.success ? parsed.data : undefined;
}
