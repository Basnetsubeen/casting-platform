import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { zodMessage } from "./zod-message.js";
import { CODE_MESSAGES, DEFAULT_PORTAL_SETTINGS, checkCode, normalizeCode, resolveRate, termsExpiry, type PortalSettings } from "./wifi.js";

const signinBody = z.discriminatedUnion("method", [
  z.object({ method: z.literal("terms") }),
  z.object({ method: z.literal("code"), code: z.string().min(1).max(40) }),
]);

const MAX_FAILED_CODES = 10;
const FAIL_WINDOW_MS = 10 * 60_000;

export async function portalSettings(app: FastifyInstance): Promise<PortalSettings> {
  return { ...DEFAULT_PORTAL_SETTINGS, ...(await app.wifi.getPortalSettings()) };
}

/**
 * Public routes the guest portal page calls before the guest is online. The guest is identified
 * by the MAC portal-service knows for the request's source IP; nothing personal is stored.
 */
export function registerPortalRoutes(app: FastifyInstance) {
  // shortcut: in-memory, resets on restart; fine for one gateway.
  const failures = new Map<string, number[]>();
  const recentFailures = (ip: string, now: number) => {
    const list = (failures.get(ip) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);
    failures.set(ip, list);
    return list;
  };

  const identify = async (ip: string, reply: FastifyReply): Promise<string | null> => {
    let mac: string | null = null;
    try {
      mac = await app.portal.lookup(ip);
    } catch (error) {
      app.log.error({ error }, "portal-service lookup failed");
    }
    if (!mac) reply.badRequest("We couldn't identify your device. Reconnect to the Wi-Fi and try again.");
    return mac;
  };

  app.get("/api/portal/config", async () => {
    const settings = await portalSettings(app);
    const free = await app.wifi.freePlan();
    return {
      ...settings,
      freePlan: free?.active
        ? { name: free.name, durationMinutes: free.durationMinutes, downKbps: free.downKbps, upKbps: free.upKbps }
        : null,
    };
  });

  app.get("/api/portal/assets/:id", async (req, reply) => {
    const asset = await app.wifi.getAsset((req.params as { id: string }).id);
    if (!asset) return reply.notFound("Image not found");
    return reply.type(asset.mime).header("cache-control", "public, max-age=86400").send(asset.data);
  });

  app.get("/api/portal/status", async (req) => {
    let mac: string | null = null;
    try {
      mac = await app.portal.lookup(req.ip);
    } catch {
      /* treat as offline */
    }
    const session = mac ? await app.wifi.activeByMac(mac) : null;
    // A device back on a new IP isn't in the allow set under that IP: show sign-in again.
    if (!session || session.expiresAt <= new Date() || session.ip !== req.ip) return { online: false };
    const plan = await app.wifi.getPlan(session.planId);
    return {
      online: true,
      planName: plan?.name ?? "",
      expiresAt: session.expiresAt,
      downKbps: session.downKbps,
      upKbps: session.upKbps,
    };
  });

  app.post("/api/portal/signin", async (req, reply) => {
    const parsed = signinBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const settings = await portalSettings(app);
    const now = new Date();

    if (parsed.data.method === "terms") {
      if (!settings.methodTerms) return reply.forbidden("This sign-in option is turned off.");
      const mac = await identify(req.ip, reply);
      if (!mac) return;
      const plan = await app.wifi.freePlan();
      if (!plan?.active) return reply.serviceUnavailable("Free Wi-Fi isn't available right now. Ask the front desk.");
      const expiresAt = termsExpiry(plan, now);
      await app.wifi.startSession({ mac, ip: req.ip, method: "TERMS", planId: plan.id, codeId: null, ...resolveRate(plan), startedAt: now, expiresAt });
      app.reconciler.kick();
      return { online: true, planName: plan.name, expiresAt };
    }

    if (!settings.methodCode) return reply.forbidden("This sign-in option is turned off.");
    const tries = recentFailures(req.ip, now.getTime());
    if (tries.length >= MAX_FAILED_CODES) {
      return reply.tooManyRequests("Too many tries. Wait a few minutes or ask the front desk.");
    }
    // Counted before any await, so guesses sent all at once can't slip past the limit;
    // given back if the code works.
    const attempt = now.getTime();
    tries.push(attempt);
    const fail = (message: string) => reply.badRequest(message);

    const code = await app.wifi.findCode(normalizeCode(parsed.data.code));
    if (!code) return fail(CODE_MESSAGES.UNKNOWN);
    const plan = await app.wifi.getPlan(code.planId);
    if (!plan) return fail(CODE_MESSAGES.UNKNOWN);
    const mac = await identify(req.ip, reply);
    if (!mac) return;
    const check = checkCode(code, plan, await app.wifi.activeByCode(code.id), mac, now);
    if (!check.ok) return fail(check.message);

    const list = failures.get(req.ip) ?? [];
    if (list.includes(attempt)) list.splice(list.indexOf(attempt), 1);
    if (code.kind === "GUEST" && !code.firstUsedAt) await app.wifi.updateCode(code.id, { firstUsedAt: now });
    await app.wifi.startSession({
      mac,
      ip: req.ip,
      method: "CODE",
      planId: plan.id,
      codeId: code.id,
      ...resolveRate(plan, code),
      startedAt: now,
      expiresAt: check.expiresAt,
    });
    app.reconciler.kick();
    return { online: true, planName: plan.name, expiresAt: check.expiresAt };
  });
}
