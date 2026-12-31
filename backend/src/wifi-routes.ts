import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { requireAnyPermission, requirePermission } from "./auth.js";
import { portalSettings } from "./portal-routes.js";
import { readGuestNetworks } from "./portal-networks.js";
import { noCodesIn } from "./links.js";
import { inGuestSubnet } from "./guest-network.js";
import { DuplicateCodeError, DuplicateDeviceError } from "./wifi-store.js";
import { codeExpiry, codeStatus, generateCode, normalizeCode, type WifiPlan } from "./wifi.js";
import { zodMessage } from "./zod-message.js";

import { limitsFor } from "./fair-use.js";
import { allowedDeviceBody, dataMb, deviceRulesBody, fairUseBody, kbps, MAX_ALLOWED_DEVICES, planBody, portalBody } from "./wifi-schema.js";
const codeBody = z
  .object({
    kind: z.enum(["GUEST", "SHARED"]),
    planId: z.string().min(1),
    count: z.number().int().min(1).max(200).default(1),
    validFrom: z.coerce.date().optional(),
    validUntil: z.coerce.date().optional(),
    downKbps: kbps.optional(),
    upKbps: kbps.optional(),
    maxDevices: z.number().int().min(1).max(500).optional(),
    /** Different devices that may ever use it. */
    maxUses: z.number().int().min(1).max(100_000).optional(),
    dataMb: dataMb.optional(),
    note: z.string().trim().max(80).optional(),
    /** Areas it works in. Empty means everywhere. */
    areaIds: z.array(z.string().max(64)).max(50).default([]),
    /** A code people can remember, for an event. */
    text: z.string().transform(normalizeCode).pipe(z.string().regex(/^[A-Z0-9]{6,20}$/, "Use 6 to 20 letters and numbers")).optional(),
  })
  .refine((b) => !b.text || b.kind === "SHARED", { message: "Only a shared code can have its own text" })
  .refine((b) => !b.maxUses || b.kind === "SHARED", { message: "Only a shared code has a number of uses" })
  .refine((b) => b.kind === "GUEST" || b.validUntil, { message: "A shared code needs an end date" })
  .refine((b) => !b.validFrom || !b.validUntil || b.validUntil > b.validFrom, { message: "The end must be after the start" })
  .refine((b) => b.kind === "GUEST" || b.count === 1, { message: "Create shared codes one at a time" });
const extendBody = z.object({ minutes: z.number().int().min(1).max(43_200) });
const rateBody = z.object({ downKbps: kbps, upKbps: kbps });
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const usageQuery = z.object({ from: day, to: day });
const ASSET_MIMES = ["image/png", "image/jpeg", "image/webp"] as const;
const MAX_ASSET_BYTES = 4 * 1024 * 1024;
const assetBody = z.object({ mime: z.enum(ASSET_MIMES), dataBase64: z.string().min(1) });

const later = (d: Date, minutes: number) => new Date(d.getTime() + minutes * 60_000);

/** Staff Guest Wi-Fi API: plans and portal design (IT), codes (front desk), sessions and usage (either). */
export function registerWifiRoutes(app: FastifyInstance, networkConfigSocketPath = "") {
  const it = { preHandler: requirePermission("network.manage") };
  const desk = { preHandler: requirePermission("guests.manage") };
  const either = { preHandler: requireAnyPermission("guests.manage", "network.manage") };
  const id = (req: { params: unknown }) => (req.params as { id: string }).id;
  const notFound = (reply: FastifyReply, what: string) => reply.notFound(`${what} not found`);

  // ---- Plans ----
  app.get("/api/wifi/plans", either, async () => app.wifi.listPlans());

  const clearOtherFree = async (keepId: string) => {
    for (const p of await app.wifi.listPlans()) if (p.isFreePlan && p.id !== keepId) await app.wifi.updatePlan(p.id, { isFreePlan: false });
  };

  app.post("/api/wifi/plans", it, async (req, reply) => {
    const parsed = planBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const plan = await app.wifi.createPlan(parsed.data);
    if (plan.isFreePlan) await clearOtherFree(plan.id);
    app.reconciler.kick();
    return reply.code(201).send(plan);
  });

  app.patch("/api/wifi/plans/:id", it, async (req, reply) => {
    const parsed = planBody.partial().safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const old=await app.wifi.getPlan(id(req));
    if (!old) return notFound(reply, "Plan");
    const updated = { ...old, ...parsed.data }, areas = await app.wifi.areas();
    const needs = !updated.active && areas.find((a) => a.freePlanId === old.id || a.roomPlanIds.includes(old.id) || a.password?.planId === old.id || a.vip.some((v) => v.planId === old.id));
    if (needs) return reply.badRequest(`${needs.name} uses this plan. Change that area first.`);
    const free = areas.find((a) => a.methods.includes("terms") && !a.freePlanId);
    if (free && ((old.isFreePlan && !updated.isFreePlan) || (updated.isFreePlan && !updated.active))) return reply.badRequest(`${free.name} needs a free plan that is on.`);
    const plan = await app.wifi.updatePlan(id(req), parsed.data);
    if (parsed.data.isFreePlan) await clearOtherFree(plan.id);
    app.reconciler.kick();
    return plan;
  });

  // ---- Codes ----
  app.post("/api/wifi/codes", desk, async (req, reply) => {
    const parsed = codeBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const { count, text, ...data } = parsed.data, areas = await app.wifi.areas();
    if (data.areaIds.some((a) => !areas.some((v) => v.id === a))) return reply.badRequest("Choose areas that exist");
    if (!(await app.wifi.getPlan(data.planId))?.active) return reply.badRequest("Choose a plan that is switched on");
    if (data.areaIds.length > 1 && areas.some(a=>a.kind==="PROPERTY" && data.areaIds.includes(a.id)))
      return reply.badRequest("Issue a separate access code for each hotel.");
    const closed = noCodesIn(areas, data.areaIds);
    if (closed) return reply.badRequest(`Guests in ${closed.name} can’t type a code. Switch access codes on there first.`);
    const length = await app.roomWifi?.codeLength();
    for (let attempt = 0; attempt < 5; attempt++) {
      const texts = new Set<string>(text ? [text] : []);
      while (texts.size < count) texts.add(generateCode(undefined, length));
      try {
        const codes = await app.wifi.createCodes([...texts], { ...data, createdBy: req.account!.username });
        app.reconciler.kick();
        return reply.code(201).send(codes);
      } catch (error) {
        if (!(error instanceof DuplicateCodeError)) throw error;
        if (text) return reply.conflict("That code is already in use. Choose another.");
      }
    }
    return reply.conflict("Couldn't generate unique codes. Try again.");
  });

  app.get("/api/wifi/codes", desk, async (req) => {
    const q = (req.query as { q?: string }).q;
    const now = new Date();
    const plans = new Map((await app.wifi.listPlans()).map((p) => [p.id, p]));
    const online = new Map<string, number>();
    for (const s of await app.wifi.activeSessions()) if (s.codeId) online.set(s.codeId, (online.get(s.codeId) ?? 0) + 1);
    return (await app.wifi.listCodes({ q })).map((c) => {
      const plan = plans.get(c.planId) as WifiPlan | undefined;
      return {
        ...c,
        planName: plan?.name ?? "",
        status: plan ? codeStatus(c, plan, now) : "expired",
        expiresAt: plan ? codeExpiry(c, plan) : null,
        devicesOnline: online.get(c.id) ?? 0,
      };
    });
  });

  app.post("/api/wifi/codes/:id/revoke", desk, async (req, reply) => {
    if (!(await app.wifi.getCode(id(req)))) return notFound(reply, "Code");
    const code = await app.wifi.updateCode(id(req), { revokedAt: new Date() });
    app.reconciler.kick();
    return code;
  });

  app.post("/api/wifi/codes/:id/extend", desk, async (req, reply) => {
    const parsed = extendBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const code = await app.wifi.getCode(id(req));
    if (!code) return notFound(reply, "Code");
    const { minutes } = parsed.data;
    let updated;
    if (code.kind === "SHARED") {
      updated = await app.wifi.updateCode(code.id, { validUntil: later(code.validUntil ?? new Date(), minutes) });
    } else if (code.firstUsedAt) {
      updated = await app.wifi.updateCode(code.id, { firstUsedAt: later(code.firstUsedAt, minutes) });
    } else {
      return reply.badRequest("This code hasn't been used yet; its time starts at first use.");
    }
    for (const s of await app.wifi.activeByCode(code.id)) await app.wifi.updateSession(s.id, { expiresAt: later(s.expiresAt, minutes) });
    app.reconciler.kick();
    return updated;
  });

  // ---- Sessions ----
  app.get("/api/wifi/sessions", either, async (req) => {
    const active = (req.query as { active?: string }).active === "1" ? true : undefined;
    // The gateway takes at most 4096 devices, so everyone online fits on one list.
    const sessions = await app.wifi.listSessions({ active, limit: active ? 4096 : 1000 });
    const [plans, areas, rules, codes, limits, live] = await Promise.all([
      app.wifi.listPlans().then((l) => new Map(l.map((p) => [p.id, p]))),
      app.wifi.areas().then((l) => new Map(l.map((a) => [a.id, a.name]))),
      app.wifi.deviceRules().then((l) => new Map(l.map((r) => [r.mac, r]))),
      app.wifi.codesById([...new Set(sessions.flatMap((s) => s.codeId ?? []))]).then((l) => new Map(l.map((c) => [c.id, c]))),
      limitsFor(app.wifi, sessions.filter((s) => !s.endedAt), new Date()),
      active ? app.reconciler.live().catch(() => null) : null, // the list still helps while the gateway can't answer
    ]);
    return sessions.map(({ lastDownCounter: _d, lastUpCounter: _u, ...s }) => ({
      ...s,
      planName: plans.get(s.planId)?.name ?? "",
      code: s.codeId ? codes.get(s.codeId)?.code ?? "" : null,
      room: s.codeId ? codes.get(s.codeId)?.roomNumber ?? null : null,
      area: s.areaId ? areas.get(s.areaId) ?? null : null,
      dataPer: plans.get(s.planId)?.dataPer ?? "DAY",
      label: rules.get(s.mac)?.label ?? "",
      rule: rules.get(s.mac) ?? null,
      limit: limits.get(s.id) ?? null,
      now: live?.get(s.mac) ?? null,
    }));
  });

  app.post("/api/wifi/sessions/:id/disconnect", either, async (req, reply) => {
    if (!(await app.wifi.getSession(id(req)))) return notFound(reply, "Session");
    await app.wifi.endSession(id(req), "DISCONNECTED", new Date());
    app.reconciler.kick();
    return { ok: true };
  });

  app.patch("/api/wifi/sessions/:id", either, async (req, reply) => {
    const parsed = rateBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const s = await app.wifi.getSession(id(req));
    if (!s || s.endedAt) return notFound(reply, "Active session");
    const updated = await app.wifi.updateSession(s.id, parsed.data);
    app.reconciler.kick();
    return updated;
  });

  // ---- Lasting limits and blocks for single devices, and busy hours ----
  app.get("/api/wifi/device-rules", either, async () => app.wifi.deviceRules());

  app.post("/api/wifi/device-rules", either, async (req, reply) => {
    const parsed = deviceRulesBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const { macs, ...patch } = parsed.data, now = new Date();
    if (patch.until && patch.until <= now) return reply.badRequest("Choose an end in the future");
    await app.wifi.saveDeviceRules([...new Set(macs)], { ...patch, updatedBy: req.account!.username });
    app.reconciler.kick();
    return { ok: true };
  });

  app.post("/api/wifi/device-rules/clear", either, async (req, reply) => {
    const parsed = deviceRulesBody.pick({ macs: true }).safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    await app.wifi.removeDeviceRules(parsed.data.macs);
    app.reconciler.kick();
    return { ok: true };
  });

  app.get("/api/wifi/fair-use", either, async () => app.wifi.fairUse());

  app.put("/api/wifi/fair-use", it, async (req, reply) => {
    const parsed = fairUseBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    await app.wifi.saveFairUse(parsed.data);
    app.reconciler.kick();
    return parsed.data;
  });

  // ---- Usage ----
  app.get("/api/wifi/usage", either, async (req, reply) => {
    const parsed = usageQuery.safeParse(req.query);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const { from, to } = parsed.data;
    const span = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (!(span >= 0 && span <= 90)) return reply.badRequest("Choose a range of up to 90 days");

    const rows = await app.wifi.usage(from, to);
    const days = new Map<string, { day: string; bytesDown: number; bytesUp: number; macs: Set<string> }>();
    const codes = new Map<string, { bytesDown: number; bytesUp: number }>();
    const devices = new Map<string, { bytesDown: number; bytesUp: number }>();
    const add = (m: Map<string, { bytesDown: number; bytesUp: number }>, k: string, r: { bytesDown: number; bytesUp: number }) => {
      const v = m.get(k) ?? { bytesDown: 0, bytesUp: 0 };
      m.set(k, { bytesDown: v.bytesDown + r.bytesDown, bytesUp: v.bytesUp + r.bytesUp });
    };
    for (const r of rows) {
      const d = days.get(r.day) ?? { day: r.day, bytesDown: 0, bytesUp: 0, macs: new Set<string>() };
      d.bytesDown += r.bytesDown;
      d.bytesUp += r.bytesUp;
      d.macs.add(r.mac);
      days.set(r.day, d);
      if (r.codeId) add(codes, r.codeId, r);
      add(devices, r.mac, r);
    }
    const top = <T extends { bytesDown: number; bytesUp: number }>(list: T[]) =>
      list.sort((a, b) => b.bytesDown + b.bytesUp - (a.bytesDown + a.bytesUp)).slice(0, 20);
    const codeRows = await Promise.all(
      [...codes].map(async ([codeId, v]) => ({ codeId, code: (await app.wifi.getCode(codeId))?.code ?? "", ...v })),
    );
    return {
      days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)).map(({ macs, ...d }) => ({ ...d, devices: macs.size })),
      codes: top(codeRows),
      topDevices: top([...devices].map(([mac, v]) => ({ mac, ...v }))),
    };
  });

  // ---- Devices let through without signing in (printers, phones, scanners) ----
  app.get("/api/wifi/allowed-devices", it, async () => app.wifi.allowedDevices());

  app.post("/api/wifi/allowed-devices", it, async (req, reply) => {
    const parsed = allowedDeviceBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    if (parsed.data.ip && !inGuestSubnet(parsed.data.ip)) return reply.badRequest("Use an address on the guest network, or leave it blank");
    if ((await app.wifi.allowedDevices()).length >= MAX_ALLOWED_DEVICES) return reply.badRequest(`Up to ${MAX_ALLOWED_DEVICES} devices can be allowed`);
    try {
      const device = await app.wifi.addAllowedDevice({ ...parsed.data, createdBy: req.account!.username });
      app.reconciler.kick();
      return reply.code(201).send(device);
    } catch (error) {
      if (error instanceof DuplicateDeviceError) return reply.conflict("That device is already on the list");
      throw error;
    }
  });

  app.delete("/api/wifi/allowed-devices/:id", it, async (req, reply) => {
    if (!(await app.wifi.removeAllowedDevice(id(req)))) return notFound(reply, "Device");
    app.reconciler.kick();
    return reply.code(204).send();
  });

  // ---- Portal design ----
  app.get("/api/wifi/networks", it, async (req, reply) =>
    readGuestNetworks(networkConfigSocketPath).catch((error) => {
      req.log.error({ error }, "Gateway service unavailable");
      return reply.badGateway("The network settings can't be read right now.");
    }));
  app.get("/api/wifi/portal", it, async () => portalSettings(app));

  app.put("/api/wifi/portal", it, async (req, reply) => {
    const parsed = portalBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const next = { ...(await portalSettings(app)), ...parsed.data };
    if (!next.methodTerms && !next.methodCode && !next.methodRoom) return reply.badRequest("Keep at least one sign-in option on");
    if (next.methodRoom && next.roomPlanId && !(await app.wifi.getPlan(next.roomPlanId))?.active) return reply.badRequest("Choose a plan for room sign-in");
    if (next.methodRoom && !next.roomPlanId) return reply.badRequest("Choose a plan for room sign-in");
    if (next.methodTerms && !next.termsText.trim()) return reply.badRequest("Enter terms of use for free access");
    if (next.methodTerms && !next.methodCode && !next.methodRoom && !(await app.wifi.freePlan())?.active) {
      return reply.badRequest("Activate a free plan or keep another sign-in option available");
    }
    await app.wifi.savePortalSettings(parsed.data);
    return portalSettings(app);
  });

  app.post("/api/wifi/assets", { ...it, bodyLimit: 6 * 1024 * 1024 }, async (req, reply) => {
    const parsed = assetBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Upload a PNG, JPEG or WebP image");
    const data = Buffer.from(parsed.data.dataBase64, "base64");
    if (data.length === 0 || data.length > MAX_ASSET_BYTES) return reply.badRequest("Images must be 4 MB or smaller");
    return reply.code(201).send(await app.wifi.putAsset(parsed.data.mime, data));
  });
}
