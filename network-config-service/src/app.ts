import Fastify, { type FastifyInstance } from "fastify";
import sensible from "@fastify/sensible";
import { z } from "zod";
import { loadPortsConfig } from "./store.js";
import {
  applyPortsConfig,
  SystemCommandRunner,
  type CommandRunner,
  type ApplyPaths,
} from "./apply.js";
import { PortsConfigValidationError } from "./validate.js";
import { PHYSICAL_PORTS, DEFAULT_ZONE_CONFIG, type PortRole, type ZoneConfig } from "./types.js";

const UNIQUE_ROLES: readonly PortRole[] = ["WAN", "HOTSPOT", "VLAN_TRUNK", "CORPORATE"];

export interface BuildAppOptions {
  paths: ApplyPaths;
  zones?: ZoneConfig;
  runner?: CommandRunner;
}

const portUpdateSchema = z.object({
  role: z.enum(["WAN", "HOTSPOT", "VLAN_TRUNK", "CORPORATE", "SPARE"]),
  mode: z.enum(["ACCESS", "TRUNK"]),
  vlanIds: z.array(z.number().int().min(1).max(4094)),
});

export function buildApp(options: BuildAppOptions): FastifyInstance {
  const app = Fastify({ logger: true });
  app.register(sensible);

  const zones = options.zones ?? DEFAULT_ZONE_CONFIG;
  const runner = options.runner ?? new SystemCommandRunner();

  // applyPortsConfig() does an unprotected read-modify-write of the on-disk
  // networkd directory / nftables staged file / ports.json, so two PUTs
  // must never run their read-modify-write + apply concurrently. This
  // in-process promise-chain mutex serializes them: each PUT's work is
  // appended to `queue`, and the next PUT waits for the previous one to
  // settle (success or failure) before its own read starts. This is a
  // single-process in-memory lock, not a distributed one.
  let queue: Promise<unknown> = Promise.resolve();

  app.get("/health", async () => ({ ok: true }));

  app.get("/ports", async () => loadPortsConfig(options.paths.portsConfigPath));

  app.put("/ports/:portId", async (req, reply) => {
    const portId = (req.params as { portId: string }).portId;
    if (!PHYSICAL_PORTS.some((p) => p.portId === portId)) {
      return reply.notFound(`Unknown portId: ${portId}`);
    }

    const parsed = portUpdateSchema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(JSON.stringify(parsed.error.flatten()));

    const applyUpdate = async () => {
      const current = await loadPortsConfig(options.paths.portsConfigPath);
      const incomingRole = parsed.data.role;
      const isUniqueRole = UNIQUE_ROLES.includes(incomingRole);

      const nextConfig = {
        ports: current.ports.map((port) => {
          if (port.portId === portId) return { ...port, ...parsed.data };
          // Auto-swap: if another port currently holds a role that must be
          // unique and the incoming update claims that same role, demote the
          // previous holder to SPARE in the same atomic apply so the whole
          // change validates and applies as one call.
          if (isUniqueRole && port.role === incomingRole) {
            return { ...port, role: "SPARE" as const, mode: "ACCESS" as const, vlanIds: [] };
          }
          return port;
        }),
      };

      await applyPortsConfig(nextConfig, zones, runner, options.paths);
      return nextConfig;
    };

    // Chain this request's work onto the queue so it waits for any
    // in-flight PUT to finish first. `scheduled` carries this request's
    // result/error; `queue` is updated to a version that never rejects, so
    // one request's failure never poisons the chain for later requests.
    const scheduled = queue.then(applyUpdate, applyUpdate);
    queue = scheduled.then(
      () => undefined,
      () => undefined,
    );

    let nextConfig: Awaited<ReturnType<typeof applyUpdate>>;
    try {
      nextConfig = await scheduled;
    } catch (error) {
      if (error instanceof PortsConfigValidationError) {
        return reply.badRequest(error.issues.join("; "));
      }
      req.log.error({ error }, "Failed to apply ports config");
      return reply.internalServerError((error as Error).message);
    }

    return nextConfig;
  });

  return app;
}
