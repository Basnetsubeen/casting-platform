import { connectionCapacity } from "./capacity.js";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { routingKey } from "./live-routing.js";
import { simulatePolicy } from "./route-simulation.js";
import { routingPreview } from "./routing-preview.js";
import { networkNames } from "./describe.js";
import { Gateway, inventory, type GatewayOptions } from "./gateway.js";
import Fastify, { type FastifyInstance } from "fastify";
import sensible from "@fastify/sensible";
import { z } from "zod";
import { reach, reachSchema, ReachError } from "./reach.js";
import { capture, captureSchema, leases, lookup, lookupSchema, policyHits, systemResolve, tables } from "./tools.js";
import { LineLog, type LineOptions } from "./lines.js";
import { askPair, pairCommand } from "./pair.js";
import { speedTest } from "./speed.js";
import { saveTunnelKey, tunnels } from "./ipsec.js";
import { ensureVpnKey, newKeys, peers } from "./vpn.js";
import { ROUTING_SECRET, routing, saveRoutingKey } from "./routing.js";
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
  lines?: Partial<LineOptions>;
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
    const simulation = options.gateway.simulation, config = () => loadPortsConfig(options.paths.portsConfigPath);
    app.post("/live-routing-key",async(_,reply)=>simulation ? reply.conflict("Routing identities require an appliance.") :
      serial(async()=>({publicKey:await routingKey()})));
    app.post("/routing-preview", async (req, reply) => {
      const {profile,scenario}=(req.body??{}) as {profile?:unknown;scenario?:unknown};
      const live=await config();
      const result = scenario===undefined ? routingPreview(live,profile):simulatePolicy(live,profile,scenario);
      if (result.error) return reply.badRequest(result.error);
      return result;
    });
    const lines = new LineLog({
      file: path.join(path.dirname(options.paths.portsConfigPath), "lines.json"),
      counters: async (id) => { const c = (await inventory(false)).find((p) => p.portId === id)?.counters; return c ? [c.rx, c.tx] : null; },
      take: () => gateway.checks(), hold: (id) => gateway.hold(id),
      test: (address) => speedTest({ base: process.env.SPEED_TEST_URL || "https://speed.cloudflare.com", address }),
      ...options.lines,
    });
    if (!simulation) {
      const minute = setInterval(() => void config().then((c) => lines.record(c)).catch((error) => app.log.error({ error }, "Line history not saved")), 60_000).unref();
      app.addHook("onClose", async () => clearInterval(minute));
    }
    // Not in serial(): a test takes a quarter of a minute, and failover must go on.
    app.get("/lines", async () => lines.read(await config()));
    app.post("/lines", async (req, reply) => {
      const parsed = z.union([z.strictObject({ test: z.string().max(20) }), z.strictObject({ nightly: z.boolean() })]).safeParse(req.body);
      if (!parsed.success) return reply.badRequest("Choose an internet line.");
      if (simulation && "test" in parsed.data) return reply.conflict("The local simulator has no internet line to test.");
      const c = await config();
      if ("nightly" in parsed.data) await lines.nightly(parsed.data.nightly);
      else {
        const no = await lines.refusal(c, parsed.data.test);
        if (no) return reply.conflict(no);
        void lines.run(c, parsed.data.test).catch((error) => app.log.error({ error }, "Speed test not saved"));
      }
      return lines.read(c);
    });
    app.get("/multicast", async () => ({ report: simulation ? null : await gateway.multicast() }));
    app.get("/guest-check", async () => {
      const report = simulation ? null : await gateway.guestCheck();
      if (!report) return { report };
      const plan = await config(), names = networkNames(plan), named = (id: string) => names.get(id) ?? id;
      const servers = report.servers && { ...report.servers, found: report.servers.found.map((f) => ({ ...f, name: named(f.network) })) };
      if (!report.last) return { report: { ...report, servers } };
      const measured = new Map(report.last.networks.map(n => [n.id, n]));
      // A newly added VLAN must not disappear behind the previous successful round.
      const expected = plan.ports.flatMap(p => p.tags
        ? p.tags.filter(t => t.service === "GUEST" && !t.off).map(t => ({ id: "vlan" + t.id, signIn: t.signIn !== false }))
        : p.role === "HOTSPOT" && !p.off ? [{ id: p.interfaceName, signIn: p.signIn !== false }] : []);
      const networks = expected.map(({ id, signIn }) => {
        const n = measured.get(id), name = names.get(id) ?? id;
        if (n && n.signIn === signIn) return { ...n, name };
        return { id, name, signIn, state: "skipped", say: "Waiting for a test of this network.", since: null, checks: [], history: [] };
      });
      return { report: { ...report, servers, last: { ...report.last, networks } } };
    });
    // It tests on its own. This only says "now".
    app.post("/guest-check", async (req, reply) => {
      if (simulation) return reply.conflict("The local simulator has no guest network to test.");
      try { await writeFile(gateway.guestCheckDir + "/ask", ""); } catch (error) {
        req.log.error({ error }, "hotel-guest-check is not running");
        return reply.badGateway("The pretend guest isn’t running. Check hotel-guest-check on the appliance.");
      }
      return { asked: true };
    });
    app.get("/pair", async () => ({ pair: await gateway.pair() }));
    app.post("/pair", async (req, reply) => {
      const parsed = pairCommand.safeParse(req.body);
      if (!parsed.success) return reply.badRequest("Choose what to do with the spare device.");
      if (simulation) return reply.conflict("The local simulator has no spare device.");
      const { action, ...sent } = parsed.data;
      try {
        const { status, body } = await askPair(gateway.pairSocket, "/" + action, sent);
        return reply.code(status).send(body);
      } catch (error) {
        req.log.error({ error }, "hotel-pair unavailable");
        return reply.badGateway("The spare device service does not answer. Check hotel-pair on the appliance.");
      }
    });
    app.get("/gateway", () => serial(() => gateway.state()));
    app.get("/versions", () => gateway.versions());
    app.post("/version", async (req, reply) => {
      const id = z.strictObject({ id: z.guid() }).safeParse(req.body), plan = id.success ? await gateway.version(id.data.id) : null;
      return plan ? { plan } : reply.notFound("That version is no longer kept.");
    });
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
  app.get("/leases", async () => leases(runner, await loadPortsConfig(options.paths.portsConfigPath)));
  // null means "could not be read", never "no traffic".
  app.get("/live", async () => {
    if (options.gateway?.simulation) return { policies: null, forwards: null, seen: null, peers: null, tunnels: null, routing: null };
    const config = await loadPortsConfig(options.paths.portsConfigPath);
    const [counted, connected, links, routes] = await Promise.all([policyHits(runner), peers(runner), tunnels(runner, config), routing(runner, config)]);
    return { ...counted, peers: connected, tunnels: links, routing: routes, capacity: await connectionCapacity() };
  });
  // The private half is returned once for the person's own device and kept nowhere.
  app.post("/vpn-key", async () => ({ ...newKeys(), gatewayKey: await ensureVpnKey(options.gateway?.vpnKeyPath) }));
  // One that was made here is shown once, for the other firewall. One that was typed in is never sent back.
  app.post("/tunnel-key", async (req, reply) => {
    const parsed = z.object({ secret: z.string().regex(/^[\x21-\x7e]{16,128}$/).optional() }).strict().safeParse(req.body ?? {});
    if (!parsed.success) return reply.badRequest("Use 16 to 128 letters, numbers or symbols, without spaces.");
    return serial(() => saveTunnelKey(parsed.data.secret, options.gateway?.tunnelKeysPath));
  });
  app.post("/routing-key", async (req, reply) => {
    const parsed = z.object({ secret: z.string().regex(ROUTING_SECRET).optional() }).strict().safeParse(req.body ?? {});
    if (!parsed.success) return reply.badRequest("Use 8 to 16 letters, numbers or simple symbols. OSPF allows no more.");
    return serial(() => saveRoutingKey(parsed.data.secret, options.gateway?.tunnelKeysPath));
  });
  // An internet provider's PPPoE password. It is never sent back.
  app.post("/line-key", async (req, reply) => {
    const parsed = z.object({ secret: z.string().regex(/^[\x20-\x7e]{1,128}$/) }).strict().safeParse(req.body ?? {});
    if (!parsed.success) return reply.badRequest("Enter the PPPoE password, up to 128 letters, numbers or symbols.");
    return serial(() => saveTunnelKey(parsed.data.secret, options.gateway?.tunnelKeysPath));
  });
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
