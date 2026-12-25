import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { permissionsFor } from "./permissions.js";
import { Refused, span, type ReviewSource } from "./review.js";
import type { UserRecord } from "./users.js";
import { zodMessage } from "./zod-message.js";

const ID = "sign-in-review", MIN = 60_000, DAY = 86_400_000, WAIT = 30 * MIN, MAX_WAITING = 3;
/** Made by the browser and kept there. Only its hash is stored here. */
export const browserKey = z.string().regex(/^[\w-]{43}$/);
const hash = (key: string) => createHash("sha256").update(key).digest("hex");
export type Gate = { state: "open" } | { state: "wait"; id: string; until: number } | { state: "refused"; message: string };

/** "Chrome on Windows", from what the browser says about itself. Only shown, never trusted. */
export function nameOf(agent: string | undefined) {
  const a = agent ?? "", browser = /Edg\//.test(a) ? "Edge" : /OPR\//.test(a) ? "Opera" : /Firefox\//.test(a) ? "Firefox" : /Chrome\//.test(a) ? "Chrome" : /Safari\//.test(a) ? "Safari" : "A browser";
  const on = /iPhone/.test(a) ? "iPhone" : /iPad/.test(a) ? "iPad" : /Android/.test(a) ? "Android" : /Windows/.test(a) ? "Windows" : /Mac OS X/.test(a) ? "Mac" : /Linux/.test(a) ? "Linux" : null;
  return on ? `${browser} on ${on}` : browser;
}

/** A correct password from a browser this person never used can wait for a colleague. It is what stops a stolen password. */
export class SignIns {
  constructor(private readonly db: PrismaClient, private readonly people: () => Promise<UserRecord[]>, private readonly now = Date.now) {}
  async on() { return ((await this.db.siteConfig.findUnique({ where: { id: ID } }))?.payload as { on?: boolean } | undefined)?.on === true; }
  /** Someone else who may decide. Without one, holding a sign-in would lock the hotel out. */
  private async other(userId: string) { return (await this.people()).some((u) => u.id !== userId && u.active && permissionsFor(u.role).includes("users.manage")); }
  async gate(user: UserRecord, key: string | undefined, from: string | null, agent: string | undefined): Promise<Gate> {
    const on = await this.on(), now = this.now(), at = new Date(now);
    if (!key) return on ? { state: "refused", message: "Reload the page and sign in again. This hotel checks which browser you use." } : { state: "open" };
    const where = { userId_keyHash: { userId: user.id, keyHash: hash(key) } }, seen = { label: nameOf(agent), address: from, lastAt: at };
    const row = await this.db.knownBrowser.findUnique({ where });
    if (row?.state === "APPROVED") { await this.db.knownBrowser.update({ where, data: seen }); return { state: "open" }; }
    if (!on || !(await this.other(user.id))) {
      await this.db.knownBrowser.upsert({ where, create: { ...where.userId_keyHash, ...seen, firstAt: at, state: "APPROVED" }, update: { ...seen, state: "APPROVED" } });
      return { state: "open" };
    }
    if (row?.state === "REFUSED") return { state: "refused", message: "An administrator refused this browser. Ask them to allow it." };
    const waiting = await this.db.knownBrowser.count({ where: { userId: user.id, state: "WAITING", askedAt: { gt: new Date(now - WAIT) }, NOT: { id: row?.id } } });
    if (waiting >= MAX_WAITING) return { state: "refused", message: "Several sign-ins to this account already wait for approval. Ask an administrator." };
    const asked = await this.db.knownBrowser.upsert({ where, create: { ...where.userId_keyHash, ...seen, firstAt: at, askedAt: at, state: "WAITING" }, update: { ...seen, askedAt: at, state: "WAITING" } });
    return { state: "wait", id: asked.id, until: now + WAIT };
  }
  /** What happened to a sign-in that waits. */
  async outcome(id: string, userId: string): Promise<"waiting" | "approved" | "refused"> {
    const row = await this.db.knownBrowser.findFirst({ where: { id, userId } });
    return row?.state === "APPROVED" ? "approved" : row?.state === "WAITING" && +(row.askedAt ?? 0) > this.now() - WAIT ? "waiting" : "refused";
  }
  review(): ReviewSource {
    return {
      id: "staff", name: "Staff sign-ins", needs: "users.manage", kind: "security",
      list: async () => {
        const now = this.now(), [rows, users] = await Promise.all([this.db.knownBrowser.findMany({ where: { OR: [{ state: "WAITING", askedAt: { gt: new Date(now - WAIT) } }, { decidedAt: { gt: new Date(now - 90 * DAY) } }] }, orderBy: { lastAt: "desc" }, take: 200 }), this.people()]);
        const who = new Map(users.map((u) => [u.id, u.username])), name = (id: string) => who.get(id) ?? "A removed account";
        return {
          items: rows.filter((r) => r.state === "WAITING").map((r) => ({ id: r.id, product: "staff" as const, at: +r.askedAt!, level: "critical" as const, title: `${name(r.userId)} signs in from a new browser`,
            detail: `The password was correct. The request ends in ${span(+r.askedAt! + WAIT - now)}. Ask them in person or by phone before you allow it.`,
            facts: [{ label: "Account", value: name(r.userId) }, { label: "Browser", value: r.label }, ...(r.address ? [{ label: "Address", value: r.address }] : [])],
            choices: [{ id: "approve", label: "It is them", does: "They are signed in, and this browser is remembered." }, { id: "refuse", label: "Refuse it", does: "Nobody gets in from this browser. Change the password too: someone knows it.", danger: true }],
            alert: "A staff sign-in from a new browser waits for approval" })),
          past: rows.filter((r) => r.decidedAt).map((r) => ({ id: r.id, at: +r.decidedAt!, by: r.decidedBy ?? "", product: "staff" as const, title: `${name(r.userId)}: ${r.label}`, decision: r.state === "APPROVED" ? "Allowed" : "Refused", note: r.note ?? "" })),
        };
      },
      decide: async (id, choice, by, note) => {
        if (choice !== "approve" && choice !== "refuse") throw new Refused(400, "Choose one of the answers shown.");
        const row = await this.db.knownBrowser.findUnique({ where: { id } });
        // The point is a second person. Whoever stole the password may have the account open elsewhere.
        if (row?.userId === by.id) throw new Refused(403, "Another administrator has to decide about your own sign-in.");
        const { count } = await this.db.knownBrowser.updateMany({ where: { id, state: "WAITING", askedAt: { gt: new Date(this.now() - WAIT) } }, data: { state: choice === "approve" ? "APPROVED" : "REFUSED", decidedBy: by.name, decidedAt: new Date(this.now()), note } });
        if (!count) throw new Refused(409, "This sign-in is no longer waiting. Reload the page.");
      },
    };
  }
  register(app: FastifyInstance) {
    const may = { preHandler: requirePermission("users.manage") }, root = "/api/auth/browsers";
    app.get(root, may, async (_req, reply) => {
      const [on, rows, users] = await Promise.all([this.on(), this.db.knownBrowser.findMany({ where: { state: { not: "WAITING" } }, orderBy: { lastAt: "desc" }, take: 500 }), this.people()]), who = new Map(users.map((u) => [u.id, u.username]));
      return reply.header("Cache-Control", "no-store").send({ on, approvers: users.filter((u) => u.active && permissionsFor(u.role).includes("users.manage")).length,
        browsers: rows.filter((r) => who.has(r.userId)).map((r) => ({ id: r.id, username: who.get(r.userId), label: r.label, address: r.address, firstAt: r.firstAt, lastAt: r.lastAt, allowed: r.state === "APPROVED" })) });
    });
    app.put(root, may, async (req, reply) => {
      const b = z.strictObject({ on: z.boolean() }).safeParse(req.body);
      if (!b.success) return reply.badRequest(zodMessage(b.error));
      if (b.data.on && !(await this.other(req.account!.id))) return reply.conflict("Add a second administrator first. Someone else has to approve a sign-in.");
      await this.db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload: b.data }, update: { payload: b.data } });
      return b.data;
    });
    app.delete(root + "/:id", may, async (req, reply) => {
      const { count } = await this.db.knownBrowser.deleteMany({ where: { id: (req.params as { id: string }).id } });
      return count ? reply.code(204).send() : reply.notFound("It was already removed.");
    });
  }
}
