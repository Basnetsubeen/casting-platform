import { it, expect, vi, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { changeRoutes, reportRoutes, routingAction, refusal } from "../src/fleet/routing.js";
import { registerFleet } from "../src/fleet/routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const base = "1".repeat(64);
const settings = { dynamic: null, routes: [], nat: [], mappings: [], forwards: [] };
const raw = {
  base,
  legacy: false,
  simulation: false,
  routing: "off",
  pending: null,
  config: { ...settings, ports: ["local"], tunnels: [{ key: "secret" }] },
};
const payload = routingAction.parse({
  kind: "routing",
  base,
  change: {
    action: "apply",
    settings: {
      ...settings,
      nat: [{ name: "Guests", from: "port2", wan: "routed", address: "203.0.113.77" }],
      dynamic: {
        protocol: "bgp",
        local: 64522,
        remote: 64513,
        peer: "10.20.0.2",
        link: "port4",
        imports: ["172.20.0.0/24"],
        exports: [],
      },
      forwards: [{ name: "Web", protocol: "tcp", port: 8000, to: "10.10.40.20", toPort: 443 }],
    },
  },
});

afterEach(() => vi.unstubAllEnvs());
it("round trips shared source addresses only in outbound NAT rules", () => {
  const shared = { name: "Guests", from: "port2", wan: "routed", address: "203.0.113.77" };
  const config = { ...settings, nat: [shared] };
  expect(reportRoutes({ ...raw, config })?.settings).toEqual(config);
  const accepts = (changes: object) =>
    routingAction.safeParse({ ...payload, change: { action: "apply", settings: { ...config, ...changes } } }).success;
  expect(accepts({})).toBe(true);
  const relay = { ...shared, wan: "relay", address: "10.254.246.2" };
  expect(accepts({ nat: [relay] })).toBe(true);
  expect(reportRoutes({ ...raw, config: { ...config, nat: [relay] } })?.settings.nat).toEqual([relay]);
  expect(accepts({ nat: [{ ...shared, wan: "unknown" }] })).toBe(false);
  expect(accepts({ mappings: [{ name: "Web", wan: shared.wan, address: shared.address, to: "10.10.40.20" }] })).toBe(false);
});
it("omits local keys and never advertises a simulated gateway", () => {
  expect(reportRoutes(raw)?.settings).toEqual(settings);
  expect(reportRoutes({ ...raw, simulation: true })).toBeUndefined();
  expect(reportRoutes({ ...raw, legacy: true })).toBeUndefined();
  for (const field of ["rules", "ports", "vpn", "tunnels", "command"])
    expect(
      routingAction.safeParse({ ...payload, change: { action: "apply", settings: { ...settings, [field]: [] } } })
        .success,
    ).toBe(false);
});
it("checks opt-in and revision before merging with local policy", async () => {
  const send = vi.fn().mockResolvedValue({ status: 200, body: raw });
  vi.stubEnv("FLEET_ROUTING_ENABLED", "0");
  expect((await changeRoutes(payload, "admin", send)).state).toBe("failed");
  expect(send).not.toHaveBeenCalled();
  vi.stubEnv("FLEET_ROUTING_ENABLED", "1");
  expect((await changeRoutes({ ...payload, base: "2".repeat(64) }, "admin", send)).state).toBe("failed");
  expect(send).toHaveBeenCalledTimes(1);
  expect((await changeRoutes(payload, "admin", send)).state).toBe("completed");
  expect(send.mock.calls[2][0]).toMatchObject({
    base,
    actor: "fleet:admin",
    action: "apply",
    plan: { ports: ["local"], tunnels: raw.config.tunnels, dynamic: { protocol: "bgp" } },
  });
});
it("refuses to confirm another trial or an unlearned route", () => {
  const id = randomUUID(),
    pending = { deadline: Date.now() + 20000, id, central: true };
  const current = { ...reportRoutes(raw)!, pending };
  const confirm = routingAction.parse({ kind: "routing", base, change: { action: "confirm", changeId: id } });
  expect(refusal(current, confirm)).toBeNull();
  expect(refusal(current, payload)).toBeTruthy();
  expect(refusal({ ...current, status: "waiting" }, confirm)).toBeTruthy();
  for (const patch of [{ id: randomUUID() }, { central: false }, { deadline: Date.now() - 1 }])
    expect(refusal({ ...current, pending: { ...pending, ...patch } }, confirm)).toBeTruthy();
});
it("queues only for reporting hotels and records the administrator and revision", async () => {
  const hotel = {
    received: new Date(),
    keyHash: "enrolled",
    supportHeldAt: null as Date | null,
    inventory: { configuration: { routing: reportRoutes(raw) } },
  };
  const createMany = vi.fn().mockResolvedValue({ count: 1 });
  const tx = {
    $queryRaw: vi.fn(),
    fleetTask: { createMany, updateMany: vi.fn() },
    fleetHotel: { findUnique: async () => hotel },
    siteLicense: { count: async () => 0 },
  };
  const db = { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) } as unknown as PrismaClient;
  const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db));
  try {
    const admin = bearer((await tokenFor("ADMINISTRATOR")).token);
    const submit = (headers: typeof admin) =>
      app.inject({
        method: "POST",
        url: "/api/fleet/hotels/au-1/actions",
        headers,
        payload: { id: randomUUID(), payload },
      });
    expect((await submit(bearer((await tokenFor("VIEWER")).token))).statusCode).toBe(403);
    hotel.supportHeldAt = new Date();
    expect((await submit(admin)).statusCode).toBe(409);
    hotel.supportHeldAt = null;
    expect((await submit(admin)).statusCode).toBe(202);
    expect(createMany).toHaveBeenCalledOnce();
    expect(createMany.mock.calls[0][0].data[0]).toMatchObject({
      actor: expect.any(String),
      target: "Gateway apply 111111111111",
      hotelId: "au-1",
      payload,
    });
  } finally {
    await app.close();
  }
});

const url = process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)("round trips a revision through the authenticated fleet queue and audit history", async () => {
  expect(new URL(url!).hostname + new URL(url!).pathname).toBe("127.0.0.1/fleet_scope_test");
  const db = new PrismaClient({ datasourceUrl: url });
  const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db));
  const { user, token } = await tokenFor("ADMINISTRATOR");
  const hotelId = "pilot-" + randomUUID().slice(0, 8),
    id = randomUUID();
  const post = (suffix: string, body: object, auth = token) =>
    app.inject({ method: "POST", url: "/api/fleet/" + suffix, headers: bearer(auth), payload: body });
  const path = "hotels/" + hotelId + "/actions";
  try {
    await db.user.create({
      data: { id: user.id, username: hotelId, role: user.role, displayName: hotelId, passwordHash: "disabled" },
    });
    const key = (await post("hotels", { id: hotelId, name: "Test", region: "Local" })).json().key;
    const report = "report/" + hotelId;
    const config = {
      policy: { tv: true, radio: true, cast: true, version: 1 },
      channels: [],
      routing: reportRoutes(raw),
    };
    expect(
      (
        await post(
          report,
          {
            version: 1,
            captured: new Date().toISOString(),
            rooms: [],
            controls: [],
            devices: [],
            configuration: config,
          },
          key,
        )
      ).statusCode,
    ).toBe(204);
    expect((await post(path, { id, payload: { ...payload, base: "2".repeat(64) } })).statusCode).toBe(409);
    expect((await post(path, { id, payload })).statusCode).toBe(202);
    expect((await post(report + "/next", {}, "a".repeat(64))).statusCode).toBe(401);
    expect((await post(report + "/next", {}, key)).json()).toMatchObject({ id, hotelId, payload });
    expect((await post(report + "/next", {}, key)).statusCode).toBe(204);
    expect(
      (await post(report + "/result", { id, state: "completed", outcome: "Trial started." }, key)).statusCode,
    ).toBe(204);
    const rows = (await app.inject({ url: "/api/fleet/" + path, headers: bearer(token) })).json();
    expect(rows[0]).toMatchObject({ id, actor: user.username, kind: "routing", state: "completed" });
  } finally {
    await db.fleetTask.deleteMany({ where: { hotelId } });
    await db.fleetHotel.deleteMany({ where: { id: hotelId } });
    await db.user.deleteMany({ where: { id: user.id, username: hotelId } });
    await app.close();
    await db.$disconnect();
  }
});

it.skipIf(!url)(
  "locks two hotel revisions, rejects stale or partial batches and restores prior NAT and peer settings",
  async () => {
    expect(new URL(url!).hostname + new URL(url!).pathname).toBe("127.0.0.1/fleet_scope_test");
    const db = new PrismaClient({ datasourceUrl: url });
    const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db));
    const { user, token } = await tokenFor("ADMINISTRATOR");
    const ids = ["a", "b"].map((v) => "pilot-" + v + randomUUID().slice(0, 8));
    const root = "hotels/bulk/routing";
    const post = (suffix: string, body: object, auth = token) =>
      app.inject({ method: "POST", url: "/api/fleet/" + suffix, headers: bearer(auth), payload: body });
    const keys = new Map<string, string>();
    const send = async (id: string, routing: unknown) => {
      const configuration = { policy: { tv: true, radio: true, cast: true, version: 1 }, channels: [], routing };
      const res = await post(
        "report/" + id,
        { version: 1, captured: new Date().toISOString(), rooms: [], controls: [], devices: [], configuration },
        keys.get(id),
      );
      expect(res.statusCode, res.body).toBe(204);
    };
    const jobs = async () => {
      const tasks = [];
      for (const id of ids) {
        const key = keys.get(id),
          report = "report/" + id;
        const job = (await post(report + "/next", {}, key)).json();
        expect(job.actor).toBe(user.username);
        expect(
          (await post(report + "/result", { id: job.id, state: "completed", outcome: "Accepted." }, key)).statusCode,
        ).toBe(204);
        tasks.push(job.payload);
      }
      return tasks;
    };
    const peers = [2, 3].map((n) => ({
      endpoint: "10.20.0." + n,
      publicKey: Buffer.alloc(32, n).toString("base64"),
    }));
    const dynamic = {
      protocol: "bgp",
      local: 64512,
      remote: 64513,
      link: "port4",
      peer: peers[0].endpoint,
      peers,
      slots: [1],
      fast: true,
      bfd: true,
      bfdIntervalMs: 100,
      bfdAdaptive: true,
      additional: [{ protocol: "ospf", area: "0.0.0.0", slots: [2], imports: ["172.22.0.0/24"] }],
      redistribute: [{ from: "ospf", to: "bgp", prefixes: ["172.22.0.0/24"] }],
      imports: ["172.20.0.0/24"],
      exports: [],
    };
    for (const patch of [
      { slots: [1, 2] },
      { peers: undefined },
      { bfdIntervalMs: 25 },
      { bfdIntervalMs: 200 },
      { bfdIntervalMs: undefined },
      { bfd: false },
      { redistribute: [{ from: "ospf", to: "bgp", prefixes: ["0.0.0.0/0"] }] },
      { redistribute: [...dynamic.redistribute, { from: "bgp", to: "ospf", prefixes: dynamic.imports }] },
    ]) {
      expect(
        routingAction.safeParse({
          kind: "routing",
          base: "a".repeat(64),
          change: { action: "apply", settings: { ...settings, dynamic: { ...dynamic, ...patch } } },
        }).success,
      ).toBe(false);
    }
    const nat = { name: "Staff", from: "port5", wan: "port1", address: "192.0.2.3" };
    const plan = {
      action: "apply",
      shared: { dynamic, nat: [nat] },
      overrides: { [ids[1]]: { nat: [{ ...nat, address: "192.0.2.5" }] } },
    };
    const preview = async (plan: object) => {
      const res = await post(root, { ids, plan });
      expect(res.statusCode, res.body).toBe(200);
      return res.json().review;
    };
    try {
      await db.user.create({
        data: { id: user.id, username: ids[0], role: user.role, displayName: ids[0], passwordHash: "disabled" },
      });
      for (const id of ids) {
        keys.set(id, (await post("hotels", { id, name: id, region: "Local" })).json().key);
        await send(id, reportRoutes(raw));
      }
      expect((await post(root, { ids, plan }, (await tokenFor("VIEWER")).token)).statusCode).toBe(403);
      expect((await post(root, { ids, plan: { ...plan, shared: { privateKey: "invalid" } } })).statusCode).toBe(400);
      const first = await preview(plan);
      await send(ids[1], reportRoutes({ ...raw, base: "2".repeat(64) }));
      expect((await post(root, { ids, plan, review: first })).statusCode).toBe(409);
      expect(await db.fleetTask.count({ where: { hotelId: { in: ids } } })).toBe(0);
      const review = await preview(plan);
      const apply = { ids, plan, review };
      const results = await Promise.all([post(root, apply), post(root, apply)]);
      expect(results.map((r) => r.statusCode).sort(), results.map((r) => r.body).join()).toEqual([202, 409]);
      const tasks = await jobs();
      const report = (i: number, status = "learned", pending = true) => ({
        base: "3".repeat(64),
        settings: tasks[i].change.settings,
        status,
        pending: pending
          ? { central: true, deadline: Date.now() + 60000, id: randomUUID(), rollout: review.id }
          : null,
      });
      expect(tasks.map((j) => j.change.settings.nat[0].address)).toEqual(["192.0.2.3", "192.0.2.5"]);
      expect(tasks[0].change.settings.dynamic).toEqual(dynamic);
      await send(ids[0], report(0));
      await send(ids[1], report(1, "waiting"));
      const confirm = { action: "confirm", source: review.id };
      expect((await post(root, { ids, plan: confirm })).statusCode).toBe(409);
      await preview({ ...confirm, action: "revert" });
      await send(ids[1], report(1));
      const get = async (path: string) =>
        (await app.inject({ url: "/api/fleet/" + path, headers: bearer(token) })).json();
      expect((await get(root)).some((t: { target: string }) => t.target === "Routing trial " + review.id)).toBe(true);
      expect((await get(root + "/" + review.id))[0].live).toContain("remaining");
      const approved = await preview(confirm);
      expect((await post(root, { ids, plan: confirm, review: approved })).statusCode).toBe(202);
      expect((await jobs()).every((j) => j.change.action === "confirm")).toBe(true);
      for (const [i, id] of ids.entries()) await send(id, report(i, "learned", false));
      const restore = { action: "restore", source: review.id };
      expect((await post(root, { ids, plan: restore, review: await preview(restore) })).statusCode).toBe(202);
      expect((await jobs()).map((j) => j.change.settings)).toEqual([settings, settings]);
      const audit = (
        await app.inject({ url: "/api/fleet/" + root + "/" + review.id, headers: bearer(token) })
      ).json();
      expect(audit).toHaveLength(4);
      expect(audit.find((row: { live?: string }) => row.live).live).toContain("Requested settings active");
      expect(JSON.stringify(audit)).not.toContain(peers[0].publicKey);
      expect(audit[0]).toMatchObject({ state: "completed", actor: user.username });
    } finally {
      await db.fleetTask.deleteMany({ where: { hotelId: { in: ids } } });
      await db.fleetHotel.deleteMany({ where: { id: { in: ids } } });
      await db.user.deleteMany({ where: { id: user.id, username: ids[0] } });
      await app.close();
      await db.$disconnect();
    }
  },
  30000,
);

it.skipIf(!url)(
  "reviews 100 properties together and blocks the whole submission when one site goes on hold",
  async () => {
    expect(new URL(url!).hostname + new URL(url!).pathname).toBe("127.0.0.1/fleet_scope_test");
    const db = new PrismaClient({ datasourceUrl: url });
    const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db));
    const { token } = await tokenFor("ADMINISTRATOR");
    const prefix = "scale-" + randomUUID().slice(0, 8);
    const ids = Array.from({ length: 100 }, (_, i) => prefix + "-" + i);
    const plan = {
      action: "apply",
      shared: {
        routes: [{ portId: "port4", destination: "172.25.0.0/24", gateway: "10.20.0.2", metric: 20 }],
        forwards: [{ name: "Web", protocol: "tcp", port: 8100, to: "10.10.40.3", toPort: 443 }],
      },
    };
    const post = (body: object) =>
      app.inject({ method: "POST", url: "/api/fleet/hotels/bulk/routing", headers: bearer(token), payload: body });
    try {
      const inventory = JSON.parse(JSON.stringify({ configuration: { routing: reportRoutes(raw) } }));
      await db.fleetHotel.createMany({
        data: ids.map((id) => ({
          id,
          name: id,
          region: "Local",
          received: new Date(),
          keyHash: randomUUID(),
          inventory,
        })),
      });
      expect((await post({ ids: [...ids, "extra"], plan })).statusCode).toBe(400);
      const view = await post({ ids, plan });
      expect(view.statusCode, view.body).toBe(200);
      expect(view.json().rows).toHaveLength(100);
      const body = { ids, plan, review: view.json().review };
      expect(
        (await post({ ...body, plan: { action: "apply", shared: { routes: plan.shared.routes } } })).statusCode,
      ).toBe(409);
      await db.fleetHotel.update({ where: { id: ids[55] }, data: { supportHeldAt: new Date() } });
      expect((await post(body)).statusCode).toBe(409);
      expect(await db.fleetTask.count({ where: { hotelId: { in: ids } } })).toBe(0);
      await db.fleetHotel.update({
        where: { id: ids[55] },
        data: { supportHeldAt: null, accessRevision: { increment: 1 } },
      });
      expect((await post(body)).statusCode).toBe(409);
      const next = await post({ ids, plan });
      const result = await post({ ids, plan, review: next.json().review });
      expect(result.statusCode, result.body).toBe(202);
      expect(result.json().queued).toBe(100);
      expect(await db.fleetTask.count({ where: { hotelId: { in: ids }, state: "queued", kind: "routing" } })).toBe(
        100,
      );
    } finally {
      await db.fleetTask.deleteMany({ where: { hotelId: { in: ids } } });
      await db.fleetHotel.deleteMany({ where: { id: { in: ids } } });
      await app.close();
      await db.$disconnect();
    }
  },
  30000,
);

it("accepts bounded route and BFD health without accepting extra peer data or unauthenticated BFD", () => {
  const routingWatch = {
    online: true,
    total: 1,
    alerts: [{ protocol: "bgp", prefix: "172.20.0.0/24", last: Date.now(), changes: 4, withdrawn: false }],
  };
  const peer = {
    protocol: "bgp",
    endpoint: "10.20.0.2",
    authenticated: true,
    active: false,
    established: false,
    bfd: "down",
  };
  expect(reportRoutes({ ...raw, routingWatch, routingPeers: [peer] })).toMatchObject({
    routingWatch,
    routingPeers: [peer],
  });
  expect(reportRoutes({ ...raw, routingWatch, routingPeers: [{ ...peer, secret: "ignore" }] })).toBeUndefined();
  if (payload.change.action !== "apply") throw new Error("wrong fixture");
  const s = payload.change.settings;
  expect(
    routingAction.safeParse({
      ...payload,
      change: { action: "apply", settings: { ...s, dynamic: { ...s.dynamic, bfd: true } } },
    }).success,
  ).toBe(false);
});
