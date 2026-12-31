import { randomUUID } from "node:crypto";
import type { StreamQuality } from "./quality.js";
import {channelScope} from "../fleet/editions.js";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { fromGuestWifi } from "../guest-network.js";
import { zodMessage } from "../zod-message.js";
import { parseM3u, type ImportRow } from "./m3u.js";
import { getIptvSettings } from "./settings.js";
import { tvRules } from "./packages.js";
import type { PlaysOn } from "./plays.js";
import { soundsOf, subtitlesOf, type Line } from "./sound.js";
import { parseSource } from "./source.js";

export type Health = { status: "healthy" | "unhealthy" | "unchecked"; checkedAt: string | null; quality?: StreamQuality };
export type ChannelHealth = {
  view(c: { kind?:string; id: string; source: string; backupSource: string | null }): { primary: Health; backup: Health | null; preferred: "primary" | "backup"; qualitySwitch?: "primary" | "backup" };
  outsideLg?(c: { kind: "TV" | "RADIO"; source: string; backupSource: string | null; convert: boolean }): { playsOn: PlaysOn; order: string[]; aac: (src: string) => boolean; convert: (src: string) => boolean; tracks?: (src: string) => Line[] };
  focus?(c:{source:string;backupSource:string|null}, notify?:()=>void): void;
  probeStale(): boolean;
  refreshTargets?(): Promise<void>;
  interfaceFound?(): boolean | null;
};
const unchecked: Health = { status: "unchecked", checkedAt: null };
export const noHealth: ChannelHealth = {
  view: (c) => ({ primary: unchecked, backup: c.backupSource ? unchecked : null, preferred: "primary" }),
  outsideLg: () => ({ playsOn: "unchecked", order: [], aac: () => false, convert: () => false }),
  probeStale: () => false,
};

const source = z.string().trim().max(2048).refine((v) => !!parseSource(v), "Enter a udp:// or rtp:// multicast address (224.0.0.0-239.255.255.255) with a port");
const normalised = z.string().transform((v) => parseSource(v) as string);
const channel = z.object({
  number: z.number().int().min(1).max(9999),
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["TV", "RADIO"]),
  source: source.pipe(normalised),
  backupSource: source.pipe(normalised).nullable().optional(),
  guideId: z.string().trim().min(1).max(128).nullable().optional(),
  category: z.string().trim().max(40).nullable().optional().transform((v) => v || null),
  isActive: z.boolean(),
  convert: z.boolean().optional(),
});
const version = z.number().int().min(1).max(2_147_483_647);
// PUT replaces the channel: a left-out backup or guide ID clears it. A left-out convert keeps the stored value.
const update = channel.extend({ version, backupSource: channel.shape.backupSource.default(null), guideId: channel.shape.guideId.default(null) });
const deletion = z.object({ version: z.coerce.number().pipe(version) });
const orderBy = { number: "asc" } as const;
const publicFields = { id: true, number: true, name: true, kind: true, source: true, backupSource: true, category: true } as const;
const duplicate = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const STALE = "This channel changed or was removed. Reload the lineup.";

// Treat streaming-worker status as untrusted. Join only current source
// assignments and never forward worker paths, debug data or arbitrary fields.
const protectedStream = z.object({
  id: z.string(), state: z.literal("ready"), source: z.string(),
  protection: z.object({
    standby: z.enum(["ready", "warming", "stalled", "recovering"]),
    switches: z.number().int().nonnegative(), restarts: z.number().int().nonnegative(),
  }),
});
function liveProtection(channels?: unknown[]) {
  const active = new Map<string, z.infer<typeof protectedStream>>();
  if (Array.isArray(channels)) for (const entry of channels) {
    const parsed = protectedStream.safeParse(entry);
    if (parsed.success) active.set(parsed.data.id, parsed.data);
  }
  return (row: { id: string; source: string; backupSource: string | null }) => {
    const ch = active.get(row.id);
    if (!ch || !row.backupSource) return;
    const serving = ch.source === row.source ? "primary" : ch.source === row.backupSource ? "backup" : null;
    return serving ? { serving, ...ch.protection } : undefined;
  };
}

export function registerIptvRoutes(app: FastifyInstance, db: PrismaClient, health: ChannelHealth, hls?: { status(): Promise<{ channels?: unknown[]; running: number; max: number; encoder?: "hardware" | "software"; encoderReason?: string; converting?: number; maxConversions?: number; autoMaxConversions?: number } | null>; viewers?(): number }) {
  const channels = db.iptvChannel;
  const canManage = requirePermission("content.manage");
  const refresh = () => void health.refreshTargets?.().catch(() => {});
  // Checked in onRequest so an anonymous write is refused before the body is read.
  const write = { onRequest: canManage, preHandler: canManage };
  const guard = (req: FastifyRequest, reply: FastifyReply) => (fromGuestWifi(req.ip) ? reply.code(403).send({ message: "Live TV isn't available on guest Wi-Fi." }) : undefined);

  // Only a channel already returned by the scoped lineup gets a short-lived
  // status handle. No DB fan-out, channel list or source addresses on refresh.
  type Signal = {id:string; source:string; backupSource:string|null; kind:string};
  const signals = new Map<string,{row:Signal; expires:number}>();
  const handles = new Map<string,string>();
  function signalFor(row:Signal) {
    if (!health.focus || !row.backupSource) return undefined;
    const existing=handles.get(row.id);
    const entry=existing && signals.get(existing);
    if (existing && entry && entry.row.source===row.source && entry.row.backupSource===row.backupSource && entry.row.kind===row.kind) {
      entry.expires=Date.now()+75000;
      return existing;
    }
    if (existing) signals.delete(existing);
    if (signals.size>=2000) {
      const first=signals.keys().next().value!;
      handles.delete(signals.get(first)!.row.id);
      signals.delete(first);
    }
    const id=randomUUID();
    handles.set(row.id,id);
    signals.set(id,{row:{...row},expires:Date.now()+75000});
    return id;
  }
  app.get("/api/iptv/signal/:id",async(req,reply)=>{
    if (guard(req,reply)) return reply;
    reply.header("Cache-Control","no-store");
    const entry=signals.get((req.params as {id:string}).id);
    if (!entry || entry.expires<Date.now()) return reply.notFound();
    health.focus?.(entry.row);
    const {primary,backup,qualitySwitch}=health.view(entry.row);
    const fresh=(s:Health)=>{ const age=Date.now()-Date.parse(s.checkedAt??"");return age>=0 && age<=90000; };
    if (!backup || !fresh(primary) || !fresh(backup) || health.probeStale() || health.interfaceFound?.()!==true) return {};
    if (primary.status==="unhealthy" && backup.status==="healthy") return {switchTo:"backup"};
    if (backup.status==="unhealthy" && primary.status==="healthy") return {switchTo:"primary"};
    return {switchTo:qualitySwitch};
  });

  app.get("/api/iptv/channels", async (req, reply) => {
    if (guard(req, reply)) return reply;
    reply.header("Cache-Control", "no-store");
    const rules = await tvRules(db, req);
    const rows = (await channels.findMany({ where: { isActive: true, ...await channelScope(db, req.query) }, orderBy, select: publicFields })).filter(rules.offers);
    // Initial tune may try an unchecked source. Interrupt a live programme only
    // when both readings are conclusive and within a sweep plus polling time.
    const now = Date.now();
    const canSwitch = !health.probeStale() && health.interfaceFound?.() !== false;
    const recent = (r: Health) => {
      const age = now - Date.parse(r.checkedAt ?? "");
      return age >= 0 && age <= 7 * 60_000;
    };
    return rows.map(row => {
      // The address is the key to a locked channel: the TV gets it for the PIN, not before.
      if (rules.locked(row)) return { ...row, source: "", backupSource: null, preferred: "primary", locked: true };
      const { primary, backup, preferred, qualitySwitch } = health.view(row);
      let switchTo: "primary" | "backup" | undefined;
      if (canSwitch && row.backupSource && backup && recent(primary) && recent(backup)) {
        switchTo = qualitySwitch;
        if (primary.status === "unhealthy" && backup.status === "healthy") switchTo = "backup";
        if (backup.status === "unhealthy" && primary.status === "healthy") switchTo = "primary";
      }
      return { ...row, preferred, switchTo, signalId:signalFor(row) };
    });
  });

  app.get("/api/admin/iptv/channels", { preHandler: canManage }, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const rows = await channels.findMany({ orderBy });
    const settings = await getIptvSettings(db).catch(() => null);
    const interfaceName = settings?.interfaceName ?? null;
    const st = await hls?.status().catch(() => null);
    const protection = liveProtection(st?.channels);
    const streaming = st ? { running: st.running, max: settings?.maxChannels ?? st.max, viewers: hls?.viewers?.(), converting: st.converting, maxConversions: st.maxConversions, autoMaxConversions: st.autoMaxConversions, encoder: st.encoder, encoderReason: st.encoderReason } : null;
    return { channels: rows.map((row) => ({ ...row, protection: protection(row), health: health.view(row), ...(() => { const c = { ...row, convert: row.convert && settings?.maxConversions !== 0 }, plan = health.outsideLg?.(c) ?? noHealth.outsideLg!(c), [sounds, subtitles] = [soundsOf, subtitlesOf].map((of) => of(plan.tracks?.(plan.order[0])).map((s) => s.name)); return { playsOn: plan.playsOn, ...(sounds.length && { sounds }), ...(subtitles.length && { subtitles }) }; })() })), streaming, probeStale: health.probeStale(), interfaceName, interfaceFound: health.interfaceFound?.() ?? null };
  });

  app.post("/api/admin/iptv/channels", write, async (req, reply) => {
    const parsed = channel.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    if (parsed.data.backupSource === parsed.data.source) return reply.badRequest("Use a different address for the backup source.");
    try {
      const created = await channels.create({ data: { ...parsed.data, convert: parsed.data.convert ?? true } });
      refresh();
      return reply.code(201).send(created);
    } catch (error) {
      if (duplicate(error)) return reply.conflict("That channel number is already in use.");
      throw error;
    }
  });

  app.put("/api/admin/iptv/channels/:id", write, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = update.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const { version, ...data } = parsed.data;
    if (data.backupSource === data.source) return reply.badRequest("Use a different address for the backup source.");
    try {
      const result = await channels.updateMany({ where: { id, version }, data: { ...data, version: { increment: 1 } } });
      if (!result.count) return reply.conflict(STALE);
      refresh();
      return reply.code(204).send();
    } catch (error) {
      if (duplicate(error)) return reply.conflict("That channel number is already in use.");
      throw error;
    }
  });

  app.delete("/api/admin/iptv/channels/:id", write, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = deletion.safeParse(req.query);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const result = await channels.deleteMany({ where: { id, version: parsed.data.version } });
    if (!result.count) return reply.conflict(STALE);
    refresh();
    return reply.code(204).send();
  });

  app.addContentTypeParser("application/x-mpegurl", { parseAs: "string", bodyLimit: 1_048_576 }, (_req, body, done) => done(null, body));
  app.post("/api/admin/iptv/import", { ...write, bodyLimit: 1_048_576 }, async (req, reply) => {
    if (typeof req.body !== "string") return reply.badRequest("Send the M3U file as text.");
    const { channels: rows, rejected } = parseM3u(req.body);
    const found = await channels.findMany({ where: { number: { in: rows.map((r) => r.number) } }, select: { number: true, backupSource: true } });
    const backups = new Map(found.map((r) => [r.number, r.backupSource]));
    const existing = new Set(backups.keys());
    const create: ImportRow[] = rows.filter((r) => !existing.has(r.number));
    const updates: ImportRow[] = rows.filter((r) => existing.has(r.number));
    if ((req.query as { apply?: string }).apply === "1") {
      try {
        await db.$transaction(async (tx) => {
          // An M3U has one address per channel: if it now matches the backup, the backup is gone, not a duplicate.
          for (const { number, ...data } of updates) await tx.iptvChannel.update({ where: { number }, data: { ...data, ...(backups.get(number) === data.source && { backupSource: null }), version: { increment: 1 } } });
          for (const row of create) await tx.iptvChannel.create({ data: { ...row, isActive: false } });
        });
      } catch (error) {
        const vanished = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025";
        if (duplicate(error) || vanished) return reply.conflict("The lineup changed during the import. Preview it again.");
        throw error;
      }
      refresh();
    }
    return { create, update: updates, rejected };
  });
}
