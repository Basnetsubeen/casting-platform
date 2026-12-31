import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { hotelId } from "./access.js";
import { gateway } from "./gateway.js";
import { security } from "../alerts/security.js";

type Tx = Prisma.TransactionClient;
export class Conflict extends Error {}
const family = z.enum(["tv", "cast", "gateway"]);
type Family = z.infer<typeof family>;
const scope = z.string().min(1).max(64),
  revision = z.number().int().min(0);
const settings = z.strictObject({
  enabled: z.boolean(),
  age: z.number().int().min(30).max(180),
  firmware: z.boolean(),
  redundancy: z.boolean(),
  release: z.string().regex(/^(?:\d{1,9}\.\d{1,9}\.\d{1,9})?$/),
});
type Settings = z.infer<typeof settings>;
export const equipmentRule = z.strictObject({ kind: z.literal("equipment"), family, scope, revision, settings });
export const remedy = z.strictObject({
  kind: z.literal("remedy"),
  family,
  site: hotelId,
  endpoint: z.union([z.guid(), z.literal("gateway")]),
  operation: z.enum(["restart", "diagnose", "portal"]),
  evidence: z.string().regex(/^[a-f0-9]{64}$/),
});
export const query = z.strictObject({
  family,
  q: z.string().trim().max(80).default(""),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  site: hotelId.optional(),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});
const key = (family: Family, scope: string) => "equipment:" + family + ":" + scope;
export function ruleKeys(scope: string) {
  return family.options.map((f) => key(f, scope));
}
type Rule = Settings & { scope: string; revision: number };
async function rules(tx: Tx, f: Family) {
  const prefix = key(f, "");
  return new Map(
    (await tx.fleetPolicy.findMany({ where: { id: { startsWith: prefix } }, orderBy: { id: "asc" } })).map((r) => {
      const scope = r.id.slice(prefix.length);
      return [scope, { scope, revision: r.version, ...settings.parse(r.settings) }] as const;
    }),
  );
}
export async function managedEquipment(tx: Tx, units: string[], kind: string) {
  if (kind !== "tv" && kind !== "cast-dongle") return false;
  const f = kind === "cast-dongle" ? "cast" : "tv";
  const map = await rules(tx, f);
  return ["all", ...units].some((u) => map.get(u)?.enabled);
}
function describe(f: Family, s: Settings) {
  return !s.enabled
    ? "Retired"
    : f === "gateway"
      ? "Default deny, guest portal and WAN · " +
        (s.redundancy ? "two healthy uplinks" : "one healthy path") +
        (s.release ? " · OS " + s.release : "") +
        " · " +
        s.age +
        "s"
      : "Online · " + s.age + "s" + (s.firmware ? " · match model firmware targets" : "");
}
export async function policyPlan(tx: Tx, c: z.infer<typeof equipmentRule>) {
  if (c.scope !== "all" && !(await tx.fleetUnit.count({ where: { id: c.scope } })))
    throw new Conflict("Unknown policy scope.");
  const row = await tx.fleetPolicy.findUnique({ where: { id: key(c.family, c.scope) } });
  const old = row ? settings.parse(row.settings) : null;
  if (
    (row?.version ?? 0) !== c.revision ||
    isDeepStrictEqual(old, c.settings) ||
    (!c.settings.enabled && !old?.enabled) ||
    (c.family === "gateway" ? c.settings.firmware : c.settings.redundancy || !!c.settings.release)
  )
    throw new Conflict("Check the current policy and proposed change.");
  return {
    before: { text: old ? describe(c.family, old) : "No policy" },
    after: { text: describe(c.family, c.settings) },
  };
}
export async function saveRule(tx: Tx, c: z.infer<typeof equipmentRule>, actor: { id: string; username: string }) {
  const id = key(c.family, c.scope),
    data = { settings: c.settings, actorId: actor.id, actor: actor.username, version: c.revision + 1 };
  await tx.fleetPolicy.upsert({ where: { id }, create: { id, ...data }, update: data });
}
type Device = {
  id: string;
  room: string | null;
  kind: string;
  platform: string;
  model?: string;
  brand?: string;
  firmware?: string;
  checked: string | null;
  status: string;
};
type Hotel = {
  id: string;
  name: string;
  units: string[];
  accessRevision: number;
  devices: Device[] | null;
  received: Date | null;
  managerDown: boolean;
  supportHeldAt: Date | null;
  healthSimulated: boolean;
  enabled: boolean;
  gate: unknown;
  security: unknown;
  repair: boolean;
  serviceChecks: string[];
  sample: string | null;
};
const recent = (n: number, now: number, age: number) => n <= now + 10000 && n >= now - age * 1000;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const problem = "The target, policy or observation changed. Refresh and review again.";
function assess(
  h: Hotel,
  f: Family,
  d: Device | null,
  r: Rule | undefined,
  versions: Map<string, string>,
  now: number,
) {
  const gatewayDevice = f === "gateway",
    endpoint = d?.id ?? "gateway";
  const fault: string[] = [],
    missing: string[] = [],
    options: z.infer<typeof remedy>["operation"][] = [];
  const age = r?.age ?? 180;
  const fresh = h.received && recent(+h.received, now, age);
  const allowed = r && fresh && h.enabled && !h.supportHeldAt;
  let name = "",
    version = "",
    target = "",
    sample: number | null = null;
  if (gatewayDevice) {
    const gw = gateway.safeParse(h.gate),
      sec = security.safeParse(h.security);
    name = "Gateway";
    if (!fresh || !gw.success || !recent(gw.data.at, now, age)) missing.push("Gateway report missing or stale");
    else {
      const g = gw.data;
      sample = g.at;
      version = g.release ?? "";
      target = r?.release ?? "";
      if (g.internet === "unknown" || g.wanCheck === "stale") missing.push("WAN unverified");
      else if (
        g.internet !== "ok" ||
        g.wanCheck ||
        (g.uplinks.length && !g.uplinks.some((l) => l.active && l.healthy))
      )
        fault.push("WAN unavailable");
      if (r?.redundancy && g.uplinks.filter((l) => l.healthy).length < 2)
        fault.push("Insufficient healthy uplinks");
      if (g.relayCheck === "stale") missing.push("Relay status unverified");
      if (g.relayCheck === "offline") fault.push("Encrypted relay unavailable");
      if (g.relayCheck === "degraded" && r?.redundancy) fault.push("Relay redundancy reduced");
      if (g.ruleCheck) fault.push("Inspection rules need review");
    }
    if (!fresh || !sec.success || !recent(sec.data.at, now, age) || sec.data.firewall === "unknown")
      missing.push("Firewall unverified");
    else if (sec.data.firewall !== "drop") fault.push("Default deny missing");
    const portal = h.serviceChecks.find((s) => s.startsWith("portal-service:"));
    if (!fresh || !recent(Number(h.sample), now, Math.min(age, 90)) || !portal || portal.endsWith(":unknown"))
      missing.push("Guest portal unverified");
    else if (["portal-service:warning", "portal-service:down"].includes(portal)) {
      fault.push(portal.endsWith(":down") ? "Portal down" : "Portal degraded");
      if (allowed && h.repair && gw.success && recent(gw.data.at, now, age) && !gw.data.pendingChange)
        options.push("portal");
    }
  } else if (d) {
    name = [d.brand, d.model].filter(Boolean).join(" ") || d.platform;
    version = d.firmware ?? "";
    target = r?.firmware && d.model ? (versions.get(name) ?? "") : "";
    sample = d.checked ? Date.parse(d.checked) : null;
    if (!fresh || h.managerDown || !sample || !recent(sample, now, age) || d.status === "unknown")
      missing.push("Device check missing or stale");
    else {
      if (d.status !== "online") fault.push("Device " + d.status);
      if (allowed && d.status !== "online" && z.guid().safeParse(d.id).success) {
        options.push("diagnose");
        if (["android-tv", "chromecast"].includes(d.platform)) options.push("restart");
      }
    }
    if (r?.firmware && !target) missing.push("Model target missing");
  }
  if (target && fresh) {
    if (!version) missing.push("Version missing");
    else if (version !== target) fault.push("Version differs");
  }
  const state = !r ? "unassigned" : fault.length ? "drift" : missing.length ? "unknown" : "aligned";
  const evidence = hash([
    h.id,
    h.accessRevision,
    h.healthSimulated,
    r?.scope,
    r?.revision,
    f,
    endpoint,
    d?.room,
    d?.platform,
    name,
    version,
    target,
    fault,
    missing,
  ]);
  const actions = options.map((operation) => ({
    kind: "remedy" as const,
    family: f,
    site: h.id,
    endpoint,
    operation,
    evidence,
  }));
  return {
    endpoint,
    name,
    room: d?.room ?? null,
    version,
    target,
    sample,
    state,
    findings: [...fault, ...missing],
    actions,
  };
}
export async function equipmentReport(tx: Tx, q: z.infer<typeof query>, now: number) {
  const { family: f, site = "", page } = q,
    size = 10;
  const by = await rules(tx, f);
  const versions = new Map((await tx.fleetFirmware.findMany()).map((x) => [x.model, x.version]));
  const rows = await tx.$queryRaw<
    Hotel[]
  >`SELECT id,name,units,"accessRevision",received,"managerDown","supportHeldAt","healthSimulated",
 ("healthReport"->>'repair'='true') AS repair,"serviceChecks","healthReport"->>'at' AS sample,
 "healthReport"->'gateway' AS gate,"healthReport"->'security' AS security,
 inventory->'configuration'->'policy' IS NOT NULL AS enabled,
 CASE WHEN ${f}<>'gateway' THEN inventory->'devices' END AS devices
 FROM "FleetHotel" WHERE "keyHash" IS NOT NULL AND (${site}='' OR id=${site})
 AND strpos(lower(concat_ws(' ',name,id,region)),lower(${q.q}))>0 ORDER BY name,id LIMIT 11 OFFSET ${(page - 1) * size}`;
  const hotels = rows.slice(0, size).map((h) => {
    const r = [...h.units]
      .reverse()
      .concat("all")
      .map((u) => by.get(u))
      .find((rule) => rule?.enabled);
    const records =
      f === "gateway" ? [null] : (h.devices ?? []).filter((d) => d.kind === (f === "tv" ? "tv" : "cast-dongle"));
    const all = records.map((d) => assess(h, f, d, r, versions, now));
    const drift = all.filter((d) => d.state === "drift").length,
      unknown = all.filter((d) => d.state === "unknown").length;
    const rank: Record<string, number> = { drift: 0, unknown: 1, unassigned: 2, aligned: 3 };
    all.sort((a, b) => rank[a.state] - rank[b.state] || a.endpoint.localeCompare(b.endpoint));
    return {
      id: h.id,
      name: h.name,
      simulated: h.healthSimulated,
      scope: r?.scope,
      held: !!h.supportHeldAt,
      enabled: h.enabled,
      total: all.length,
      drift,
      unknown,
      rows: all.slice(q.offset, q.offset + (site ? 25 : 3)),
    };
  });
  return { hotels, more: rows.length > size, rules: [...by.values()] };
}
export async function remedyPlan(tx: Tx, c: z.infer<typeof remedy>, now: Date) {
  const [h] = await tx.$queryRaw<
    Hotel[]
  >`SELECT id,name,units,"accessRevision",received,"managerDown","supportHeldAt","healthSimulated",
 ("healthReport"->>'repair'='true') AS repair,"serviceChecks","healthReport"->>'at' AS sample,
 "healthReport"->'gateway' AS gate,"healthReport"->'security' AS security,
 inventory->'configuration'->'policy' IS NOT NULL AS enabled,inventory->'devices' AS devices
 FROM "FleetHotel" WHERE id=${c.site} AND "keyHash" IS NOT NULL FOR UPDATE`;
  if (!h || (await tx.siteLicense.count({ where: { hotelId: c.site, expires: { lte: now } } })))
    throw new Conflict(problem);
  const by = await rules(tx, c.family),
    r = [...h.units]
      .reverse()
      .concat("all")
      .map((u) => by.get(u))
      .find((rule) => rule?.enabled);
  const d = (h.devices ?? []).find((d) => d.id === c.endpoint) ?? null;
  if (
    !r ||
    (c.family === "gateway"
      ? c.endpoint !== "gateway"
      : !d || d.kind !== (c.family === "tv" ? "tv" : "cast-dongle"))
  )
    throw new Conflict(problem);
  const row = assess(
    h,
    c.family,
    d,
    r,
    new Map((await tx.fleetFirmware.findMany()).map((x) => [x.model, x.version])),
    +now,
  );
  if (!row.actions.some((a) => isDeepStrictEqual(a, c))) throw new Conflict(problem);
  const command =
    c.operation === "portal"
      ? {
          kind: "repair" as const,
          service: "portal-service",
          simulated: h.healthSimulated,
          version: r.revision,
          incident: c.evidence,
        }
      : {
          kind: c.operation,
          device: c.endpoint,
          room: row.room,
          ...(c.operation === "restart" ? { confirmed: true } : {}),
        };
  return {
    before: {
      text: [h.name, row.name, row.room && "Room " + row.room, row.endpoint, ...row.findings]
        .filter(Boolean)
        .join(" · "),
    },
    after: {
      text:
        c.operation === "portal"
          ? "Recover guest portal"
          : c.operation === "restart"
            ? "Restart device"
            : "Run diagnostics",
    },
    command,
  };
}
