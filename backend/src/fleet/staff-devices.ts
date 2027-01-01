import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { idOf as site } from "../params.js";
import type { Provider } from "../oidc.js";
import type { Offer, Reply, request } from "../staff-devices.js";

type Job = { hotel: string; until: number; sent: boolean; job: z.infer<typeof request>; reply?: Reply; wake?: () => void };
const LIFE = 5 * 60_000, HOLD = 25_000, MANY = 20, ALL = 2000;
const text = z.string().max(64_000);
const asked = z.discriminatedUnion("do", [
  z.object({ do: z.literal("offers") }).strict(), z.object({ do: z.literal("next") }).strict(),
  z.object({ do: z.literal("answer"), id: z.string().max(64), refused: z.string().max(300).optional(), sealed: z.object({ key: text, iv: text, data: text }).strict().optional() }).strict(),
]);

/** Carries a staff sign-in to the hotel and its sealed answer back. The hub can't read the answer or make a sign-in up. */
// shortcut: in memory, so a hub restart asks people to start again. Share it if the hub ever runs as more than one.
export class StaffSignIns {
  private readonly jobs = new Map<string, Job>();
  constructor(private readonly providers: Provider[], private readonly origin: string, private readonly now = Date.now) {}

  /** The unguessable ticket the browser waits with, or null while the hotel has too many. */
  add(hotel: string, job: Omit<Job["job"], "id">): string | null {
    for (const [id, j] of this.jobs) if (j.until < this.now()) this.jobs.delete(id);
    if (this.jobs.size >= ALL || [...this.jobs.values()].filter((j) => j.hotel === hotel && !j.reply).length >= MANY) return null;
    const id = randomBytes(32).toString("base64url");
    this.jobs.set(id, { hotel, until: this.now() + LIFE, sent: false, job: { ...job, id } });
    return id;
  }
  private live(id: string) { const j = this.jobs.get(id); return j && j.until >= this.now() ? j : undefined; }

  register(app: FastifyInstance, sender: (q: FastifyRequest, r: FastifyReply) => Promise<unknown>) {
    /** The page of someone who just signed in asks here until the hotel has answered. */
    app.post("/api/device/wait", { bodyLimit: 1024 }, async (req, reply) => {
      const parsed = z.object({ ticket: z.string().max(64) }).strict().safeParse(req.body), j = parsed.success ? this.live(parsed.data.ticket) : undefined;
      if (!j) return reply.code(410).send({ message: "This took too long. Start again." });
      if (!j.reply) await new Promise<void>((go) => { const timer = setTimeout(go, HOLD).unref(); j.wake = () => { clearTimeout(timer); go(); }; reply.raw.once("close", go); });
      if (!j.reply) return reply.code(202).send({});
      this.jobs.delete(j.job.id);
      return j.reply;
    });
    // The hotel's five-second check learns that someone is waiting.
    app.addHook("preHandler", async (req, reply) => {
      if (req.routeOptions.url === "/api/fleet/report/:id/next" && [...this.jobs.values()].some((j) => j.hotel === site(req) && !j.sent && j.until >= this.now())) reply.header("x-staff-device", "1");
    });
    app.post("/api/fleet/report/:id/staff-device", { onRequest: sender, bodyLimit: 128 * 1024 }, async (req, reply) => {
      const parsed = asked.safeParse(req.body), hotel = site(req);
      if (!parsed.success) return reply.badRequest("Invalid request.");
      const q = parsed.data;
      if (q.do === "offers") return { page: this.origin ? this.origin + "/device" : null, providers: this.providers.map(({ id, label, discovery, clientId, issuer, domains }): Offer => ({ id, label, discovery, clientId, issuer, domains })) };
      if (q.do === "next") return [...this.jobs.values()].filter((j) => j.hotel === hotel && !j.sent && j.until >= this.now()).map((j) => { j.sent = true; return j.job; });
      const j = this.live(q.id);
      if (j?.hotel === hotel && !j.reply) { j.reply = q.sealed ? { sealed: q.sealed } : { refused: q.refused ?? "The hotel said no." }; j.wake?.(); }
      return reply.code(204).send();
    });
  }
}
