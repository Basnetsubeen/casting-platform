import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { idOf as site } from "../params.js";
import { sha256 } from "../sha256.js";
import { ask, link, type Bucket } from "./bucket.js";
import { record } from "./automation.js";

type Check = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
const MIB = 1024 ** 2, DAY = 86_400_000;
/** A bucket takes at most 10,000 pieces, and every piece but the last has to be at least 5 MiB. */
const pieceOf = (size: number) => Math.max(64, Math.ceil(size / 9000 / MIB)) * MIB;
const local = (host: string) => ["127.0.0.1", "localhost", "[::1]"].includes(host);

const set = z.object({
  FLEET_BACKUP_BUCKET: z.url().refine((v) => { const u = new URL(v); return (u.protocol === "https:" || (u.protocol === "http:" && local(u.hostname))) && !u.username && !u.password && !u.search && !u.hash; }),
  FLEET_BACKUP_REGION: z.string().regex(/^[a-z0-9-]{2,40}$/), FLEET_BACKUP_KEY: z.string().min(1), FLEET_BACKUP_SECRET: z.string().min(1),
  // The public half only. Hotels check the same two forms.
  FLEET_BACKUP_RECIPIENT: z.string().regex(/^(age1[0-9a-z]{58}|age1pq1[0-9a-z]{1952})$/),
  FLEET_BACKUP_DAYS: z.preprocess((v) => v || 1, z.coerce.number().int().min(1).max(31)),
});
export type CopySettings = { bucket: Bucket; recipient: string; days: number };
/** Null when no bucket is set. Half a configuration stops the hub, so nobody believes copies are made. */
export function copySettings(env: NodeJS.ProcessEnv): CopySettings | null {
  if (!env.FLEET_BACKUP_BUCKET) return null;
  const read = set.safeParse(env);
  if (!read.success) throw Error("Check " + [...new Set(read.error.issues.map((i) => i.path[0]))].join(", ") + ".");
  const v = read.data;
  return { bucket: { url: v.FLEET_BACKUP_BUCKET, region: v.FLEET_BACKUP_REGION, key: v.FLEET_BACKUP_KEY, secret: v.FLEET_BACKUP_SECRET }, recipient: v.FLEET_BACKUP_RECIPIENT, days: v.FLEET_BACKUP_DAYS };
}

/** The public half of the company's SSH authority. The hub only passes it on, and each gateway asks a person before it trusts it. */
export function sshAuthority(line?: string) {
  if (!line) return null;
  const [, key] = /^((?:sk-)?(?:ssh|ecdsa)-[a-z0-9@.-]+ [A-Za-z0-9+/]{40,}={0,2})(?: [^\r\n]*)?$/.exec(line.trim()) ?? [];
  if (!key) throw Error("Set FLEET_SSH_AUTHORITY to the one line in the authority's .pub file.");
  return key;
}
const sshName = (key: string | null) => key && "SHA256:" + createHash("sha256").update(Buffer.from(key.split(" ")[1], "base64")).digest("base64").replace(/=+$/, "");

/** The copies to keep: the newest 7, the newest of each of 5 weeks, and the newest of each of 12 months. */
export function kept(rows: { id: string; taken: Date }[]) {
  const sorted = [...rows].sort((a, b) => +b.taken - +a.taken), ids = new Set(sorted.slice(0, 7).map((r) => r.id));
  const each = (many: number, period: (at: Date) => string | number) => {
    const seen = new Set<string | number>();
    for (const r of sorted) { const p = period(r.taken); if (!seen.has(p) && seen.size < many) { seen.add(p); ids.add(r.id); } }
  };
  each(5, (at) => Math.floor((+at / DAY + 3) / 7));
  each(12, (at) => at.toISOString().slice(0, 7));
  return ids;
}

const id = z.uuid(), hex = z.string().regex(/^[a-f0-9]{64}$/);
const wish = z.discriminatedUnion("do", [
  z.strictObject({ do: z.literal("settings") }),
  z.strictObject({ do: z.literal("list") }),
  z.strictObject({ do: z.literal("start"), sha256: hex, size: z.number().int().min(1).max(1e12), taken: z.iso.datetime({ offset: true }), key: z.string().regex(/^[a-f0-9]{16}$/), release: z.string().regex(/^[0-9.]{1,30}$/).nullable(), again: z.boolean().default(false) }),
  z.strictObject({ do: z.literal("pieces"), id, from: z.number().int().min(1).max(10_000) }),
  z.strictObject({ do: z.literal("finish"), id, pieces: z.array(z.string().regex(/^"?[A-Za-z0-9+/=-]{1,100}"?$/)).min(1).max(10_000) }),
  z.strictObject({ do: z.literal("open"), id }),
]);
const shown = { id: true, taken: true, size: true, sha256: true, key: true, release: true } as const;
const out = <T extends { size: bigint }>(row: T) => ({ ...row, size: Number(row.size) });
/** How the two sides name a recovery key without sending it. */
export const keyName = (recipient: string) => sha256(recipient).slice(0, 16);

export function registerCopies(app: FastifyInstance, db: PrismaClient, manage: Check, sender: Check, settings = copySettings(process.env), ssh = sshAuthority(process.env.FLEET_SSH_AUTHORITY)) {
  const ready = (hotelId: string) => db.fleetCopy.findMany({ where: { hotelId, upload: null }, orderBy: { taken: "desc" }, select: shown });
  /** Drops an upload that never finished. Its pieces cost money until the bucket is told. */
  async function drop(row: { id: string; object: string; upload: string | null }) {
    if (row.upload) await ask(settings!.bucket, "DELETE", row.object, { uploadId: row.upload });
    await db.fleetCopy.delete({ where: { id: row.id } });
  }
  async function tidy(hotelId: string) {
    const rows = await db.fleetCopy.findMany({ where: { hotelId, upload: null } }), keep = kept(rows);
    for (const r of rows) if (!keep.has(r.id)) {
      const { status } = await ask(settings!.bucket, "DELETE", r.object);
      if (status < 300 || status === 404) await db.fleetCopy.delete({ where: { id: r.id } });
      else app.log.warn({ hotelId, status }, "An old backup copy could not be removed from the bucket");
    }
  }

  // One address for everything a gateway does with its own copies. It never learns the bucket's key, and no link reaches another hotel.
  app.post("/api/fleet/report/:id/copies", { onRequest: sender }, async (req, reply) => {
    const sent = wish.safeParse(req.body), hotelId = site(req);
    if (!sent.success) return reply.badRequest("Invalid backup request.");
    if (!settings) return { on: false, ssh };
    const { bucket } = settings, w = sent.data;
    if (w.do === "settings") return { on: true, recipient: settings.recipient, days: settings.days, ssh };
    if (w.do === "list") return { on: true, copies: (await ready(hotelId)).map(out) };
    if (w.do === "start") {
      const taken = new Date(w.taken);
      if (+taken > Date.now() + DAY) return reply.badRequest("Check the clock on this device.");
      const rows = await db.fleetCopy.findMany({ where: { hotelId, OR: [{ upload: { not: null } }, { sha256: w.sha256 }] } }), same = rows.find((r) => r.sha256 === w.sha256);
      if (same && !same.upload) return { on: true, done: true };
      if (same && !w.again && Date.now() - +same.created < 5 * DAY) return { on: true, id: same.id, piece: pieceOf(w.size) };
      const last = await db.fleetCopy.findFirst({ where: { hotelId, upload: null }, orderBy: { taken: "desc" } });
      // Backups start at a random minute, so a day is not always 24 hours.
      if (last && +taken - +last.taken < settings.days * DAY - 3 * 3_600_000) return { on: true, early: true };
      for (const r of rows) await drop(r);
      const copy = randomUUID(), object = `${hotelId}/${taken.toISOString().replace(/[:]|\.\d{3}/g, "")}-${copy.slice(0, 8)}.tar.age`;
      const begun = await ask(bucket, "POST", object, { uploads: "" }), upload = /<UploadId>([^<]{1,1024})<\/UploadId>/.exec(begun.text)?.[1];
      if (begun.status !== 200 || !upload) {
        req.log.error({ status: begun.status, code: /<Code>(\w+)</.exec(begun.text)?.[1] }, "The backup bucket refused an upload");
        return reply.code(502).send({ message: "The backup bucket refused the upload. Check its settings on the hub." });
      }
      await db.fleetCopy.create({ data: { id: copy, hotelId, sha256: w.sha256, size: w.size, taken, key: w.key, release: w.release, object, upload } });
      return { on: true, id: copy, piece: pieceOf(w.size) };
    }
    const row = await db.fleetCopy.findFirst({ where: { id: w.id, hotelId, upload: w.do === "open" ? null : { not: null } } });
    if (!row) return reply.notFound("That copy is gone.");
    if (w.do === "pieces") {
      const all = Math.ceil(Number(row.size) / pieceOf(Number(row.size)));
      return { on: true, links: Array.from({ length: Math.max(0, Math.min(10, all - w.from + 1)) }, (_, i) => link(bucket, "PUT", row.object, { partNumber: String(w.from + i), uploadId: row.upload! }, 6 * 3600)) };
    }
    if (w.do === "finish") {
      const parts = w.pieces.map((tag, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>"${tag.replaceAll('"', "")}"</ETag></Part>`).join("");
      const done = await ask(bucket, "POST", row.object, { uploadId: row.upload! }, `<CompleteMultipartUpload>${parts}</CompleteMultipartUpload>`);
      // The bucket can answer 200 and still say it failed, so look at the object itself. An answer lost last time shows up here too.
      const there = await ask(bucket, "HEAD", row.object);
      if (there.status !== 200 || there.size !== Number(row.size)) {
        req.log.error({ hotelId, status: done.status, code: /<Code>(\w+)</.exec(done.text)?.[1] }, "A backup copy did not arrive whole");
        // Joined, it is an object and no longer an upload. Nobody would ever remove it.
        await ask(bucket, "DELETE", row.object);
        await drop(row);
        return reply.conflict("The copy did not arrive whole. It starts again.");
      }
      await db.fleetCopy.update({ where: { id: row.id }, data: { upload: null } });
      await tidy(hotelId).catch(() => app.log.warn({ hotelId }, "Old backup copies could not be tidied"));
      return { on: true, done: true };
    }
    await record(db, "Backup copy downloaded by the gateway", hotelId + " · " + row.taken.toISOString(), 200, "Gateway");
    return { on: true, ...out({ size: row.size, sha256: row.sha256 }), link: link(bucket, "GET", row.object, {}, 6 * 3600) };
  });

  app.get("/api/fleet/hotels/:id/copies", { preHandler: manage }, async (req) =>
    settings ? { on: true, ssh: sshName(ssh), days: settings.days, key: keyName(settings.recipient), copies: (await ready(site(req))).map(({ sha256: _, ...r }) => out(r)) } : { on: false, ssh: sshName(ssh) });
  /** Hotels whose newest copy is older than it should be, or that have none. */
  app.get("/api/fleet/hotels/portfolio/copies", { preHandler: manage }, async () => {
    if (!settings) return { on: false };
    const [hotels, newest] = await Promise.all([
      db.fleetHotel.findMany({ where: { keyHash: { not: null }, received: { not: null } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
      db.fleetCopy.groupBy({ by: ["hotelId"], where: { upload: null }, _max: { taken: true } }),
    ]), last = new Map(newest.map((n) => [n.hotelId, n._max.taken!]));
    const late = hotels.map((h) => ({ ...h, last: last.get(h.id) ?? null })).filter((h) => !h.last || Date.now() - +h.last > (settings.days + 1) * DAY);
    return { on: true, days: settings.days, hotels: hotels.length, late };
  });
}
