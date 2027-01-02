import { networkInterfaces } from "node:os";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import sensible from "@fastify/sensible";
import { z } from "zod";
import { ADAPTERS, UnknownActionError } from "./adapters/index.js";
import { airBody, airChange, backBody, knownBody, lookBody, moveBody, type Air } from "./air.js";
import { ControllerError } from "./controllers.js";
import { discoverCastDevices, type DiscoveredCastDevice } from "./discovery.js";
import { carriesBody, carryBody, restBody, uncarryBody, equipmentBody, equipmentChange, reopenBody, restartBody, EquipmentError, whereQuery, type Equipment } from "./equipment.js";
import { DeviceNotFoundError, DuplicateDeviceError, type Monitor } from "./monitor.js";
import { castRules, type CastLive } from "./cast-live.js";
import type { Places } from "./places.js";
import { assignBody, expectedBody, ignoreBody, networksBody, SetupError, type Setup } from "./setup.js";
import type { DeviceStore } from "./store.js";
import { DEVICE_KINDS, DEVICE_STATUSES, PLATFORMS, deviceCreateSchema, deviceUpdateSchema } from "./types.js";

export interface BuildAppOptions {
  store: DeviceStore;
  monitor: Monitor;
  setup?: Setup;
  casting?: CastLive;
  equipment?: Equipment;
  places?: Places;
  air?: Air;
  discover?: (windowMs?: number) => Promise<DiscoveredCastDevice[]>;
  logger?: boolean;
}

const listQuery = z.object({
  q: z.string().optional(),
  status: z.enum(DEVICE_STATUSES).optional(),
  platform: z.enum(PLATFORMS).optional(),
  kind: z.enum(DEVICE_KINDS).optional(),
  room: z.string().optional(),
});

// Only ever a page of our own server. The last part is random, so nobody can guess the page of another room.
const castPage = z.strictObject({ path: z.string().regex(/^\/api\/cast-page\/view\/[\w-]{22}$/) });
const actionBody = z.object({ args: z.record(z.string(), z.string()).optional(), actor: z.string().max(80).optional() }).optional();
const bulkBody = z.object({
  ids: z.array(z.string()).min(1).max(1000),
  action: z.string().min(1),
  args: z.record(z.string(), z.string()).optional(),
  actor: z.string().max(80).optional(),
});

/** Who did it: the backend forwards the signed-in admin; the CLI sends "cli". */
function actorOf(req: { headers: Record<string, unknown> }, fallback = "console"): string {
  const h = req.headers["x-actor"];
  return typeof h === "string" && h.trim() ? h.trim().slice(0, 80) : fallback;
}

function mapError(reply: FastifyReply, error: unknown) {
  if (error instanceof DeviceNotFoundError) return reply.notFound("Device not found");
  if (error instanceof SetupError) return reply.badRequest(error.message);
  if (error instanceof DuplicateDeviceError) return reply.conflict(error.message);
  if (error instanceof UnknownActionError) return reply.badRequest(`This device does not support action ${error.message}`);
  throw error;
}

export function buildApp(options: BuildAppOptions): FastifyInstance {
  const { store, monitor } = options;
  const discover = options.discover ?? discoverCastDevices;
  const app = Fastify({ logger: options.logger ?? true });
  app.register(sensible);

  const resolveId = (ref: string) => store.resolve(ref)?.id;

  app.get("/health", async () => ({ ok: true, ...(options.casting && { overdueStops: options.casting.overdueStops() }), ...(options.equipment && { equipment: options.equipment.health() }), ...(options.air?.health() && { air: options.air.health() }) }));

  app.get("/adapters", async () =>
    ADAPTERS.map((a) => ({ id: a.id, label: a.label })),
  );

  app.get("/summary", async () => monitor.summary());

  app.get("/devices", async (req, reply) => {
    const parsed = listQuery.safeParse(req.query);
    if (!parsed.success) return reply.badRequest(parsed.error.issues.map((i) => i.message).join("; "));
    const { q, status, platform, kind, room } = parsed.data;
    const needle = q?.trim().toLowerCase();
    return store
      .devices()
      .filter((d) => (!status || d.state.status === status) && (!platform || d.platform === platform) && (!kind || d.kind === kind) && (!room || d.roomNumber === room))
      .filter((d) =>
        !needle
          ? true
          : [d.name, d.ip, d.mac, d.roomNumber, d.model, d.brand, d.serial].some((v) => v?.toLowerCase().includes(needle)),
      )
      .sort((a, b) => (a.roomNumber ?? "~").localeCompare(b.roomNumber ?? "~", undefined, { numeric: true }) || a.name.localeCompare(b.name));
  });

  app.post("/devices", async (req, reply) => {
    const parsed = deviceCreateSchema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    try {
      const device = await monitor.create(parsed.data, actorOf(req));
      void monitor.refresh(device.id).catch(() => undefined);
      return reply.code(201).send(device);
    } catch (error) {
      return mapError(reply, error);
    }
  });

  app.get("/devices/:ref", async (req, reply) => {
    const device = store.resolve((req.params as { ref: string }).ref);
    return device ?? reply.notFound("Device not found");
  });

  app.patch("/devices/:ref", async (req, reply) => {
    const id = resolveId((req.params as { ref: string }).ref);
    if (!id) return reply.notFound("Device not found");
    const parsed = deviceUpdateSchema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    try {
      return await monitor.update(id, parsed.data, actorOf(req));
    } catch (error) {
      return mapError(reply, error);
    }
  });

  app.delete("/devices/:ref", async (req, reply) => {
    const id = resolveId((req.params as { ref: string }).ref);
    if (!id) return reply.notFound("Device not found");
    await monitor.remove(id, actorOf(req));
    return reply.code(204).send();
  });

  app.post("/devices/:ref/refresh", async (req, reply) => {
    const id = resolveId((req.params as { ref: string }).ref);
    if (!id) return reply.notFound("Device not found");
    return monitor.refresh(id);
  });

  app.post("/devices/:ref/diagnostics", async (req, reply) => {
    const id = resolveId((req.params as { ref: string }).ref);
    if (!id) return reply.notFound("Device not found");
    return monitor.diagnose(id);
  });

  app.get("/devices/:ref/actions", async (req, reply) => {
    const id = resolveId((req.params as { ref: string }).ref);
    if (!id) return reply.notFound("Device not found");
    return monitor.actions(id);
  });

  app.post("/devices/:ref/actions/:action", async (req, reply) => {
    const { ref, action } = req.params as { ref: string; action: string };
    const id = resolveId(ref);
    if (!id) return reply.notFound("Device not found");
    const parsed = actionBody.safeParse(req.body ?? undefined);
    if (!parsed.success) return reply.badRequest("args must be an object of strings");
    try {
      const result = await monitor.runAction(id, action, parsed.data?.args ?? {}, actorOf(req));
      return reply.code(result.ok ? 200 : 422).send(result);
    } catch (error) {
      return mapError(reply, error);
    }
  });

  app.post("/devices/bulk", async (req, reply) => {
    const parsed = bulkBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(parsed.error.issues.map((i) => i.message).join("; "));
    const { ids, action, args } = parsed.data;
    const actor = actorOf(req);
    const results = await Promise.all(
      ids.map(async (id) => {
        try {
          if (action === "refresh") {
            const d = await monitor.refresh(id);
            return { id, ok: true, message: d.state.status };
          }
          const r = await monitor.runAction(id, action, args ?? {}, actor);
          return { id, ok: r.ok, message: r.message };
        } catch (error) {
          return { id, ok: false, message: error instanceof DeviceNotFoundError ? "Device not found" : error instanceof UnknownActionError ? "Not supported on this device" : (error as Error).message };
        }
      }),
    );
    return { results };
  });

  app.get("/devices/:ref/events", async (req, reply) => {
    const id = resolveId((req.params as { ref: string }).ref);
    if (!id) return reply.notFound("Device not found");
    const limit = Number((req.query as { limit?: string }).limit) || 100;
    return store.events({ deviceId: id, limit: Math.min(limit, 1000) });
  });

  app.get("/events", async (req) => {
    const limit = Number((req.query as { limit?: string }).limit) || 200;
    return store.events({ limit: Math.min(limit, 2000) });
  });

  app.post("/discover", async (req) => {
    const windowMs = Math.min(Math.max(Number((req.query as { windowMs?: string }).windowMs) || 3000, 500), 15_000);
    const found = await discover(windowMs);
    const known = store.devices();
    const results = found.map((f) => {
      const match = known.find((d) => (f.castId && d.castId === f.castId) || d.ip === f.ip);
      return { ...f, deviceId: match?.id ?? null };
    });
    await store.mutate((data) =>
      store.log(data, {
        type: "discovery",
        message: `Discovery found ${found.length} Cast device(s), ${results.filter((r) => !r.deviceId).length} new.`,
      }),
    );
    return results;
  });

  const { setup, casting, equipment } = options;
  if (equipment) {
    const days = (req: { query: unknown }) => Math.min(Math.max(Math.trunc(Number((req.query as { days?: string }).days)) || 31, 1), 366);
    /** Parses what was sent, does the work, and turns a refusal into words for staff. */
    const act = async <T>(reply: FastifyReply, schema: z.ZodType<T>, sent: unknown, run: (v: T) => Promise<unknown>, code = 200) => {
      const parsed = schema.safeParse(sent);
      if (!parsed.success) return reply.badRequest(parsed.error.issues[0].message);
      try {
        const result = await run(parsed.data);
        return result ? reply.code(code).send(result) : reply.notFound("That equipment is no longer on the list.");
      } catch (error) {
        if (error instanceof EquipmentError) return error.taken ? reply.conflict(error.message) : reply.badRequest(error.message);
        throw error;
      }
    };
    const idOf = (req: { params: unknown }) => (req.params as { id: string }).id;
    app.get("/equipment", async () => equipment.view());
    app.get("/equipment/events", async () => equipment.events());
    app.get("/equipment/days", async (req) => equipment.days(days(req)));
    app.get("/equipment/where", async (req, reply) => act(reply, whereQuery, req.query, async ({ mac }) => equipment.where(mac)));
    app.get("/equipment/:id", async (req, reply) => equipment.detail(idOf(req)) ?? reply.notFound("That equipment is no longer on the list."));
    app.post("/equipment", (req, reply) => act(reply, equipmentBody, req.body, (v) => equipment.add(v), 201));
    app.post("/equipment/found", (req, reply) => act(reply, z.strictObject({ address: z.string().max(45) }), req.body, ({ address }) => equipment.accept(address), 201));
    app.post("/equipment/:id/check", (req, reply) => act(reply, z.unknown(), null, () => equipment.recheck(idOf(req))));
    app.post("/equipment/:id/restart", (req, reply) => act(reply, z.strictObject({ careful: z.boolean() }), req.body, ({ careful }) => equipment.restart({ id: idOf(req) }, careful)));
    app.post("/equipment/restart", (req, reply) => act(reply, restartBody, req.body, ({ mac, careful }) => equipment.restart({ mac }, careful)));
    app.post("/equipment/close", (req, reply) => act(reply, restartBody, req.body, (v) => equipment.close(v)));
    app.post("/equipment/reopen", (req, reply) => act(reply, reopenBody, req.body, ({ mac }) => equipment.reopen(mac)));
    app.post("/equipment/rest", (req, reply) => act(reply, restBody, req.body, ({ off }) => equipment.rest(off)));
    app.post("/equipment/carries", (req, reply) => act(reply, carriesBody, req.body, async ({ networks }) => equipment.carries(networks)));
    app.post("/equipment/carry", (req, reply) => act(reply, carryBody, req.body, (v) => equipment.carry(v)));
    app.post("/equipment/uncarry", (req, reply) => act(reply, uncarryBody, req.body, (v) => equipment.uncarry(v)));
    app.patch("/equipment/:id", (req, reply) => act(reply, equipmentChange, req.body, (v) => equipment.change(idOf(req), v)));
    app.delete("/equipment/:id", async (req, reply) => ((await equipment.remove(idOf(req))) ? reply.code(204).send() : reply.notFound("That equipment is no longer on the list.")));
  }
  if (casting) {
    app.get("/casting/live", async () => casting.view());
    app.get("/casting/rules", async () => casting.rules);
    app.post("/casting/rules", async (req, reply) => {
      const parsed = castRules.safeParse(req.body);
      return parsed.success ? casting.setRules(parsed.data, actorOf(req)) : reply.badRequest(parsed.error.issues[0].message);
    });
    app.get("/casting/usage", async (req) => casting.usage(Math.min(Math.max(Math.trunc(Number((req.query as { days?: string }).days)) || 7, 1), 366)));
    app.get("/casting/quality", async () => casting.quality());
    app.post("/casting/test/:id", async (req, reply) => {
      const r = await casting.test((req.params as { id: string }).id, actorOf(req));
      return r === "unknown" ? reply.notFound("That Chromecast is no longer on the list.") : r === "busy" ? reply.conflict("Other tests are running. Try again in a minute.") : r;
    });
    app.get("/casting/pages", async () => casting.pages());
    app.get("/casting/addresses", async () => process.env.CAST_TEST_HOST ? [process.env.CAST_TEST_HOST] : Object.values(networkInterfaces()).flatMap((all) => (all ?? []).filter((a) => a.family === "IPv4" && !a.internal).map((a) => a.address)));
    app.post("/casting/pages/:id", async (req, reply) => {
      const parsed = castPage.safeParse(req.body);
      if (!parsed.success) return reply.badRequest("Send the path of the page.");
      const r = await casting.show((req.params as { id: string }).id, parsed.data.path);
      return r === "unknown" ? reply.notFound("That Chromecast is not connected, or it can’t show the page.") : r;
    });
    app.delete("/casting/pages/:id", async (req, reply) => { casting.hide((req.params as { id: string }).id); return reply.code(204).send(); });
    app.post("/casting/ended", async (req, reply) => {
      const parsed = z.strictObject({ room: z.string().min(1).max(20) }).safeParse(req.body);
      return parsed.success ? casting.ended(parsed.data.room) : reply.badRequest("Say which room.");
    });
  }
  if (options.air) {
    const air = options.air;
    const act = async <T>(reply: FastifyReply, schema: z.ZodType<T>, sent: unknown, run: (v: T) => Promise<unknown>) => {
      const parsed = schema.safeParse(sent);
      if (!parsed.success) return reply.badRequest(parsed.error.issues[0].message);
      try { return (await run(parsed.data)) ?? reply.code(204).send(); }
      catch (error) { if (error instanceof ControllerError) return reply.badRequest(error.message); throw error; }
    };
    app.get("/air", async () => air.view());
    app.get("/air/events", async () => air.events());
    app.post("/air/look", (req, reply) => act(reply, lookBody, req.body, (v) => air.look(v)));
    app.post("/air", (req, reply) => act(reply, airBody, req.body, (v) => air.set(v)));
    app.patch("/air", (req, reply) => act(reply, airChange, req.body, (v) => air.patch(v)));
    app.delete("/air", (_req, reply) => act(reply, z.unknown(), null, () => air.remove()));
    app.post("/air/move", (req, reply) => act(reply, moveBody, req.body, (v) => air.move(v, actorOf(req))));
    app.post("/air/back", (req, reply) => act(reply, backBody, req.body, (v) => air.back(v, actorOf(req))));
    app.post("/air/known", (req, reply) => act(reply, knownBody, req.body, (v) => air.known(v.id, v.known)));
  }
  if (options.places) {
    const places = options.places;
    app.get("/places", async () => ({ wrong: places.view() }));
    app.post("/places/:id", async (req, reply) => {
      const parsed = z.strictObject({ answer: z.enum(["move", "keep"]) }).safeParse(req.body);
      if (!parsed.success) return reply.badRequest("Answer move or keep.");
      return (await places.answer((req.params as { id: string }).id, parsed.data.answer, actorOf(req))) ? { wrong: places.view() } : reply.notFound("That device is no longer on the list.");
    });
  }
  if (setup) {
    const body = <T>(schema: z.ZodType<T>, req: { body: unknown }, reply: FastifyReply): T | undefined => {
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) reply.badRequest(parsed.error.issues[0].message);
      return parsed.data;
    };
    const idOf = (req: { params: unknown }) => (req.params as { id: string }).id;
    app.get("/setup", () => setup.view());
    app.patch("/setup", async (req, reply) => {
      const v = body(networksBody, req, reply);
      if (!v) return reply;
      try {
        await setup.setNetworks(v.networks, actorOf(req));
      } catch (error) {
        return mapError(reply, error);
      }
      void setup.sweep().catch(() => undefined);
      return setup.view();
    });
    app.post("/setup/expected", async (req, reply) => {
      const v = body(expectedBody, req, reply);
      return v ? setup.expect(v.items, actorOf(req)) : reply;
    });
    app.delete("/setup/expected/:id", async (req, reply) =>
      (await setup.unexpect(idOf(req), actorOf(req))) ? reply.code(204).send() : reply.notFound("That device is no longer on the list."));
    app.post("/setup/check", async () => {
      await setup.sweep();
      return setup.view();
    });
    app.post("/setup/arrivals/:id/assign", async (req, reply) => {
      const v = body(assignBody, req, reply);
      if (!v) return reply;
      try {
        const device = await setup.assign(idOf(req), v, actorOf(req));
        return device ? reply.code(201).send(device) : reply.notFound("That device is no longer waiting.");
      } catch (error) {
        return mapError(reply, error);
      }
    });
    app.post("/setup/arrivals/:id/ignore", async (req, reply) => {
      const v = body(ignoreBody, req, reply);
      if (!v) return reply;
      return (await setup.ignore(idOf(req), v.ignored)) ? reply.code(204).send() : reply.notFound("That device is no longer waiting.");
    });
  }

  return app;
}
