import { routingAction, routingReport } from "./routing.js";
import { snapshot } from "./wireless.js";
import { action, marks } from "./editions.js";
import { z } from "zod";
import { parseSource } from "../iptv/source.js";
import { siteTask } from "./site-actions.js";

export const policyId = "tablet-media";
export const policy = z
  .object({
    tv: z.boolean(),
    radio: z.boolean(),
    cast: z.boolean(),
    version: z.number().int().positive(),
  })
  .strict();
export const defaults = { tv: true, radio: true, cast: true, version: 1 };
const version = z.number().int().min(1).max(2147483646);
const address = z
  .string()
  .trim()
  .max(128)
  .refine((v) => !!parseSource(v), "Use a UDP or RTP multicast address and port")
  .transform((v) => parseSource(v)!);
export const entry = z
  .object({
    number: z.number().int().min(1).max(9999),
    name: z.string().trim().min(1).max(80),
    kind: z.enum(["TV", "RADIO"]),
    source: address,
    backupSource: address.nullable(),
    guideId: z.string().trim().min(1).max(128).nullable(),
    isActive: z.boolean(),
  })
  .strict();
const channelId = z.string().min(1).max(100);
export const configuration = z
  .object({
    routing: routingReport.optional(),
    channels: z.array(entry.extend({ id: channelId, version })).max(9999),
    policy,
    publishing: marks.optional(),
    displays: z.array(z.strictObject({
      ref: z.string().regex(/^[0-9a-f]{32}$/), revision: z.number().int().positive(),
      total: z.number().int().nonnegative(), confirmed: z.number().int().nonnegative(),
      offline: z.number().int().nonnegative(), resetting: z.number().int().nonnegative(),
    }).refine(r => r.confirmed + r.offline + r.resetting <= r.total)).max(5000)
      .refine(rows => new Set(rows.map(r => r.ref)).size === rows.length).optional(),
    wifi: snapshot.optional(),
  })
  .strict();
export type Configuration = z.infer<typeof configuration>;
const device = z.object({ device: z.guid(), room: z.string().min(1).max(128).nullable() }).strict();
export const operation = z
  .discriminatedUnion("kind", [
    routingAction,
    device.extend({ kind: z.literal("diagnose") }),
    device.extend({ kind: z.literal("restart"), confirmed: z.literal(true) }),
    z.object({ kind: z.literal("create"), channel: entry }).strict(),
    z.object({ kind: z.literal("edit"), id: channelId, version, channel: entry }).strict(),
    z.object({ kind: z.literal("remove"), id: channelId, version, confirmed: z.literal(true) }).strict(),
    z.object({ kind: z.literal("policy"), settings: policy }).strict(),
  ])
  .superRefine((c, ctx) => {
    if ("channel" in c && c.channel.source === c.channel.backupSource)
      ctx.addIssue({ code: "custom", message: "The backup must differ from the primary source." });
  });
export type Operation = z.infer<typeof operation>;
// Internal only. Deliberately excluded from the public operation schema.
export const repairService = z.enum(["feeds","iptv-probe","iptv-hls","portal-service"]);
export const repair = z.strictObject({
  kind: z.literal("repair"), service: repairService, simulated: z.boolean(),
  version: z.number().int().positive(), incident: z.string().min(1).max(80),
});
export type Repair = z.infer<typeof repair>;
export const delivery = z
  .object({
    id: z.guid(),
    hotelId: z.string(),
    actor: z.string().min(1).max(80),
    expires: z.string().datetime(),
    payload: z.union([operation, action, repair, siteTask]),
  })
  .strict();
export const result = z
  .object({
    id: z.guid(),
    state: z.enum(["completed", "failed", "unconfirmed"]),
    outcome: z
      .string()
      .min(1)
      .max(300)
      .regex(/^[a-zA-Z0-9 .,:()-]+$/),
    // Site staff reads only. The hub keeps it in memory for the asking account; see site-actions.ts.
    data: z.unknown().optional(),
  })
  .strict();
export type Outcome = Omit<z.infer<typeof result>, "id">;
export const historyFields = {
  id: true,
  actor: true,
  kind: true,
  target: true,
  state: true,
  created: true,
  claimed: true,
  finished: true,
  outcome: true,
} as const;
