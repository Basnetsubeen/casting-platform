import { idOf as id } from "./params.js";
import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAnyPermission, requirePermission } from "./auth.js";
import { areaBody, propertyConflict, clash, passwordNow, portalInput, promoBody, type Area, type AreaInput, type ChargeState, type Way } from "./areas.js";
import { codesOnly, howItLinks, liveCodes } from "./links.js";
import { readGuestNetworks, type GuestNetwork } from "./portal-networks.js";
import { portalSettings } from "./portal-routes.js";
import { DuplicateCodeError } from "./wifi-store.js";
import { zodMessage } from "./zod-message.js";

const DAY = 86_400_000;
const isFree = (m: Way) => m === "terms" || m === "sms";
const PAID: ChargeState[] = ["WAITING", "SENDING", "POSTED", "MANUAL", "UNSURE"];

/** Service areas, their sign-in pages, promotions and what guests bought. */
export function registerAreaRoutes(app: FastifyInstance, networkConfigSocketPath = "") {
  const it = { preHandler: requirePermission("network.manage") };
  const desk = { preHandler: requirePermission("guests.manage") };
  const either = { preHandler: requireAnyPermission("guests.manage", "network.manage") };
  const seen = ({ secret, brand, createdAt: _made, ...a }: Area & { createdAt?: Date }) => ({ ...a, brand: brand && { url: brand.url, fallback: brand.fallback, hasKey: true }, passwordNow: passwordNow({ secret, password: a.password }, new Date()) });

  /** Why guests couldn't sign in with these settings, or null. Fills in the addresses of the chosen networks. */
  async function problem(data: AreaInput, self?: Area, proposed?: Area[], live?: GuestNetwork[]): Promise<{ status: 400 | 409 | 502; message: string } | null> {
    const bad = (message: string) => ({ status: 400 as const, message });
    const others = (proposed ?? await app.wifi.areas()).filter((a) => a.id !== self?.id);
    if (others.some((a) => a.name.toLowerCase() === data.name.toLowerCase())) return { status: 409, message: "Another area already has that name" };
    if (data.bindings.some((b) => b.network)) {
      const networks = live ?? await readGuestNetworks(networkConfigSocketPath).catch(() => null);
      if (!networks) return { status: 502, message: "The network settings can't be read right now. Try again shortly." };
      for (const b of data.bindings) {
        const real = networks.find((n) => n.id === b.network);
        // An area may outlive its network, but can't be newly tied to one that isn't there.
        if (b.network && !real && !self?.bindings.some((v) => v.network === b.network)) return bad("Choose a guest network that exists");
        if (data.kind === "PROPERTY" && b.network && (!real || real.off || !real.signIn))
          return bad("Choose an active guest network with captive sign-in enabled.");
        if (real) b.subnet = real.subnet;
        const host = data.brand && new URL(data.brand.url).hostname;
        if (host && real && !real.preAuthSites.some((s) => host === s || host.endsWith("." + s))) return bad(`Guests on ${real.name} can’t open ${host} before they sign in. Add it to that network’s websites first.`);
      }
    }
    if (data.kind === "PROPERTY") {
      if (!data.bindings.length || !data.portalId) return bad("Assign a guest network and a sign-in page to this hotel.");
      if (data.methods.includes("room") || data.roomPlanIds.length || data.vip.length)
        return bad("Use property codes or free sign-in. Room sign-in needs a separate PMS for each hotel.");
      if (data.methods.some(isFree) && !data.freePlanId) return bad("Choose this hotel’s free plan.");
    }
    const taken = propertyConflict(others,data) ?? clash(others, data.bindings);
    if (taken) return { status: 409, message: `${taken.name} already uses one of these networks` };
    if (data.portalId && !(await app.wifi.portals()).some((p) => p.id === data.portalId)) return bad("Choose a sign-in page that exists");
    const plans = (await app.wifi.listPlans()).filter((p) => p.active), has = (planId: string) => plans.some((p) => p.id === planId);
    if ([...data.roomPlanIds, ...data.vip.map((v) => v.planId), ...(data.freePlanId ? [data.freePlanId] : []), ...(data.password ? [data.password.planId] : [])].some((p) => !has(p))) return bad("Choose plans that are switched on");
    if (data.methods.includes("room") && !data.roomPlanIds.length) return bad("Choose at least one plan for room sign-in");
    if (data.methods.includes("sms") && !await app.texts?.countries()) return bad("Set up text messages first, lower on this page");
    if (data.methods.some(isFree)) {
      const free = data.freePlanId ? plans.find((p) => p.id === data.freePlanId) : plans.find((p) => p.isFreePlan);
      if (!free) return bad("Choose a plan for free sign-in");
      if (free.priceCents) return bad("The plan for free sign-in can't have a price");
    }
    if (data.brand) {
      data.brand.key ??= self?.brand?.key;
      if (!data.brand.key) return bad("Enter the key you share with the brand");
      if (!data.methods.includes(data.brand.fallback === "free" ? "terms" : "code")) return bad(`Switch on ${data.brand.fallback === "free" ? "free sign-in" : "access codes"}, because guests use it while the brand’s page is down`);
    }
    if (data.password && !data.methods.includes("code")) return bad("A shared password needs access codes switched on, because guests type it there");
    return null;
  }
  const refuse = (reply: FastifyReply, p: { status: number; message: string }) => reply.code(p.status).send({ statusCode: p.status, message: p.message });

  // ---- Areas ----
  app.get("/api/wifi/areas", either, async () => (await app.wifi.areas()).map(seen));
  // A network must never lose its portal halfway through a move, even on power loss.
  app.post("/api/wifi/areas/reassign", it, async (req, reply) => {
    const areaId = z.string().min(1).max(64).nullable();
    const parsed = z.object({
      network: z.string().regex(/^(port[1-6]|vlan[1-9]\d{0,3})$/), from: areaId, to: areaId,
    }).strict().safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const { network, from, to } = parsed.data;
    if (from === to) return reply.badRequest("Select a different area");
    const before = await app.wifi.areas();
    const owners = before.filter(a => a.bindings.some(b => b.network === network));
    if (owners.length > 1 || (owners[0]?.id ?? null) !== from)
      return reply.conflict("The service area changed. Refresh before moving this network.");
    if (to && !before.some(a => a.id === to)) return reply.notFound("Area not found");
    const networks = await readGuestNetworks(networkConfigSocketPath).catch(() => null);
    if (!networks) return reply.badGateway("Network settings are unavailable");
    const real = networks.find(n => n.id === network);
    if (!real) return reply.conflict("This guest network is no longer available");
    const proposed = structuredClone(before);
    const changes = proposed.filter(a => a.id === from || a.id === to);
    for (const a of changes) {
      a.bindings = a.bindings.filter(b => b.network !== network);
      if (a.id === to) a.bindings.push({ network, subnet: real.subnet });
      const check = areaBody.shape.bindings.safeParse(a.bindings);
      if (!check.success) return reply.badRequest(zodMessage(check.error));
    }
    for (const a of changes) {
      const p = await problem(a, before.find(old => old.id === a.id), proposed, networks);
      if (p) return refuse(reply, p);
    }
    if (!await app.wifi.commitBindings(before, changes))
      return reply.conflict("Areas changed during the move. Refresh and try again.");
    if (changes.some(a => a.kind === "PROPERTY")) app.reconciler.kick();
    return { saved: true };
  });
  app.post("/api/wifi/areas", it, async (req, reply) => {
    const parsed = areaBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const p = await problem(parsed.data);
    if (p) return refuse(reply, p);
    const created = await app.wifi.createArea({ ...parsed.data, secret: randomBytes(32).toString("hex") });
    if (created.kind === "PROPERTY") app.reconciler.kick();
    return reply.code(201).send(seen(created));
  });
  app.put("/api/wifi/areas/:id", it, async (req, reply) => {
    const parsed = areaBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const self = (await app.wifi.areas()).find((a) => a.id === id(req));
    if (!self) return reply.notFound("Area not found");
    const p = await problem(parsed.data, self);
    if (p) return refuse(reply,p);
    const updated = await app.wifi.updateArea(self.id, parsed.data);
    if (self.kind === "PROPERTY" || updated.kind === "PROPERTY") app.reconciler.kick();
    return seen(updated);
  });
  app.delete("/api/wifi/areas/:id", it, async (req, reply) => {
    const area = (await app.wifi.areas()).find((a) => a.id === id(req));
    if (!area) return reply.notFound("Area not found");
    // Without the area these would stop working, and nobody would know why.
    const codes = liveCodes(await app.wifi.listCodes({ limit: 10_000 }), await app.wifi.listPlans(), new Date()).filter((c) => c.areaIds.length === 1 && c.areaIds[0] === area.id).length;
    if (codes) return reply.conflict(`${codesOnly(codes, "in " + area.name)}. Revoke ${codes === 1 ? "it" : "them"} first.`);
    await app.wifi.deleteArea(area.id);
    return reply.code(204).send();
  });
  /** Null networks when the gateway can't be read: unknown, not fine. */
  app.get("/api/wifi/links", either, async () => {
    const [networks, areas, pages, plans, codes, promos, settings] = await Promise.all([readGuestNetworks(networkConfigSocketPath).catch(() => null),
      app.wifi.areas(), app.wifi.portals(), app.wifi.listPlans(), app.wifi.listCodes({ limit: 10_000 }), app.wifi.promos(), portalSettings(app)]), texts = !!await app.texts?.countries();
    return networks ? howItLinks({ networks, areas, pages, plans, codes, promos, settings, texts, now: new Date() }) : { networks: null, problems: [] };
  });
  app.post("/api/wifi/areas/:id/password", it, async (req, reply) => {
    if (!(await app.wifi.areas()).some((a) => a.id === id(req))) return reply.notFound("Area not found");
    return seen(await app.wifi.updateArea(id(req), { secret: randomBytes(32).toString("hex") }));
  });

  // ---- Sign-in pages ----
  app.get("/api/wifi/portals", either, async () => app.wifi.portals());
  const nameTaken = async (name: string, self?: string) => (await app.wifi.portals()).some((p) => p.id !== self && p.name.toLowerCase() === name.toLowerCase());
  app.post("/api/wifi/portals", it, async (req, reply) => {
    const parsed = portalInput.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    if (await nameTaken(parsed.data.name)) return reply.conflict("Another page already has that name");
    return reply.code(201).send(await app.wifi.createPortal(parsed.data));
  });
  app.put("/api/wifi/portals/:id", it, async (req, reply) => {
    const parsed = portalInput.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    if (!(await app.wifi.portals()).some((p) => p.id === id(req))) return reply.notFound("Page not found");
    if (await nameTaken(parsed.data.name, id(req))) return reply.conflict("Another page already has that name");
    return app.wifi.updatePortal(id(req), parsed.data);
  });
  app.delete("/api/wifi/portals/:id", it, async (req, reply) => {
    const user = (await app.wifi.areas()).find((a) => a.portalId === id(req));
    if (user) return reply.conflict(`${user.name} shows this page. Choose another page there first.`);
    await app.wifi.deletePortal(id(req));
    return reply.code(204).send();
  });

  // ---- Promotions ----
  app.get("/api/wifi/promos", either, async () => app.wifi.promos());
  app.post("/api/wifi/promos", it, async (req, reply) => {
    const parsed = promoBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    try {
      return reply.code(201).send(await app.wifi.createPromo(parsed.data));
    } catch (error) {
      if (error instanceof DuplicateCodeError) return reply.conflict("That promotion code already exists");
      throw error;
    }
  });
  app.delete("/api/wifi/promos/:id", it, async (req, reply) => {
    await app.wifi.deletePromo(id(req));
    return reply.code(204).send();
  });

  // ---- Room charges ----
  app.get("/api/wifi/charges", desk, async () => app.wifi.charges({ limit: 1000 }));
  const act = (from: ChargeState[], patch: (by: string) => Parameters<typeof app.wifi.moveCharge>[2]) => async (req: FastifyRequest, reply: FastifyReply) =>
    (await app.wifi.moveCharge(id(req), from, patch(req.account!.username))) ?? reply.conflict("This charge has changed. Reload the page.");
  app.post("/api/wifi/charges/:id/done", desk, act(["MANUAL", "REFUSED", "UNSURE"], (doneBy) => ({ state: "POSTED", doneAt: new Date(), doneBy, message: null })));
  app.post("/api/wifi/charges/:id/cancel", desk, act(["WAITING", "MANUAL", "REFUSED", "UNSURE"], (doneBy) => ({ state: "CANCELLED", doneAt: new Date(), doneBy })));
  app.post("/api/wifi/charges/:id/send", desk, act(["MANUAL", "REFUSED", "UNSURE"], () => ({ state: "WAITING", attempts: 0, nextTry: new Date(), message: null })));

  // ---- Report ----
  app.get("/api/wifi/areas/report", either, async (req, reply) => {
    const parsed = z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }).safeParse(req.query);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const since = new Date(Date.now() - parsed.data.days * DAY);
    const [areas, sessions, all, plans, { currency }] = await Promise.all([
      app.wifi.areas(), app.wifi.listSessions({ since, limit: 100_000 }), app.wifi.charges({ since, limit: 100_000 }), app.wifi.listPlans(), portalSettings(app)]);
    const charges = all.filter((c) => (c.kind ?? "WIFI") === "WIFI");
    // Money in another currency, from before the hotel changed it, can't be added up with the rest.
    const paid = charges.filter((c) => PAID.includes(c.state) && c.currency === currency);
    const count = (ss: typeof sessions, cs: typeof paid) => ({ signIns: ss.length, devices: new Set(ss.map((s) => s.mac)).size, purchases: cs.length, cents: cs.reduce((n, c) => n + c.amountCents, 0) });
    const known = new Set(areas.map((a) => a.id)), rest = (areaId: string | null) => !areaId || !known.has(areaId);
    const row = (key: string | null, name: string, mine: (areaId: string | null) => boolean) => {
      const ss = sessions.filter((s) => mine(s.areaId));
      return { id: key, name, online: ss.filter((s) => !s.endedAt).length, ...count(ss, paid.filter((c) => mine(c.areaId))) };
    };
    return {
      currency,
      areas: [...areas.map((a) => row(a.id, a.name, (v) => v === a.id)), row(null, "Other networks", rest)].filter((r) => r.id || r.signIns || r.purchases),
      plans: plans.map((p) => ({ id: p.id, name: p.name, ...count(sessions.filter((s) => s.planId === p.id), paid.filter((c) => c.planId === p.id)) })).filter((p) => p.signIns || p.purchases).sort((a, b) => b.signIns - a.signIns),
      attention: charges.filter((c) => ["MANUAL", "REFUSED", "UNSURE"].includes(c.state)).length,
    };
  });
}
