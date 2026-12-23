import { Gateway, type GatewayOptions } from "./gateway.js";
import Fastify, { type FastifyInstance } from "fastify";
import sensible from "@fastify/sensible";
import { z } from "zod";
import { reach, reachSchema, ReachError } from "./reach.js";
import { capture, captureSchema, lookup, lookupSchema, policyHits, systemResolve, tables } from "./tools.js";
import { ensureVpnKey, newKeys, peers } from "./vpn.js";
import { loadPortsConfig } from "./store.js";
import { applyPortsConfig, SystemCommandRunner, type CommandRunner, type ApplyPaths } from "./apply.js";
import { PortsConfigValidationError } from "./validate.js";
import { PHYSICAL_PORTS, DEFAULT_ZONE_CONFIG, type PortRole, type ZoneConfig } from "./types.js";

const UNIQUE_ROLES: readonly PortRole[] = ["WAN", "HOTSPOT", "VLAN_TRUNK", "CORPORATE"];

export interface BuildAppOptions {
  paths: ApplyPaths;
  zones?: ZoneConfig;
  gateway?: GatewayOptions;
  runner?: CommandRunner;
  captureCommand?: string;
  resolve?: (name: string) => Promise<string[]>;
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

  function serial<T>(fn: () => Promise<T>) {
    const job = queue.then(fn, fn);
    queue = job.then(
      () => undefined,
      () => undefined,
    );
    return job;
  }
  if (options.gateway) {
    const gateway = new Gateway(options.paths, zones, runner, options.gateway);
    app.addHook("onReady", () => gateway.startup());
    let closed = false;
    let timer: NodeJS.Timeout | undefined;
    const tick = async () => {
      const start = performance.now();
      try {
        await serial(async () => {
          await gateway.recover();
          await gateway.monitor();
        });
      } catch (error) {
        app.log.error(error);
        // Back off on local errors, never accumulate a backlog of stale probes.
        if (!closed) timer = setTimeout(tick, 2000).unref();
        return;
      }
      const delay = Math.max(40, gateway.monitorPeriod() - (performance.now() - start));
      if (!closed) timer = setTimeout(tick, delay).unref();
    };
    app.addHook("onListen", async () => {
      timer = setTimeout(tick, 0).unref();
    });
    app.addHook("onClose", async () => {
      closed = true;
      clearTimeout(timer);
      await queue;
      gateway.close();
    });
    app.get("/gateway", () => serial(() => gateway.state()));
    app.post("/gateway", async (req, reply) => {
      const result = await serial(() => gateway.run(req.body));
      return reply.code(result.status).send(result.body);
    });
  }
  app.get("/health", async () => ({ ok: true }));

  // Kept out of serial(): waiting for replies there would hold up internet failover.
  let testing = false;
  app.post("/reach", async (req, reply) => {
    const parsed = reachSchema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Enter an IPv4 address or a full name such as example.com.");
    if (options.gateway?.simulation) return reply.conflict("The local simulator has no network to test.");
    if (testing) return reply.conflict("Another connection test is running. Try again in a few seconds.");
    testing = true;
    try {
      return await reach(runner, parsed.data.target);
    } catch (error) {
      if (error instanceof ReachError) return reply.conflict(error.message);
      req.log.error({ error }, "Connection test failed to run");
      return reply.internalServerError("The connection test could not run.");
    } finally {
      testing = false;
    }
  });

  app.get("/tables", () => tables(runner));
  // null means "could not be read", never "no traffic".
  app.get("/live", async () => {
    if (options.gateway?.simulation) return { policies: null, peers: null };
    const [policies, connected] = await Promise.all([policyHits(runner), peers(runner)]);
    return { policies, peers: connected };
  });
  // The private half is returned once for the person's own device and kept nowhere.
  app.post("/vpn-key", async () => ({ ...newKeys(), gatewayKey: await ensureVpnKey(options.gateway?.vpnKeyPath) }));
  app.post("/lookup", async (req, reply) => {
    const parsed = lookupSchema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Enter a full name such as example.com.");
    return lookup(parsed.data.name, options.resolve ?? systemResolve);
  });
  let capturing = false;
  app.post("/capture", async (req, reply) => {
    const parsed = captureSchema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Choose a port, up to 60 seconds, and optionally one IPv4 address.");
    if (options.gateway?.simulation) return reply.conflict("The local simulator has no network to record.");
    if (capturing) return reply.conflict("Another recording is running. Try again when it ends.");
    capturing = true;
    try {
      const data = await capture(options.captureCommand ?? "tcpdump", parsed.data);
      return { dataBase64: data.toString("base64") };
    } catch (error) {
      req.log.error({ error }, "Packet capture failed");
      return reply.internalServerError("The recording could not run.");
    } finally {
      capturing = false;
    }
  });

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
      if (options.gateway) {
        const old = current.ports.find((p) => p.portId === portId);
        // Permit the image smoke test to reapply an unchanged factory configuration.
        if (
          current.version === 2 ||
          !old ||
          old.role !== parsed.data.role ||
          old.mode !== parsed.data.mode ||
          old.vlanIds.join() !== parsed.data.vlanIds.join()
        )
          throw new PortsConfigValidationError(["Use the gateway change review for network edits"]);
        await applyPortsConfig(current, zones, runner, options.paths);
        return current;
      }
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

    const scheduled = serial(applyUpdate);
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
