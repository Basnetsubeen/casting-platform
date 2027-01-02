import { idOf as site } from "../params.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import { z } from "zod";
import type { UserRecord } from "../users.js";
import { AttemptLimiter } from "../attempt-limiter.js";
import { credentialVersion, relayTokens } from "../auth.js";
import { usedKey } from "../passkeys.js";
import { hotelId, visibility } from "./access.js";

/**
 * Managing one hotel's controller from the hub. The hotel dials out and holds a request open while someone is connected,
 * so nothing at the hotel listens on the internet. Off until the hotel itself sets FLEET_CONSOLE_ENABLED=1.
 */
const ADMINS_ONLY = "Only administrators can open a hotel's command line.";
const IDLE = 10 * 60_000, LONGEST = 8 * 3600_000, HOLD = 25_000, ANSWER = 112_000, SEEN = 60_000, SHELL_QUIET = 30 * 60_000, MAX_BODY = 9 * 1024 * 1024, MAX_ANSWER = 24 * 1024 * 1024, MAX_WAITING = 200;

const PICTURE = /^\/(api\/portal\/assets|media\/files)\/[\w-]+$/;
// Accounts and sign-ins stay with the hotel, so a stolen hub account can't leave itself a way in. Guests' and devices' own routes aren't for staff.
const NEVER = [/^(?!GET ).* \/api\/users(\/|$)/, /^\S+ \/api\/auth\/(?!me$)/, /^POST \/api\/ops\/review\/staff$/, /^POST \/api\/wifi\/access\/accounts\/[^/]+\/certificate$/, /^(?!GET )\S+ \/api\/wifi\/access\/staff$/, /^\S+ \/api\/(fleet|site)(\/|$)/, /^POST \/api\/(portal|pair|tablet|tv\/(launch|pair|room)|screen|pms\/webhook)(\/|$)/];
/** The router decodes addresses before it matches them, so the checks have to look at the same text. */
const pathOf = (url: string) => { try { return decodeURIComponent(url.split("?")[0]); } catch { return ""; } };
/** A root shell on the hotel's device. One stolen hub account would otherwise own every hotel, so it needs a fresh code here and the hotel's own switch there. */
const isShell = (url: string) => /^\/api\/os-shell(\/|$)/.test(pathOf(url));
/** Checked on both sides: by the hub, and again by the hotel, which doesn't have to trust the hub. */
export function mayCross(method: string, url: string, shell = false): boolean {
  const path = pathOf(url);
  if (!path || (!shell && isShell(url))) return false;
  if (/[\\\0]|\/\/|\/\.\.?(\/|$)/.test(path) || !/^\/(api|media\/files)\//.test(path)) return false;
  return !NEVER.some((no) => no.test(method + " " + path));
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const job = z.object({ id: z.string().max(64), visit: z.string().max(64), actor: z.string().max(80), role: z.enum(["ADMINISTRATOR", "IT_TECHNICIAN"]), method: z.enum(METHODS), path: z.string().max(4000), type: z.string().max(200).optional(), body: z.string().optional() });
type Job = z.infer<typeof job>;
const answer = z.object({ id: z.string().max(64), status: z.number().int().min(200).max(599), type: z.string().max(200).optional(), file: z.string().max(300).optional(), body: z.string().max(MAX_ANSWER * 1.4) });
type Answer = z.infer<typeof answer>;
const binding = { id:true, name:true, units:true, region:true, siteGroup:true, brand:true, keyHash:true, accessRevision:true, supportHeldAt:true } as const;
function boundary(site: { units:string[]; region:string; siteGroup:string; brand:string | null; keyHash:string | null; accessRevision:number }) {
  return JSON.stringify([site.units,site.region,site.siteGroup,site.brand,site.keyHash,site.accessRevision]);
}
type Visit = { id: string; sid?: string; version:string; boundary:string; short: string; hotel: string; actorId: string; actor: string; role: Job["role"]; opened: number; last: number; /** When this person last proved who they are for a root shell, or last typed in it. */ shell?: number; /** What their passkey has to sign for that. */ asked?: { challenge: string; at: number } };
const shellBody = z.union([z.object({ session: z.string().max(64), code: z.string().trim().regex(/^\d{6}$/) }), z.object({ session: z.string().max(64), passkey: usedKey })]);

/** Links a hotel made up can't run anything in the hub's page. */
const harmless = (_key: string, v: unknown) => (typeof v === "string" && /^(javascript:|vbscript:|data:(text\/(html|xml)|application\/|image\/svg))/i.test(v.replace(/[\0-\x20]/g, "")) ? "" : v);
const PLAIN = /^(image\/(png|jpeg|webp|gif)|text\/(csv|plain|calendar)|application\/(octet-stream|vnd\.tcpdump\.pcap|gzip|zip|x-ndjson)|video\/mp4)(;|$)/;

export function registerRemote(app: FastifyInstance, db: PrismaClient, read: { preHandler: preHandlerAsyncHookHandler | ((q: FastifyRequest, r: FastifyReply) => Promise<unknown>) }, sender: (q: FastifyRequest, r: FastifyReply) => Promise<unknown>) {
  // shortcut: visits live in this process, so a hub restart ends them. Share them if the hub ever runs as more than one.
  const visits = new Map<string, Visit>(), seen = new Map<string, { at: number; allows: boolean; hash:string }>();
  const queue = new Map<string, Job[]>(), wake = new Map<string, () => void>(), waiting = new Map<string, { hotel: string; visit:Visit; done: (a: Answer | null) => void }>();
  const started = Date.now(), guesses = new AttemptLimiter(5, 15 * 60_000);
  const live = (id: string) => {
    const v = visits.get(id), now = Date.now();
    if (v && (now - v.last > IDLE || now - v.opened > LONGEST)) { visits.delete(id); return undefined; }
    return v;
  };
  const open = (hotel: string) => [...visits.keys()].some((id) => live(id)?.hotel === hotel);
  const ended = (reply: FastifyReply) => reply.code(410).send({ message: "This connection to the hotel has ended. Open the hotel again from the hub." });

  // A queued action or a late answer can outlive the access that opened
  // the visit. Check the current actor and hotel even for image requests.
  async function permitted(v: Visit, current?: UserRecord) {
    if (live(v.id) !== v) return false;
    const user = current ?? await app.users.findById(v.actorId);
    const signal = seen.get(v.hotel);
    if (user?.active && user.id === v.actorId && user.role === v.role && credentialVersion(user) === v.version
        && (!app.staffSessions || await app.staffSessions.active(v.sid,user))
        && (!user.lockedUntil || +user.lockedUntil <= Date.now()) && signal?.allows && Date.now()-signal.at <= SEEN) {
      const [hotel, license] = await Promise.all([
        db.fleetHotel.findFirst({ where: { AND: [{ id:v.hotel }, visibility(user).where] }, select:binding }),
        db.siteLicense.findUnique({where:{hotelId:v.hotel},select:{expires:true}}),
      ]);
      if (hotel && hotel.keyHash===signal.hash && !hotel.supportHeldAt && boundary(hotel) === v.boundary && (!license || +license.expires > Date.now()) && live(v.id) === v)
        return true;
    }
    visits.delete(v.id);
    return false;
  }

  function disconnect(id:string) {
    let count=0;
    for (const [sid,v] of visits) if (v.hotel===id) { visits.delete(sid); count++; }
    for (const w of waiting.values()) if (w.hotel===id) w.done(null);
    queue.delete(id);
    wake.get(id)?.();
    wake.delete(id);
    return count;
  }
  app.get("/api/fleet/hotels/:id/console-status",read,async(req,reply)=>{
    const me=req.account!, id=site(req);
    if (me.role!=="ADMINISTRATOR" && me.role!=="IT_TECHNICIAN") return reply.forbidden();
    const hotel=hotelId.safeParse(id).success && await db.fleetHotel.findFirst({
      where:{AND:[{id},visibility(me).where]}, select:binding
    });
    if (!hotel) return reply.notFound("Hotel not found.");
    const signal=seen.get(id), license=await db.siteLicense.findUnique({where:{hotelId:id},select:{expires:true}});
    const last=signal?.hash === hotel.keyHash ? signal : undefined;
    const state=!hotel.keyHash ? "revoked" : hotel.supportHeldAt ? "suspended"
      : license && +license.expires <= Date.now() ? "expired"
      : !last || Date.now()-last.at>SEEN ? "offline" : last.allows ? "available" : "disabled";
    const active = state==="available" ? [...visits.values()].filter(v=>v.hotel===id && live(v.id) && v.boundary===boundary(hotel)) : [];
    return {state,at:last?.at ?? null,active:active.length,
      ...(me.role==="ADMINISTRATOR" && {visits:active.map(v=>({actor:v.actor,opened:v.opened,last:v.last}))})};
  });
  app.post("/api/fleet/hotels/:id/disconnect",read,async(req,reply)=>{
    if (req.account!.role!=="ADMINISTRATOR") return reply.forbidden();
    const id=site(req);
    if (!hotelId.safeParse(id).success || !await db.fleetHotel.findFirst({where:{AND:[{id}]},select:{id:true}}))
      return reply.notFound("Hotel not found.");
    const closed=disconnect(id);
    req.auditTarget="/api/fleet/hotels/"+id+"/disconnect/"+closed;
    return {closed};
  });

  // The hotel's five-second check says whether it allows this, and learns whether someone is waiting.
  app.addHook("preHandler", async (req, reply) => {
    if (req.routeOptions.url !== "/api/fleet/report/:id/next") return;
    seen.set(site(req), { at: Date.now(), allows: req.headers["x-console"] === "1",
      hash:createHash("sha256").update((req.headers.authorization ?? "").slice(7)).digest("hex") });
    if (req.headers["x-console"] !== "1") {
      disconnect(site(req));
    } else if (open(site(req))) reply.header("x-console", "1");
  });
  app.post("/api/fleet/hotels/:id/console", read, async (req, reply) => {
    const me = req.account!;
    if (me.role !== "ADMINISTRATOR" && me.role !== "IT_TECHNICIAN") return reply.forbidden("Only administrators and technicians can manage a hotel.");
    const hotel = hotelId.safeParse(site(req)).success ? await db.fleetHotel.findFirst({ where: { AND: [{ id: site(req) }, visibility(me).where] }, select: binding }) : null;
    if (!hotel) return reply.notFound("Hotel not found.");
    if (hotel.supportHeldAt) return reply.conflict("Support access is suspended. Check Fleet Security.");
    const license = await db.siteLicense.findUnique({ where: { hotelId: hotel.id } });
    if (license && +license.expires <= Date.now()) return reply.forbidden("This hotel’s license has expired. Renew it first.");
    const last = seen.get(hotel.id);
    if (!last && Date.now() - started < SEEN) return reply.conflict("The hub has just started and hasn’t heard from this hotel yet. Try again in a minute.");
    if (!last || last.hash!==hotel.keyHash || Date.now() - last.at > SEEN) return reply.conflict("This hotel isn’t reporting right now, so its controller can’t be reached.");
    if (!last.allows) return reply.conflict("Managing from the hub is turned off at this hotel. Turn it on there with FLEET_CONSOLE_ENABLED=1.");
    // Several tabs are fine. Someone who opens very many loses the oldest ones.
    const mine = [...visits.keys()].filter((id) => live(id)?.actorId === me.id);
    for (const id of mine.slice(0, Math.max(0, mine.length - 19))) visits.delete(id);
    const id = randomBytes(32).toString("base64url"), now = Date.now();
    visits.set(id, { id, sid:req.staffSessionId, version:credentialVersion(me), boundary:boundary(hotel), short: randomUUID(), hotel: hotel.id, actorId: me.id, actor: me.username, role: me.role, opened: now, last: now });
    return { session: id, hotel: hotel.name };
  });

  const visitOf = async (req: FastifyRequest, session: string) => {
    const v = live(session), me = req.account!;
    return v && v.hotel === site(req) && v.actorId === me.id && v.sid === req.staffSessionId && await permitted(v, me) ? v : null;
  };
  /** This person's passkeys, and what to sign with one. The page picks those made on its own address: a browser doesn't send that address here. */
  app.get("/api/fleet/hotels/:id/shell", read, async (req, reply) => {
    const me = req.account!, asked = z.object({ session: z.string().max(64) }).safeParse(req.query);
    if (me.role !== "ADMINISTRATOR") return reply.forbidden(ADMINS_ONLY);
    const v = asked.success && await visitOf(req, asked.data.session);
    if (!v) return ended(reply);
    const keys = app.provesKey ? me.passkeys.map(({ id, origin }) => ({ id, origin })) : [];
    if (keys.length) v.asked = { challenge: randomBytes(32).toString("base64url"), at: Date.now() };
    return { keys, only: me.passkeyOnly, ...(keys.length && { challenge: v.asked!.challenge }) };
  });

  app.post("/api/fleet/hotels/:id/shell", read, async (req, reply) => {
    const me = req.account!, asked = shellBody.safeParse(req.body);
    if (me.role !== "ADMINISTRATOR") return reply.forbidden(ADMINS_ONLY);
    if (!asked.success) return reply.badRequest("Enter the six digits from your authenticator app.");
    const v = await visitOf(req, asked.data.session);
    if (!v) return ended(reply);
    if (!app.provesCode) return reply.conflict("The hub has to ask for a code at sign-in first. Set FLEET_MFA_KEY on it.");
    if (guesses.blocked(me.id)) return reply.tooManyRequests("Too many wrong codes. Try again in 15 minutes.");
    if ("passkey" in asked.data) {
      const q = v.asked;
      delete v.asked;
      if (!q || Date.now() - q.at > 5 * 60_000 || !await app.provesKey?.(me, asked.data.passkey, q.challenge)) { guesses.fail(me.id); return reply.badRequest("That passkey didn't work. Try again."); }
    } else if (me.passkeyOnly) return reply.badRequest("This account uses a passkey. Choose “Use your passkey”.");
    else if (!await app.provesCode(me, asked.data.code)) { guesses.fail(me.id); return reply.badRequest("That code didn't work. Wait for the next one and try again."); }
    v.shell = Date.now();
    return reply.code(204).send();
  });

  app.register(async (r) => {
    // Files and JSON go through as they came. The hotel's own routes check them.
    r.removeAllContentTypeParsers();
    r.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: MAX_BODY }, (_req, body, done) => done(null, body));
    const pass = async (req: FastifyRequest, reply: FastifyReply) => {
      const v = live((req.params as { session: string }).session), url = req.url.slice(req.url.indexOf("/", "/api/fleet/remote/".length));
      if (!v || (req.account && (req.account.id !== v.actorId || req.staffSessionId!==v.sid))) return ended(reply);
      req.auditTarget = `/api/fleet/hotels/${v.hotel}/console${url.replace(/^\/api/, "").split("?")[0]}`;
      if (!mayCross(req.method, url, true)) return reply.forbidden("This can only be done at the hotel.");
      if (isShell(url)) {
        if (!v.shell || Date.now() - v.shell > SHELL_QUIET) return reply.preconditionRequired("Confirm that it's you again to use the command line.");
        if (req.method === "POST") v.shell = Date.now();
      }
      if (!await permitted(v, req.account)) return ended(reply);
      const list = queue.get(v.hotel) ?? [];
      if (list.length >= MAX_WAITING) return reply.code(503).send({ message: "The hotel is not keeping up. Try again in a moment." });
      v.last = Date.now();
      const id = randomUUID(), body = req.body as Buffer | undefined;
      const got = await new Promise<Answer | null>((done) => {
        const timer = setTimeout(() => done(null), ANSWER).unref();
        waiting.set(id, { hotel: v.hotel, visit:v, done: (a) => { clearTimeout(timer); done(a); } });
        queue.set(v.hotel, [...list, { id, visit: v.short, actor: v.actor, role: v.role, method: req.method as Job["method"], path: url, ...(body?.length ? { type: req.headers["content-type"], body: body.toString("base64") } : {}) }]);
        wake.get(v.hotel)?.();
      });
      waiting.delete(id);
      if (live(v.id) !== v || (got && !await permitted(v))) return ended(reply);
      if (!got) return reply.code(504).send({ message: "The hotel didn’t answer. Check that it is online, then try again." });
      reply.code(got.status).header("content-security-policy", "sandbox; default-src 'none'").header("x-content-type-options", "nosniff");
      const bytes = Buffer.from(got.body, "base64"), type = got.type ?? "";
      if (!bytes.length) return reply.send();
      if (/^application\/json\b/.test(type)) {
        try { return reply.type("application/json; charset=utf-8").send(JSON.stringify(JSON.parse(bytes.toString("utf8"), harmless))); } catch { return reply.code(502).send({ message: "The hotel sent something the hub can’t read." }); }
      }
      if (!PLAIN.test(type)) return reply.code(502).send({ message: "The hotel sent a kind of file the hub doesn’t open." });
      if (got.file) reply.header("content-disposition", got.file.replace(/[^\x20-\x7e]/g, ""));
      return reply.type(type).send(bytes);
    };
    // Pages put pictures in <img>, which can't carry a sign-in. The unguessable visit in the address stands in for it.
    const signedIn = async (req: FastifyRequest, reply: FastifyReply) => { if (req.method === "GET" && !req.headers.authorization && PICTURE.test(req.url.slice(req.url.indexOf("/", "/api/fleet/remote/".length)))) return; await (read.preHandler as (q: FastifyRequest, p: FastifyReply) => Promise<unknown>)(req, reply); };
    r.route({ method: [...METHODS], url: "/api/fleet/remote/:session/*", bodyLimit: MAX_BODY, logLevel: "warn", preHandler: signedIn, handler: pass });
    r.delete("/api/fleet/remote/:session", { ...read, logLevel: "warn" }, async (req, reply) => {
      const v = visits.get((req.params as { session: string }).session);
      if (v?.actorId === req.account!.id && v.sid===req.staffSessionId) visits.delete(v.id);
      req.auditTarget = `/api/fleet/hotels/${v?.hotel ?? "none"}/console/close`;
      return reply.code(204).send();
    });
  });

  /** Held open until there is something to do. 410 tells the hotel nobody is connected any more. */
  app.post("/api/fleet/report/:id/console", { onRequest: sender }, async (req, reply) => {
    const hotel = site(req);
    if (!open(hotel) && !queue.get(hotel)?.length) return reply.code(410).send();
    if (!queue.get(hotel)?.length) await new Promise<void>((go) => {
      wake.get(hotel)?.();
      const timer = setTimeout(go, HOLD).unref();
      wake.set(hotel, () => { clearTimeout(timer); go(); });
      reply.raw.once("close", go);
    });
    // Whoever hung up must not take the work with them.
    if (reply.raw.destroyed) return;
    const jobs = queue.get(hotel) ?? [];
    queue.delete(hotel);
    const approved = new Map<Visit,boolean>();
    const deliver: Job[] = [];
    for (const j of jobs) {
      const w = waiting.get(j.id);
      if (!w) continue;
      if (!approved.has(w.visit)) approved.set(w.visit, await permitted(w.visit));
      if (approved.get(w.visit) && live(w.visit.id) === w.visit) deliver.push(j);
      else w.done(null);
    }
    const active = deliver.filter(j => waiting.has(j.id));
    return active.length ? active : reply.code(204).send();
  });
  app.post("/api/fleet/report/:id/console/answer", { onRequest: sender, bodyLimit: MAX_ANSWER * 1.5 }, async (req, reply) => {
    const a = answer.safeParse(req.body);
    if (!a.success) return reply.badRequest("Invalid answer.");
    const w = waiting.get(a.data.id);
    if (w?.hotel === site(req)) w.done(a.data);
    return reply.code(204).send();
  });
  app.addHook("onClose", async () => { for (const go of wake.values()) go(); for (const w of waiting.values()) w.done(null); });
}

/** The hotel's side: fetches what someone at the hub asked for and runs it through this hotel's own routes, with their checks and history. */
export class HubConsole {
  private on = false;
  private closed = false;
  private visits = new Set<string>();
  private active = 0;
  constructor(private readonly app: FastifyInstance, private readonly ask: (path: string, body: object, ms: number) => Promise<unknown>,
    /** The hotel's own switch for root shells opened from the hub. */
    private readonly shell = process.env.FLEET_SHELL_ENABLED === "1") {}
  close() { this.closed = true; }
  start() {
    if (this.on || this.closed) return;
    this.on = true;
    void (async () => {
      try {
        while (!this.closed) {
          const jobs = z.array(job).max(MAX_WAITING).safeParse((await this.ask("/console", {}, HOLD + 10_000)) ?? []);
          if (!jobs.success) throw Error("Unknown request from the hub");
          for (const j of jobs.data) {
            // Six at a time, like a browser, so a page of requests can't crowd out the hotel's own staff.
            // A shell waits up to ten seconds for something to show, so it doesn't take one of the six.
            const counts = isShell(j.path) ? 0 : 1;
            while (counts && this.active >= 6) await new Promise((r) => setTimeout(r, 10));
            this.active += counts;
            void this.run(j).then((a) => this.ask("/console/answer", a, 60_000)).catch(() => this.app.log.warn("An answer did not reach the hub.")).finally(() => { this.active -= counts; });
          }
        }
      } catch { /* nobody is connected, or the hub is away: the five-second check starts this again */ }
      this.on = false;
    })();
  }
  private async run(j: Job): Promise<Answer> {
    const say = (status: number, message: string): Answer => ({ id: j.id, status, type: "application/json", body: Buffer.from(JSON.stringify({ message })).toString("base64") });
    if (isShell(j.path) && !this.shell) return say(403, "This hotel doesn't let the hub open its command line. Someone there can allow it by typing “aurora hub-shell on” on the device.");
    if (!mayCross(j.method, j.path, this.shell)) return say(403, "This can only be done at the hotel.");
    const by = ("hub:" + j.actor).slice(0, 80), jti = randomUUID();
    if (!this.visits.has(j.visit)) {
      if (this.visits.size > 500) this.visits.clear();
      this.visits.add(j.visit);
      await this.app.users.addAudit({ username: by, method: "POST", route: "/api/hub-console", target: "/api/hub-console", status: 200 }).catch((error: unknown) => this.app.log.error({ error }, "could not write audit event"));
    }
    relayTokens.add(jti);
    try {
      const token = this.app.jwt.sign({ sub: "fleet-relay", username: by, role: j.role, relay: jti } as never, { expiresIn: 120 });
      const res = await this.app.inject({ method: j.method, url: j.path, headers: { authorization: "Bearer " + token, ...(j.type && { "content-type": j.type }) }, payload: j.body ? Buffer.from(j.body, "base64") : undefined });
      if (res.rawPayload.length > MAX_ANSWER) return say(413, "This is too big to open from the hub. Open it at the hotel.");
      const h = (name: string) => { const v = res.headers[name]; return v === undefined ? undefined : String(v).slice(0, 300); };
      return { id: j.id, status: Math.max(200, res.statusCode), type: h("content-type")?.slice(0, 200), file: h("content-disposition"), body: res.rawPayload.toString("base64") };
    } catch { return say(500, "The hotel could not do that."); }
    finally { relayTokens.delete(jti); }
  }
}
