import type { Prisma, PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { XMLValidator } from "fast-xml-parser";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { publishGuide } from "./guide.js";
import { download, publicFeed } from "./guide-source.js";
import { decodeXmltv, parseXmltv, XmltvError } from "./xmltv.js";

const id = "iptv-guide-sync";
const minute = 60000;
const config = z.strictObject({
  enabled: z.boolean(), source: z.string().trim().max(1024),
  minutes: z.number().int().refine(n => [15, 30, 60, 180, 360, 720, 1440].includes(n)),
});
type State = z.infer<typeof config> & {
  next: number; last: number; success: number; failures: number; error: string;
  programmes: number; guideChannels: number; lease: string; until: number;
};
const initial: State = { enabled:false, source:"", minutes:360, next:0, last:0, success:0, failures:0,
  error:"", programmes:0, guideChannels:0, lease:"", until:0 };
type Tx = Prisma.TransactionClient;
export async function readSync(db: Tx): Promise<State> {
  const row = await db.siteConfig.findUnique({ where:{ id } });
  return { ...initial, ...row?.payload as Partial<State> };
}
async function locked(tx: Tx) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(98461026)`;
  return readSync(tx);
}
async function save(tx: Tx, payload: State) {
  await tx.siteConfig.upsert({ where:{ id }, create:{ id, payload }, update:{ payload } });
  return payload;
}

// A manual upload supersedes any outstanding provider request.
export async function manualGuide(tx: Tx, now: number) {
  const state = await locked(tx);
  if (state.source) await save(tx, { ...state, lease:"", until:0, next:now + state.minutes * minute });
}

export function registerGuideSync(app: FastifyInstance, db: PrismaClient, fetchFeed = download, clock = Date.now) {
  const admin = requirePermission("config.manage");
  const permissions = { onRequest:admin, preHandler:requirePermission("content.manage") };
  const status = ({ lease, until, ...rest }: State) =>
    ({ ...rest, running:!!lease && until > clock(), siteFeed:!!process.env.IPTV_XMLTV_URL });

  async function run(force = false) {
    const claim = await db.$transaction(async tx => {
      const state = await locked(tx);
      const now = clock();
      if (!state.source || state.until > now || (!force && (!state.enabled || state.next > now))) return;
      return save(tx, { ...state, lease:randomUUID(), last:now, until:now + 2 * minute });
    });
    if (!claim) return;
    // Never hold the transaction open across provider I/O.
    const lease = claim.lease;
    async function finish(parsed?: ReturnType<typeof parseXmltv>, error = "") {
      return db.$transaction(async tx => {
        const state = await locked(tx);
        const now = clock();
        if (state.lease !== lease || state.until <= now) return;
        const released = { ...state, lease:"", until:0 };
        if (!force) await tx.auditEvent.create({data:{
          username:"IPTV scheduler", method:"SYNC", route:"/api/admin/iptv/guide-sync",
          target:null, status:parsed ? 200 : 502,
        }});
        if (parsed) {
          const result = await publishGuide(tx, parsed, now, true);
          if (!result || typeof result === "string") throw new XmltvError("No current or upcoming listings match this lineup.");
          return save(tx, { ...released, programmes:result.programmes, guideChannels:result.guideChannels,
            success:now, failures:0, error:"", next:now + state.minutes * minute });
        }
        const delay = Math.min(state.minutes, 5 * 2 ** Math.min(5,state.failures));
        return save(tx, { ...released, error, failures:state.failures+1, next:now + delay * minute });
      }, { isolationLevel:"Serializable", timeout:15000 });
    }
    try {
      const xml = decodeXmltv(await fetchFeed(claim.source));
      if (/<!ENTITY|<!DOCTYPE[^>]*\[/i.test(xml) || XMLValidator.validate(xml) !== true)
        throw new XmltvError("The provider returned malformed or unsupported XML.");
      return await finish(parseXmltv(xml));
    } catch (e) {
      return finish(undefined, e instanceof XmltvError ? e.message : "Guide refresh failed. Check provider availability and TLS.");
    }
  }

  app.get("/api/admin/iptv/guide-sync", permissions, async (_, reply) => {
    reply.header("Cache-Control", "no-store");
    return status(await readSync(db));
  });
  app.put("/api/admin/iptv/guide-sync", permissions, async (req, reply) => {
    const input = config.safeParse(req.body);
    if (!input.success) return reply.badRequest("Choose a supported interval and guide source.");
    const { source, enabled } = input.data;
    if (source === "@site" ? !process.env.IPTV_XMLTV_URL : source ? !publicFeed(source) : enabled)
      return reply.badRequest("Use a direct public HTTPS URL without credentials, query or fragment.");
    return status(await db.$transaction(async tx => {
      const old = await locked(tx);
      return save(tx, { ...(old.source === source ? old : initial), ...input.data, lease:"", until:0, next:clock() });
    }));
  });
  app.post("/api/admin/iptv/guide-sync/run", permissions, async (_, reply) => {
    const state = await run(true);
    if (!state) return reply.conflict("Check the saved feed or refresh the status. Another update may be running.");
    return status(state);
  });
  let timer: NodeJS.Timeout | undefined;
  const tick = () => void run().catch(() => app.log.error("Guide scheduler could not update its state"));
  app.addHook("onClose", async () => { clearInterval(timer); });
  return { run, start() {
    if (timer) return;
    timer = setInterval(tick, minute);
    timer.unref();
    tick();
  } };
}
