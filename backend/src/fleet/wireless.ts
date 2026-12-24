import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { Prisma, PrismaClient } from "@prisma/client";
import { DEFAULT_PORTAL_SETTINGS } from "../wifi.js";
import { planBody, portalBody } from "../wifi-schema.js";

const nameKey = (name: string) => name.trim().toLowerCase();
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
export const assetId = z.string().regex(/^wf-[a-f0-9]{64}$/);
/** Prices and data allowances stay each hotel's own, so hotels on an older version can still take a release. */
const own = { priceCents: true, description: true, dataMb: true, dataPer: true, slowDownKbps: true, slowUpKbps: true } as const;
const template = planBody
  .omit({ isFreePlan: true, active: true, ...own })
  .extend({
    use: z.enum(["free", "room", "code"]),
  })
  .strict();

// A design is a patch. Omitted keys, including the local SSID, remain property-specific.
export const wireless = z
  .object({
    design: portalBody
      .omit({ currency: true, blocks: true, roomPlanId: true, networkName: true, hotelName: true })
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
  .omit(own)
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
        const ids = artIds(job.change);
        const assets = job.art.map(decodeImage).filter((a) => ids.includes(a.id));
        const reused = ids.filter((id) => !assets.some((a) => a.id === id));
        if (reused.length) {
          // A reporter may skip retransmission only for a verified local copy.
          // Check the digest where the bytes live, without reading the image into Node.
          const local = await tx.$queryRaw<{ id: string; digest: string }[]>`
            SELECT id, 'wf-' || encode(sha256(data), 'hex') AS digest FROM "PortalAsset"
            WHERE id = ANY(${reused}::text[])`;
          if (local.length !== reused.length || local.some((a) => a.digest !== a.id))
            throw Error("Missing or invalid artwork");
        }
        // A fresh delivery also repairs a corrupted cached copy. Bind the bytes once.
        for (const asset of assets) {
          await tx.$executeRaw`
            INSERT INTO "PortalAsset" (id, mime, data)
            VALUES (${asset.id}, ${asset.mime}, ${asset.data})
            ON CONFLICT (id) DO UPDATE SET data = excluded.data, mime = excluded.mime
            WHERE "PortalAsset".data IS DISTINCT FROM excluded.data OR "PortalAsset".mime <> excluded.mime`;
        }
      }
      if (!isDeepStrictEqual(next, job.wifi.after)) throw Error("Preview mismatch");
      const previous = new Map(current.plans.map((p) => [p.id, p]));
      const retained = new Set(next.plans.map((p) => p.id));
      const remove = current.plans.filter((p) => !retained.has(p.id)).map((p) => p.id);
      if (remove.length) {
        // Match every deleted plan to both usage tables. Any blocked row aborts
        // the transaction, including deletions of other plans in this statement.
        const deleted = await tx.$executeRaw`
          DELETE FROM "WifiPlan" p WHERE p.id = ANY(${remove}::text[])
            AND NOT EXISTS (SELECT 1 FROM "WifiCode" c WHERE c."planId" = p.id)
            AND NOT EXISTS (SELECT 1 FROM "WifiSession" s WHERE s."planId" = p.id)`;
        if (deleted !== remove.length) throw new PlanInUse();
      }
      // Preserve existing IDs and creation dates, writing only changed rows.
      // One statement keeps the serializable transaction short even for a full release.
      const changed = next.plans.filter((p) => !isDeepStrictEqual(previous.get(p.id), p));
      if (changed.length) {
        const written = await tx.$executeRaw`
          INSERT INTO "WifiPlan" (id,name,"downKbps","upKbps","maxDevices","durationMinutes","isFreePlan",active,"updatedAt")
          SELECT id,name,"downKbps","upKbps","maxDevices","durationMinutes","isFreePlan",active,now()
          FROM jsonb_to_recordset(${JSON.stringify(changed)}::jsonb) AS p(
            id text, name text, "downKbps" int, "upKbps" int, "maxDevices" int,
            "durationMinutes" int, "isFreePlan" boolean, active boolean
          )
          ON CONFLICT (id) DO UPDATE SET
            name=excluded.name, "downKbps"=excluded."downKbps", "upKbps"=excluded."upKbps",
            "maxDevices"=excluded."maxDevices", "durationMinutes"=excluded."durationMinutes",
            "isFreePlan"=excluded."isFreePlan", active=excluded.active, "updatedAt"=excluded."updatedAt"`;
        if (written !== changed.length) throw Error("Incomplete Wi-Fi plan update");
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
        select: { id: true },
      });
      return result;
    },
    { isolationLevel: "Serializable", timeout: 20000 },
  );
}
export class PlanInUse extends Error {}
