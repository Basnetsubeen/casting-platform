import { changeRoutes } from "./routing.js";
import { licensedChange, localPermission } from "./licensing.js";
import { applyWireless, PlanInUse } from "./wireless.js";
import { applyRelease } from "./editions.js";
import type { PrismaClient, Prisma } from "@prisma/client";
import { z } from "zod";
import { defaults, delivery, policy, policyId, type Outcome, type Operation, type Repair } from "./commands.js";
import type { SiteOutcome } from "./delegate.js";
import type { SiteAction } from "./site-actions.js";

export async function readPolicy(db: Prisma.TransactionClient) {
  const row = await db.siteConfig.findUnique({ where: { id: policyId } });
  return row ? policy.parse(row.payload) : defaults;
}

type DeviceCall = (path: string, post: boolean, actor: string) => Promise<unknown>;
const failed = (outcome: string): Outcome => ({ state: "failed", outcome });
const done = (outcome: string): Outcome => ({ state: "completed", outcome });
const unknown: Outcome = { state: "unconfirmed", outcome: "No confirmation. Inspect device before retrying." };

export async function runDevice(
  c: Extract<Operation, { device: string }>,
  actor: string,
  call: DeviceCall,
): Promise<Outcome> {
  // Paths are fixed by local code. Re-check the UUID and room at execution.
  const base = "/devices/" + c.device;
  const d = z
    .object({ id: z.guid(), roomNumber: z.string().optional(), platform: z.string() })
    .parse(await call(base, false, actor));
  if (d.id !== c.device || (d.roomNumber || null) !== c.room) return failed("Device assignment changed.");
  if (c.kind === "diagnose") {
    const info = z
      .object({ checks: z.array(z.object({ id: z.string(), ok: z.boolean().nullable() })) })
      .parse(await call(base + "/diagnostics", true, actor));
    const checked = info.checks.filter((check) => check.ok !== null);
    const issues = checked.filter((check) => !check.ok);
    const labels: Record<string, string> = {
      reachability: "reachability",
      "adb-auth": "TV authorization",
      "adb-port": "TV connection",
      "cast-port": "Cast service",
      "cast-protocol": "Cast protocol",
    };
    const names = issues.map((i) => (Object.hasOwn(labels, i.id) ? labels[i.id] : "device check")).slice(0, 6);
    if (!checked.length) return failed("No applicable checks. Inspect the local adapter.");
    const summary = `${checked.length - issues.length} of ${checked.length} checks passed.`;
    return done(names.length ? summary + " Failed: " + names.join(", ") + "." : summary);
  }
  const key = d.platform === "android-tv" ? "adb:reboot" : d.platform === "chromecast" ? "cast:reboot" : null;
  if (!key) return failed("Unsupported restart.");
  const allowed = z.array(z.object({ key: z.string() })).parse(await call(base + "/actions", false, actor));
  if (!allowed.some((a) => a.key === key)) return failed("Adapter does not support restart.");
  try {
    const response = z.object({ ok: z.boolean() }).parse(await call(base + "/actions/" + key, true, actor));
    return response.ok
      ? done("Restart accepted. Verify recovery with diagnostics.")
      : failed("Device refused the restart.");
  } catch {
    return unknown;
  }
}

async function apply(db: PrismaClient, c: Exclude<Operation, { device: string } | {kind:"routing"}>): Promise<Outcome> {
  if (c.kind === "policy")
    return db.$transaction(
      async (tx) => {
        const old = await readPolicy(tx);
        if (old.version !== c.settings.version) return failed("Tablet settings have changed.");
        const payload = { ...c.settings, version: old.version + 1 };
        await tx.siteConfig.upsert({
          where: { id: policyId },
          create: { id: policyId, payload },
          update: { payload },
        });
        return done("Hotel iPad settings saved.");
      },
      { isolationLevel: "Serializable" },
    );
  if (c.kind === "create") await db.iptvChannel.create({ data: c.channel });
  else {
    const where = { id: c.id, version: c.version };
    const change =
      c.kind === "remove"
        ? await db.iptvChannel.deleteMany({ where })
        : await db.iptvChannel.updateMany({ where, data: { ...c.channel, version: { increment: 1 } } });
    if (!change.count) return failed("Channel changed locally. Reload and try again.");
  }
  return done("Hotel lineup updated.");
}

export async function execute(
  db: PrismaClient, hotelId: string, raw: unknown, call: DeviceCall,
  site?: (request: SiteAction, actor: string) => Promise<SiteOutcome>,
  heal?: (job: Repair) => Promise<boolean>,
) {
  const task = delivery.parse(raw);
  if (task.hotelId !== hotelId || Date.parse(task.expires) <= Date.now())
    throw Error("Wrong hotel or expired action");
  const { id, payload: c, actor } = task;
  // A durable receipt is written before any action, including a reboot. Never
  // retry a claimed action after an ambiguous timeout or appliance restart.
  const receipt = await db.fleetTask.createMany({
    data: [
      {
        id,
        hotelId,
        actor,
        actorId: "central",
        batchId: "batchId" in c ? c.batchId : null,
        target: "device" in c ? c.device : hotelId,
        // Images are applied, not archived: the history keeps the action without the picture.
        payload: "art" in c ? { ...c, art: undefined } : c.kind === "site" && "dataBase64" in c.request ? { ...c, request: { ...c.request, dataBase64: "" } } : c,
        kind: c.kind,
        state: "claimed",
        claimed: new Date(),
        expires: new Date(task.expires),
      },
    ],
    skipDuplicates: true,
  });
  if (!receipt.count) throw Error("Duplicate delivery");
  let result: SiteOutcome;
  try {
    if (licensedChange(c.kind) && !(await localPermission(db,hotelId))) {
      const blocked=failed("Waiting for a valid signed site license.");
      await db.fleetTask.update({where:{id},data:{...blocked,finished:new Date()}});
      return {id,...blocked};
    }
    if ("batchId" in c && c.wifi && c.changes.wifi) {
      return { id, ...(await applyWireless(db, hotelId, id, {
        wifi: c.wifi, restore: c.restore, change: c.changes.wifi, art: c.art ?? [],
      })) };
    }
    if ("batchId" in c) return { id, ...(await applyRelease(db, hotelId, id, c)) };
    result = c.kind === "routing" ? await changeRoutes(c,actor)
      : c.kind === "repair" ? (heal && await heal(c)
      ? done("Repair submitted. Awaiting fresh service checks.")
      : failed("Local safety check refused repair or no eligible work."))
      : c.kind === "site"
      ? site ? await site(c.request, actor) : failed("This hotel has not turned on actions from the hub.")
      : "device" in c ? await runDevice(c, actor, call) : await apply(db, c);
  } catch (err) {
    result = failed(
      c.kind === "routing" ? "Gateway response unavailable. Check local history before retrying."
      : c.kind === "repair" ? "Local repair failed."
      : err instanceof PlanInUse ? "Cannot remove a plan linked to codes or sessions. Publish a replacement instead."
      : c.kind === "site" ? "Hub action failed at the hotel."
      : "wifi" in c ? "Wi-Fi update rejected. Check local plans and newer changes before previewing again."
      : "device" in c
        ? "Device manager unavailable. Check the hotel connection."
        : "batchId" in c
          ? "Publication rejected. Check room assignments, lineup and newer changes."
          : "Update rejected. Check channel number and local configuration.",
    );
  }
  // What a read returns goes back to the hub only, never into this hotel's task history.
  const { data: _data, ...outcome } = result;
  await db.fleetTask.update({ where: { id }, data: { ...outcome, finished: new Date() } });
  return { id, ...result };
}
