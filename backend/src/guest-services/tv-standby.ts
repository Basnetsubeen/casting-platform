import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { fromGuestWifi } from "../guest-network.js";
import { roomTvFor } from "./token.js";

/** A TV asks for its room every 20 seconds, and can't be reached in between. */
const HERE = 60_000, DAY = 86_400_000;

/** Standby for hotel TVs that only run our page (Samsung). The page asks the TV itself, so an order waits here for its next visit. */
export class TvStandby {
  /** Screens whose page can do it, with their last visit. */
  private readonly able = new Map<string, { room: string; at: number }>();
  private readonly orders = new Map<string, { id: string; until: number }>();
  private readonly refused = new Map<string, number>();
  constructor(private readonly now = Date.now) {}

  visit(tv: string, room: string, can: boolean): { standby?: string } {
    if (can && this.now() - (this.refused.get(tv) ?? 0) > DAY) this.able.set(tv, { room, at: this.now() }); else this.able.delete(tv);
    const order = this.orders.get(tv);
    return order && order.until > this.now() && this.able.has(tv) ? { standby: order.id } : {};
  }
  /** Leaves the order and says how many TVs will get it. It never waits for them: automations run one after another, and the next may be a threat. */
  ask(room: string): number {
    let asked = 0;
    for (const [tv, t] of this.able) {
      if (this.now() - t.at > HERE) { this.able.delete(tv); this.orders.delete(tv); }
      else if (t.room === room) { this.orders.set(tv, { id: randomUUID(), until: this.now() + HERE }); asked++; }
    }
    return asked;
  }
  /** A guest arrived meanwhile. */
  forget(tv: string) { this.orders.delete(tv); }

  register(app: FastifyInstance, db: PrismaClient) {
    app.post("/api/tv/room/standby", { bodyLimit: 1024 }, async (req, reply) => {
      if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
      const body = z.object({ id: z.uuid(), ok: z.boolean() }).strict().safeParse(req.body);
      if (!body.success) return reply.badRequest("Invalid answer.");
      const found = await roomTvFor(db, req);
      if (!found) return reply.unauthorized("Set up this TV.");
      const tv = found.tv.id;
      if (this.orders.get(tv)?.id === body.data.id) {
        this.orders.delete(tv);
        // Without Samsung's partner right it refuses every time, so it isn't counted as able for a day.
        if (!body.data.ok) { this.refused.set(tv, this.now()); this.able.delete(tv); req.log.warn({ room: found.room.roomNumber }, "A TV refused to go to standby"); }
      }
      return reply.code(204).send();
    });
  }
}
