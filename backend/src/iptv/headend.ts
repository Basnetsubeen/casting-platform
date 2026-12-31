import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAnyPermission, requirePermission } from "../auth.js";
import { allowedHeadend } from "../guest-network.js";
import { hostService, type HostTarget } from "../host-service.js";
import { zodMessage } from "../zod-message.js";
import { getIptvSettings, PAST } from "./settings.js";

const key = "headend";
/** Guide ids owned by the headend. An uploaded or downloaded guide leaves their programmes alone. */
export const GUIDE = "headend:";
const DOWN = "The headend service isn’t running.";
const id = z.string().regex(/^[\w-]{1,40}$/);
// The headend service checks every field. Here we keep the size and shape in hand, and store only what it accepted.
const row = z.record(z.string(), z.unknown());
const settings = z.object({ version: z.number().int().min(0), output: row, inputs: z.array(row).max(64) });
const source = z.object({ inputId: id, sid: z.number().int().min(1).max(65535) });
const add = z.object({
  channels: z.array(source.extend({ name: z.string().trim().min(1).max(60), kind: z.enum(["TV", "RADIO"]), number: z.number().int().min(1).max(9999).nullable().default(null) })).min(1).max(200),
});
const change = z.object({ backup: source.nullable() });

type Service = { id: string; name: string; inputId: string; sid: number; address: string; port: number; backup: { inputId: string; sid: number } | null };
export type Headend = { version: number; revision: string; output: Record<string, unknown> & { interfaceName: string | null; rtp: boolean }; inputs: (Record<string, unknown> & { id: string; name: string; source: Record<string, unknown> })[]; services: Service[] };
const EMPTY: Headend = { version: 0, revision: "", output: { interfaceName: null, rtp: false }, inputs: [], services: [] };

export async function readHeadend(db: Prisma.TransactionClient): Promise<Headend> {
  return { ...EMPTY, ...((await db.siteConfig.findUnique({ where: { id: key } }))?.payload as Partial<Headend> | undefined) };
}
const url = (h: Headend, s: { address: string; port: number }) => `${h.output.rtp ? "rtp" : "udp"}://${s.address}:${s.port}`;

/** The first unused address in the block kept for the headend: 239.255.32.1 to 239.255.35.254. */
export function nextAddress(used: Set<string>): string | null {
  for (let c = 32; c < 36; c++) for (let d = 1; d < 255; d++) { const a = `239.255.${c}.${d}`; if (!used.has(a)) return a; }
  return null;
}

class Refused extends Error { constructor(readonly status: number, message: string) { super(message); } }

export function registerHeadend(app: FastifyInstance, db: PrismaClient, target: HostTarget, lineupChanged: () => void = () => {}) {
  const host = hostService(app, target, DOWN);
  // Technicians set up the signals and content editors keep the lineup, so both may add channels.
  const either = requireAnyPermission("content.manage", "config.manage"), see = { onRequest: either, preHandler: either };
  const manage = { onRequest: requirePermission("config.manage"), preHandler: requirePermission("config.manage") };
  const input = (req: FastifyRequest) => `/inputs/${encodeURIComponent((req.params as { id: string }).id)}`;

  /** The service has to accept the settings before they are saved, so a refused change never reaches the database. */
  async function save(version: number | null, edit: (tx: Prisma.TransactionClient, h: Headend) => Promise<Headend>): Promise<Headend> {
    const saved = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(98461031)`;
      const old = await readHeadend(tx);
      if (version !== null && version !== old.version) throw new Refused(409, "Someone else changed the headend. Reload the page and try again.");
      const next = { ...await edit(tx, structuredClone(old)), version: old.version + 1, revision: randomUUID() };
      const { version: _v, ...config } = next;
      const { status, body } = await host.call("/config", "PUT", config).catch(() => { throw new Refused(502, DOWN); });
      if (status !== 200) throw new Refused(status, (body as { message?: string }).message ?? DOWN);
      const accepted = { ...(body as { config: Omit<Headend, "version"> }).config, version: next.version } as Headend;
      await tx.siteConfig.upsert({ where: { id: key }, create: { id: key, payload: accepted as unknown as Prisma.InputJsonValue }, update: { payload: accepted as unknown as Prisma.InputJsonValue } });
      return accepted;
    }, { timeout: 25_000 });
    lineupChanged();
    return saved;
  }
  const attempt = async (reply: { code: (n: number) => { send: (b: unknown) => unknown } }, work: () => Promise<unknown>) => {
    try { return await work(); } catch (e) {
      if (e instanceof Refused) return reply.code(e.status).send({ message: e.message });
      throw e;
    }
  };
  const view = async (h: Headend) => {
    const live = await host.call("/status").then((r) => (r.status === 200 ? r.body : null)).catch(() => null);
    const channels = await db.iptvChannel.findMany({ select: { id: true, number: true, name: true, source: true, isActive: true }, orderBy: { number: "asc" } });
    const bySource = new Map(channels.map((c) => [c.source, c]));
    return { ...h, services: h.services.map((s) => { const c = bySource.get(url(h, s)); return { ...s, channel: c ? { id: c.id, number: c.number, name: c.name, isActive: c.isActive } : null }; }), live };
  };

  app.get("/api/headend", see, async (_req, reply) => { reply.header("Cache-Control", "no-store"); return view(await readHeadend(db)); });

  app.put("/api/headend", manage, async (req, reply) => {
    const parsed = settings.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const { version, output, inputs } = parsed.data;
    const ports = [output.interfaceName, ...inputs.map((i) => (i.source as { interfaceName?: unknown } | undefined)?.interfaceName)].filter((p): p is string => typeof p === "string" && !!p);
    if (ports.some((p) => !allowedHeadend(p))) return reply.badRequest("Choose a TV, private or internet port. Guest Wi-Fi ports can’t carry TV signals.");
    return attempt(reply, async () => {
      const saved = await save(version, async (tx, old) => {
        const next = { ...old, output: { ...old.output, ...output }, inputs } as Headend;
        const kept = new Set(next.inputs.map((i) => i.id));
        const orphan = old.services.find((s) => !kept.has(s.inputId));
        if (orphan) throw new Refused(409, `${orphan.name} still uses that input. Remove its channels first.`);
        next.services = next.services.map((s) => (s.backup && !kept.has(s.backup.inputId) ? { ...s, backup: null } : s));
        // The lineup follows a switch between UDP and RTP, so TVs keep working.
        if (old.output.rtp !== next.output.rtp) for (const s of next.services) await tx.iptvChannel.updateMany({ where: { source: url(old, s) }, data: { source: url(next, s), version: { increment: 1 } } });
        return next;
      });
      // Signal checks listen on the same port unless the hotel already chose one.
      const iptv = await getIptvSettings(db);
      if (!iptv.interfaceName && saved.output.interfaceName) {
        const payload = { ...iptv, interfaceName: saved.output.interfaceName };
        await db.siteConfig.upsert({ where: { id: "iptv" }, create: { id: "iptv", payload }, update: { payload } });
        lineupChanged();
      }
      return view(saved);
    });
  });

  /** Puts services from a signal on the TV network and into the lineup in one step. */
  app.post("/api/headend/channels", see, async (req, reply) => {
    const parsed = add.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    return attempt(reply, async () => {
      const saved = await save(null, async (tx, h) => {
        if (!h.output.interfaceName) throw new Refused(409, "Choose the port that leads to the TVs first.");
        const lineup = await tx.iptvChannel.findMany({ select: { number: true, source: true, backupSource: true } });
        const numbers = new Set(lineup.map((c) => c.number));
        const used = new Set([...h.services.map((s) => s.address), ...h.inputs.map((i) => String(i.source.address)), ...lineup.flatMap((c) => [c.source, c.backupSource ?? ""]).map((s) => /\/\/([\d.]+)/.exec(s)?.[1] ?? "")]);
        for (const c of parsed.data.channels) {
          if (h.services.some((s) => s.inputId === c.inputId && s.sid === c.sid)) throw new Refused(409, `${c.name} is already in the lineup.`);
          const address = nextAddress(used);
          if (!address) throw new Refused(409, "Every headend address is in use.");
          used.add(address);
          const s: Service = { id: randomUUID().slice(0, 13), name: c.name.replace(/[\p{Cc}/]+/gu, " ").trim() || `Service ${c.sid}`, inputId: c.inputId, sid: c.sid, address, port: 5000, backup: null };
          h.services.push(s);
          let number = c.number ?? 1;
          while (numbers.has(number)) number++;
          if (number > 9999) throw new Refused(409, "No free channel number is left.");
          numbers.add(number);
          await tx.iptvChannel.create({ data: { number, name: c.name, kind: c.kind, source: url(h, s), guideId: GUIDE + s.id, isActive: true } });
        }
        return h;
      });
      return reply.code(201).send(await view(saved));
    });
  });

  app.patch("/api/headend/channels/:id", see, async (req, reply) => {
    const parsed = change.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    return attempt(reply, async () => view(await save(null, async (_tx, h) => {
      const s = h.services.find((x) => x.id === (req.params as { id: string }).id);
      if (!s) throw new Refused(404, "That channel is no longer on the headend.");
      s.backup = parsed.data.backup;
      return h;
    })));
  });

  app.delete("/api/headend/channels/:id", see, async (req, reply) => attempt(reply, async () => view(await save(null, async (tx, h) => {
    const s = h.services.find((x) => x.id === (req.params as { id: string }).id);
    if (!s) throw new Refused(404, "That channel is no longer on the headend.");
    await tx.iptvChannel.deleteMany({ where: { source: url(h, s) } });
    await tx.iptvGuideProgramme.deleteMany({ where: { guideId: GUIDE + s.id } });
    h.services = h.services.filter((x) => x !== s);
    return h;
  }))));

  app.get("/api/headend/inputs/:id/history", see, async (req, reply) => host.answer(req, reply, () => host.call(input(req) + "/history")));
  app.post("/api/headend/inputs/:id/cam", manage, async (req, reply) => host.answer(req, reply, () => host.call(input(req) + "/cam", "POST", req.body ?? {})));
  app.post("/api/headend/scan", manage, async (req, reply) => host.answer(req, reply, () => host.call("/scan", "POST", req.body ?? {})));
  app.post("/api/headend/scan/stop", manage, async (req, reply) => host.answer(req, reply, () => host.call("/scan", "DELETE")));

  /** Hands the settings back to a service that restarted without them, for example after a restore. */
  async function reconcile() {
    const h = await readHeadend(db);
    if (!h.version) return;
    const { status, body } = await host.call("/status");
    if (status !== 200 || (body as { revision?: string }).revision === h.revision) return;
    // A slow status response may arrive after a newer edit. Recheck under
    // the editor's lock before sending anything back to the running tuner.
    await db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(98461031)`;
      const current = await readHeadend(tx);
      if (current.revision !== h.revision) return;
      const { version: _v, ...config } = current;
      const result = await host.call("/config", "PUT", config);
      if (result.status !== 200) throw new Refused(result.status, DOWN);
    }, { timeout: 25_000 });
  }
  /** Copies the broadcast guide into the TV guide. A channel that sends nothing new keeps what it had. */
  async function syncGuide(now = Date.now()) {
    const h = await readHeadend(db);
    if (!h.services.length) return 0;
    const { status, body } = await host.call("/guide");
    const parsed = z.record(z.string(), z.array(z.object({ startsAt: z.iso.datetime(), endsAt: z.iso.datetime(), title: z.string().max(200), description: z.string().max(500).nullable() })).max(2000)).safeParse(body);
    if (status !== 200 || !parsed.success) return 0;
    let count = 0;
    for (const s of h.services) {
      const rows = (parsed.data[s.id] ?? []).filter((p) => Date.parse(p.endsAt) > now && Date.parse(p.startsAt) < now + 7 * 86_400_000)
        .map((p) => ({ guideId: GUIDE + s.id, title: p.title, description: p.description, startsAt: new Date(p.startsAt), endsAt: new Date(p.endsAt) }));
      if (!rows.length) continue;
      const from = rows.reduce((a, r) => (r.startsAt < a ? r.startsAt : a), rows[0].startsAt);
      await db.$transaction([
        db.iptvGuideProgramme.deleteMany({ where: { guideId: GUIDE + s.id, OR: [{ endsAt: { lte: new Date(now - PAST) } }, { startsAt: { gte: from } }] } }),
        db.iptvGuideProgramme.createMany({ data: rows, skipDuplicates: true }),
      ]);
      count += rows.length;
    }
    return count;
  }
  let timers: NodeJS.Timeout[] = [];
  app.addHook("onClose", async () => { timers.forEach(clearInterval); });
  return {
    reconcile, syncGuide,
    start() {
      const every = (ms: number, f: () => Promise<unknown>) => { const t = setInterval(() => void f().catch(() => {}), ms); t.unref(); return t; };
      timers = [every(30_000, reconcile), every(60_000, () => syncGuide())];
      void reconcile().catch(() => {});
    },
  };
}
