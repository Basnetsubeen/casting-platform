import sensible from "@fastify/sensible";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import type { EnforcerLike } from "./enforcer.js";
import { accessSetup, type Access } from "./radius.js";
import { account } from "./sign-in.js";
import { inSubnet } from "./generators.js";
import { GUEST_SUBNET } from "./types.js";

const allowlist = (subnets: string[]) => {
  const entry = z.object({
    mac: z
      .string()
      .transform((m) => m.toLowerCase())
      .refine((m) => /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(m), "Invalid MAC address"),
    ip: z
      .string()
      .refine(
        (ip) => z.ipv4().safeParse(ip).success && subnets.some((c) => inSubnet(ip, c)),
        `IP must be inside ${subnets.join(", ")}`,
      ),
    downKbps: z.number().int().min(100).max(10_000_000),
    upKbps: z.number().int().min(100).max(10_000_000),
  });
  return z
    .object({ entries: z.array(entry).max(4096), blocked: z.array(entry.shape.mac).max(10_000).default([]) })
    .refine((b) => new Set(b.entries.map((e) => e.ip)).size === b.entries.length, "Each IP may appear once");
};
/** Control API on the root-only Unix socket; the backend is the only client. */
export function buildApp({ enforcer, access }: { enforcer: EnforcerLike; access?: Access }): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 4 * 1024 * 1024 });
  app.register(sensible);

  app.get("/ready", async () => ({
    ready: enforcer.ready === true,
    subnet: enforcer.guestSubnet,
    subnets: enforcer.guestSubnets,
  }));
  app.get("/health", async () => ({ ok: true, applied: enforcer.applied }));

  app.put("/allowlist", async (req, reply) => {
    const parsed = allowlist(enforcer.guestSubnets ?? [enforcer.guestSubnet ?? GUEST_SUBNET]).safeParse(
      req.body,
    );
    if (!parsed.success) return reply.badRequest(parsed.error.issues.map((i) => i.message).join("; "));
    try {
      await enforcer.apply(parsed.data.entries, [...new Set(parsed.data.blocked)]);
    } catch (error) {
      return reply.badGateway((error as Error).message);
    }
    return reply.code(204).send();
  });

  app.get("/counters", async () => ({ devices: await enforcer.counters() }));

  app.get("/guest-leases", async (_, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!enforcer.guestLeases) return reply.serviceUnavailable();
    return { leases: await enforcer.guestLeases() };
  });

  app.get("/lookup", async (req, reply) => {
    const { ip = "", mac: wanted } = req.query as { ip?: string; mac?: string };
    if (wanted !== undefined) {
      const found = await enforcer.ipOf(wanted.toLowerCase());
      return found ? { ip: found } : reply.notFound("Unknown device");
    }
    const mac = await enforcer.lookup(ip);
    if (!mac) return reply.notFound("Unknown device");
    return { mac };
  });

  if (access) {
    app.put("/access", async (req, reply) => {
      const parsed = accessSetup.safeParse(req.body);
      if (!parsed.success) return reply.badRequest(parsed.error.issues.map((i) => i.path.join(".") + ": " + i.message).join("; "));
      await access.apply(parsed.data);
      return reply.code(204).send();
    });
    app.get("/access", async (req) => {
      const { after, wait } = z.object({ after: z.coerce.number().int().min(0).default(0), wait: z.coerce.number().int().min(0).max(25_000).default(0) }).parse(req.query);
      return access.read(after, wait);
    });
    app.post("/access/certificate", async (req, reply) => {
      const parsed = account.pick({ name: true }).extend({ days: z.number().int().min(1).max(730).optional() }).safeParse(req.body);
      return parsed.success ? access.certify(parsed.data.name, parsed.data.days) : reply.badRequest("The name of a device is needed");
    });
  }

  return app;
}

/**
 * Plain-HTTP responder that guests' port-80 traffic is redirected to before they sign in.
 * Every OS's connectivity probe gets a redirect, which makes the phone open its sign-in sheet.
 */
export function buildResponder(portalUrl: (ip: string) => string): FastifyInstance {
  // Redirects are stateless. A half-open guest request must not block a port change.
  const app = Fastify({ logger: false, forceCloseConnections: true });
  app.get("/api/captive", async (_req, reply) =>
    reply
      .type("application/captive+json")
      .send(JSON.stringify({ captive: true, "user-portal-url": portalUrl(_req.ip) })),
  );
  app.setNotFoundHandler((_req, reply) =>
    reply.code(302).header("location", portalUrl(_req.ip)).header("cache-control", "no-store").send(),
  );
  return app;
}
