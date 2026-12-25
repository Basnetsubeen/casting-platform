import { offList } from "../iptv/care.js";
import { images, transition, wireless } from "./wireless.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { PrismaClient, Prisma, RoomPublication } from "@prisma/client";
import type { TvHome } from "../tv/resolve.js";
import { FONTS, TILE_STYLES } from "../tv/schema.js";

const uuid = z.guid();
export const number = z.number().int().min(1).max(9999);
export const tablet = z.object({ tv: z.boolean(), radio: z.boolean(), cast: z.boolean() }).strict();
const landing = z
  .object({
    title: z.string().trim().min(1).max(70),
    subtitle: z.string().trim().max(120),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    font: z.enum(FONTS),
    shape: z.enum(TILE_STYLES),
    clock: z.boolean(),
    weather: z.boolean(),
    art: z.enum(["skyline", "property"]),
  })
  .strict();
export const changes = z
  .object({
    wifi: wireless.optional(),
    lineup: z
      .array(number)
      .min(1)
      .max(9999)
      .refine((a) => new Set(a).size === a.length, "Repeated channel number")
      .nullable()
      .optional(),
    landing: landing.nullable().optional(),
    tablet: tablet.nullable().optional(),
  })
  .strict()
  .refine(v => !v.wifi || Object.keys(v).length === 1, "Publish Wi-Fi separately from room settings.")
  .refine((v) => Object.keys(v).length > 0, "Choose at least one setting.");
export const roomMark = z
  .object({
    number: z.string().min(1).max(128),
    ref: z.string().regex(/^[0-9a-f]{32}$/),
    revision: z.number().int().nonnegative(),
    lineupId: uuid.nullable(),
    tabletId: uuid.nullable(),
    landingId: uuid.nullable(),
  })
  .strict();
export type Mark = z.infer<typeof roomMark>;
export const marks = z
  .array(roomMark)
  .max(5000)
  .refine((rows) => new Set(rows.map((r) => r.number)).size === rows.length, "Duplicate rooms");
const channel = z
  .object({
    id: z.string().min(1).max(100),
    number,
    version: z.number().int().positive(),
    name: z.string().max(80),
    kind: z.enum(["TV", "RADIO"]),
  })
  .strict();
export const action = z
  .object({
    kind: z.enum(["publish", "rollback"]),
    batchId: uuid,
    rooms: marks,
    wifi: transition.optional(),
    art: images.optional(),
    changes,
    channels: z.array(channel).max(9999),
    restore: uuid.nullable(),
  })
  .strict()
  .refine(v => (v.kind === "rollback") === !!v.restore && (v.changes.wifi
    ? !!v.wifi && !v.rooms.length && !v.channels.length
    : !v.wifi && !v.art && v.rooms.length > 0));
export type Release = z.infer<typeof action>;
type Assignment = Pick<RoomPublication, "revision" | "lineupId" | "landingId" | "tabletId">;
export function mark(row: { roomNumber: string; id: string; publication: Assignment | null }): Mark {
  const p = row.publication;
  return {
    number: row.roomNumber,
    ref: createHash("sha256").update(row.id).digest("hex").slice(0, 32),
    revision: p?.revision ?? 0,
    lineupId: p?.lineupId ?? null,
    landingId: p?.landingId ?? null,
    tabletId: p?.tabletId ?? null,
  };
}
export const sameRoom = (a: Mark, b: Mark) =>
  a.number === b.number &&
  a.ref === b.ref &&
  a.revision === b.revision &&
  a.lineupId === b.lineupId &&
  a.landingId === b.landingId &&
  a.tabletId === b.tabletId;

export function nextMark(before: Mark, patch: Release["changes"], edition: string): Mark {
  const assign = (key: keyof Release["changes"], old: string | null) =>
    patch[key] === undefined ? old : patch[key] === null ? null : edition;
  return {
    ...before,
    revision: before.revision + 1,
    lineupId: assign("lineup", before.lineupId),
    tabletId: assign("tablet", before.tabletId),
    landingId: assign("landing", before.landingId),
  };
}
export function resolveLineup(
  numbers: number[] | null | undefined,
  catalog: (Release["channels"][number] & { isActive: boolean })[],
) {
  const byNumber = new Map(catalog.filter((c) => c.isActive).map((c) => [c.number, c]));
  return (numbers ?? [])
    .slice()
    .sort((a, b) => a - b)
    .map((n) => {
      const c = byNumber.get(n);
      if (!c) throw new Error("Channel " + n + " is missing or hidden.");
      return channel.parse({ id: c.id, number: n, version: c.version, name: c.name, kind: c.kind });
    });
}

// One serializable write per property. A changed assignment aborts the entire property.
export async function applyRelease(db: PrismaClient, hotelId: string, id: string, job: Release) {
  return db.$transaction(
    async (tx) => {
      const rows = await tx.room.findMany({
        where: { roomNumber: { in: job.rooms.map((r) => r.number) }, isActive: true },
        select: { id: true, roomNumber: true, publication: true },
      });
      const local = new Map(rows.map((r) => [r.roomNumber, r]));
      for (const r of job.rooms) {
        const row = local.get(r.number);
        if (!row || !sameRoom(mark(row), r)) throw Error("Room changed");
      }
      let restored: Map<string, Mark> | undefined;
      if (job.restore) {
        const original = await tx.fleetTask.findFirstOrThrow({
          where: { id: job.restore, hotelId, kind: "publish", state: "completed" },
          select: { prior: true },
        });
        const prior = marks.parse(original.prior);
        if (prior.length !== rows.length) throw Error("Target mismatch");
        restored = new Map(prior.map((r) => [r.ref, r]));
      } else {
        const loaded = job.changes.lineup
          ? await tx.iptvChannel.findMany({ where: { number: { in: job.changes.lineup } } })
          : [];
        const resolved = resolveLineup(job.changes.lineup, loaded);
        if (JSON.stringify(resolved) !== JSON.stringify(job.channels)) throw Error("Channel changed");
        await tx.roomEdition.create({
          data: {
            id,
            channelIds: resolved.map((c) => c.id),
            landing: job.changes.landing ?? undefined,
            tablet: job.changes.tablet ?? undefined,
          },
        });
      }
      const updates = job.rooms.map((r) => {
        const next = restored ? restored.get(r.ref) : nextMark(r, job.changes, id);
        if (!next || (job.restore && !sameRoom(nextMark(next, job.changes, job.restore), r)))
          throw Error("Newer publication");
        return {
          roomId: local.get(r.number)!.id,
          revision: r.revision + 1,
          landingId: next.landingId,
          tabletId: next.tabletId,
          lineupId: next.lineupId,
        };
      });
      const written =
        await tx.$executeRaw`INSERT INTO "RoomPublication" ("roomId",revision,"landingId","tabletId","lineupId")
     SELECT "roomId",revision,"landingId","tabletId","lineupId" FROM jsonb_to_recordset(${JSON.stringify(updates)}::jsonb)
       AS u("roomId" text,revision int,"landingId" text,"tabletId" text,"lineupId" text)
     ON CONFLICT ("roomId") DO UPDATE SET revision=EXCLUDED.revision,"landingId"=EXCLUDED."landingId",
       "tabletId"=EXCLUDED."tabletId","lineupId"=EXCLUDED."lineupId"
       WHERE "RoomPublication".revision=EXCLUDED.revision-1`;
      if (written !== rows.length) throw Error("Target changed");
      const result = {
        state: "completed" as const,
        outcome: (job.restore ? "Restored " : "Published to ") + rows.length + " rooms.",
      };
      await tx.fleetTask.update({ where: { id }, data: { ...result, prior: job.rooms, finished: new Date() } });
      return result;
    },
    { isolationLevel: "Serializable", timeout: 20000 },
  );
}

export const roomMedia = {
  lineup: { select: { channelIds: true } },
  tablet: { select: { tablet: true } },
} as const;
export type RoomMedia = Prisma.RoomPublicationGetPayload<{ select: typeof roomMedia }>;
export function mediaPolicy(pub: RoomMedia | null | undefined, base: z.infer<typeof tablet>) {
  return pub?.tablet ? tablet.parse(pub.tablet.tablet) : base;
}
export async function channelScope(db: PrismaClient, query: unknown) {
  const room = (query as { room?: unknown })?.room, off = await offList(db), kept = off.length ? { notIn: off } : {};
  if (room === undefined) return off.length ? { id: kept } : {};
  if (typeof room !== "string" || !room || room.length > 128) return { id: { in: [] as string[] } };
  const row = await db.room.findUnique({
    where: { roomNumber: room },
    select: { isActive: true, publication: { select: { lineup: { select: { channelIds: true } } } } },
  });
  if (!row?.isActive) return { id: { in: [] as string[] } };
  return row.publication?.lineup ? { id: { in: row.publication.lineup.channelIds, ...kept } } : off.length ? { id: kept } : {};
}
export function withLanding(home: TvHome, raw: unknown) {
  if (!raw) return home;
  const page = landing.parse(raw);
  return {
    ...home,
    showWelcome: true,
    showClock: page.clock,
    showWeather: page.weather,
    landing: { title: page.title, subtitle: page.subtitle, art: page.art },
    theme: {
      ...home.theme,
      font: page.font,
      tileStyle: page.shape,
      colors: { ...home.theme.colors, primary: page.color },
    },
  };
}
