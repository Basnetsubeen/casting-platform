import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { Prisma, PrismaClient } from "@prisma/client";
import { DEFAULT_PORTAL_SETTINGS } from "../wifi.js";
import { planBody, portalBody } from "../wifi-schema.js";

const nameKey = (name: string) => name.trim().toLowerCase();
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const assetId = z.string().regex(/^wf-[a-f0-9]{64}$/);
const template = planBody
  .omit({ isFreePlan: true, active: true })
  .extend({
    use: z.enum(["free", "room", "code"]),
  })
  .strict();

// A design is a patch. Omitted keys, including the local SSID, remain property-specific.
export const wireless = z
  .object({
    design: portalBody
      .omit({ roomPlanId: true, networkName: true, hotelName: true })
      .extend({
        logoAssetId: assetId.nullable().optional(),
        backgroundAssetId: assetId.nullable().optional(),
      })
      .strict(),
    plans: z.array(template).max(24),
  })
  .strict()
  .superRefine(({ design, plans }, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    if (!plans.length && !Object.keys(design).length) issue("Choose a design change or add a Wi-Fi plan.");
    if (new Set(plans.map((p) => nameKey(p.name))).size !== plans.length)
      issue("Use distinct Wi-Fi plan names.");
    for (const use of ["free", "room"])
      if (plans.filter((p) => p.use === use).length > 1) issue("Choose only one " + use + " plan.");
  });
export type Wireless = z.infer<typeof wireless>;
const savedPlan = planBody
  .required()
  .extend({ id: z.string().min(1).max(64) })
  .strict();
export const snapshot = z
  .object({
    portal: portalBody.required().strict(),
    plans: z.array(savedPlan).max(500),
    revision: z.number().int().nonnegative(),
  })
  .strict();
export const transition = z.object({ before: snapshot, after: snapshot }).strict();
export type Snapshot = z.infer<typeof snapshot>;
export type Transition = z.infer<typeof transition>;
const order = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id === b.id ? 0 : 1);
const revisionKey = "fleet-wifi-revision";

export async function readWireless(db: Prisma.TransactionClient): Promise<Snapshot> {
  const configs = await db.siteConfig.findMany({ where: { id: { in: ["portal", revisionKey] } } });
  const value = (id: string) => configs.find((c) => c.id === id)?.payload;
  const plans = await db.wifiPlan.findMany({
    select: {
      id: true,
      name: true,
      downKbps: true,
      upKbps: true,
      maxDevices: true,
      durationMinutes: true,
      isFreePlan: true,
      active: true,
    },
  });
  return snapshot.parse({
    portal: { ...DEFAULT_PORTAL_SETTINGS, ...portalBody.parse(value("portal") ?? {}) },
    plans: plans.sort(order),
    revision: value(revisionKey) ?? 0,
  });
}

export function projectWireless(hotel: string, before: Snapshot, patch: Wireless): Snapshot {
  const portal = { ...before.portal, ...patch.design };
  const plans = before.plans.map((p) => ({ ...p }));
  for (const { use, ...data } of [...patch.plans].sort(
    (a, b) => Number(b.use === "free") - Number(a.use === "free"),
  )) {
    const key = nameKey(data.name);
    const matching = plans.filter((p) => nameKey(p.name) === key);
    if (matching.length > 1)
      throw Error("Multiple plans named " + data.name + ". Rename duplicates locally.");
    const old = matching[0];
    const id = old?.id ?? "wf-" + hash(JSON.stringify([hotel, key, before.revision])).slice(0, 32);
    if (!old && plans.some((p) => p.id === id)) throw Error("Plan identifier conflict.");
    if (use === "free") for (const p of plans) p.isFreePlan = false;
    // Code access should not silently repurpose a hotel's current free or room plan.
    if (old && use === "code" && (old.isFreePlan || portal.roomPlanId === old.id))
      throw Error(data.name + " is assigned to free or room access. Choose another name.");
    const next = { ...data, id, active: true, isFreePlan: use === "free" || !!old?.isFreePlan };
    if (old) Object.assign(old, next);
    else plans.push(next);
    if (use === "room") portal.roomPlanId = id;
  }
  if (plans.length > 500) throw Error("Too many Wi-Fi plans.");
  if (portal.methodRoom && !plans.some((p) => p.id === portal.roomPlanId && p.active))
    throw Error("Room sign-in needs an active room plan.");
  if (portal.methodTerms && !portal.termsText.trim()) throw Error("Enter terms of use.");
  const free = plans.filter((p) => p.active && p.isFreePlan);
  if (free.length > 1) throw Error("Select one free plan.");
  if (portal.methodTerms && patch.design.methodTerms && !free.length)
    throw Error("Add a free plan to offer terms-based access.");
  if (!portal.methodCode && !portal.methodRoom && !(portal.methodTerms && free.length))
    throw Error("Keep an available sign-in method.");
  return { portal, plans: plans.sort(order), revision: before.revision + 1 };
}

export const imageBody = z
  .object({
    mime: z.enum(["image/png", "image/jpeg", "image/webp"]),
    dataBase64: z
      .string()
      .min(12)
      .max(5592408)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  })
  .strict();
export const images = z.array(imageBody).max(2);
export function decodeImage(input: z.infer<typeof imageBody>) {
  const data = Buffer.from(input.dataBase64, "base64");
  const mime = input.mime;
  const valid =
    mime === "image/png"
      ? data.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
      : mime === "image/jpeg"
        ? data.subarray(0, 3).toString("hex") === "ffd8ff"
        : data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP";
  if (!valid || data.length > 4194304) throw Error("Invalid or oversized Wi-Fi artwork.");
  return { id: "wf-" + hash(data), mime, data };
}
export const artIds = (patch: Wireless) =>
  Array.from(
    new Set([patch.design.logoAssetId, patch.design.backgroundAssetId].filter((id): id is string => !!id)),
  );

type Job = { restore: string | null; wifi: Transition; change: Wireless; art: z.infer<typeof images> };
export async function applyWireless(db: PrismaClient, hotelId: string, id: string, job: Job) {
  return db.$transaction(
    async (tx) => {
      const current = await readWireless(tx);
      if (!isDeepStrictEqual(current, job.wifi.before)) throw Error("Wi-Fi changed");
      let next: Snapshot;
      if (job.restore) {
        const receipt = await tx.fleetTask.findFirstOrThrow({
          where: { id: job.restore, hotelId, state: "completed", kind: "publish" },
          select: { prior: true },
        });
        const original = transition.parse(receipt.prior);
        if (!isDeepStrictEqual(current, original.after)) throw Error("Newer release");
        next = { ...original.before, revision: current.revision + 1 };
      } else {
        next = projectWireless(hotelId, current, job.change);
        const assets = job.art.map(decodeImage);
        for (const key of artIds(job.change)) {
          const asset = assets.find((a) => a.id === key);
          if (!asset) throw Error("Missing artwork");
          await tx.portalAsset.upsert({ where: { id: key }, create: asset, update: {} });
        }
      }
      if (!isDeepStrictEqual(next, job.wifi.after)) throw Error("Preview mismatch");
      const remove = current.plans.filter((p) => !next.plans.some((n) => n.id === p.id)).map((p) => p.id);
      if (remove.length) {
        const where = { planId: { in: remove } };
        if ((await tx.wifiCode.count({ where })) || (await tx.wifiSession.count({ where })))
          throw new PlanInUse();
        await tx.wifiPlan.deleteMany({ where: { id: { in: remove } } });
      }
      for (const plan of next.plans) {
        const previous = current.plans.find((p) => p.id === plan.id);
        if (isDeepStrictEqual(previous, plan)) continue;
        if (previous) await tx.wifiPlan.update({ where: { id: plan.id }, data: plan });
        else await tx.wifiPlan.create({ data: plan });
      }
      if (!isDeepStrictEqual(current.portal, next.portal)) {
        await tx.siteConfig.upsert({
          where: { id: "portal" },
          create: { id: "portal", payload: next.portal },
          update: { payload: next.portal },
        });
      }
      await tx.siteConfig.upsert({
        where: { id: revisionKey },
        create: { id: revisionKey, payload: next.revision },
        update: { payload: next.revision },
      });
      const result = {
        state: "completed" as const,
        outcome: job.restore ? "Wi-Fi restored." : "Wi-Fi published.",
      };
      await tx.fleetTask.update({
        where: { id },
        data: { ...result, prior: job.wifi, finished: new Date() },
      });
      return result;
    },
    { isolationLevel: "Serializable", timeout: 20000 },
  );
}
export class PlanInUse extends Error {}
