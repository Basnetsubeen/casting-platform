// Run after npm run build. Uses only a new disposable PostgreSQL container on local Docker.
import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { randomBytes, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { PrismaClient } from "@prisma/client";
import { execute } from "../dist/fleet/execute.js";
import { mark } from "../dist/fleet/editions.js";

const base = fileURLToPath(new URL("../", import.meta.url));
const secret = () => randomBytes(32).toString("hex");
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", timeout: 60000 }).trim();
const tick = () => performance.now();
const elapsed = (start) => Math.round(tick() - start);
const log = (phase, data) => console.log(JSON.stringify({ phase, ...data }));
const stats = (values) => {
  assert(values.length);
  const v = [...values].sort((a, b) => a - b);
  return {
    n: v.length,
    p50: v[Math.ceil(v.length * 0.5) - 1],
    p95: v[Math.ceil(v.length * 0.95) - 1],
    max: v.at(-1),
  };
};
async function pool(items, n, fn) {
  const iter = items.values();
  await Promise.all(
    Array.from({ length: n }, async () => {
      for (const item of iter) await fn(item);
    }),
  );
}
async function server() {
  // Separate process so the driver does not contribute to hub memory or event loop samples.
  const { default: fastify } = await import("fastify");
  const { default: sensible } = await import("@fastify/sensible");
  const { default: jwt } = await import("@fastify/jwt");
  const { PrismaUserStore, ensureBootstrapAdmin } = await import("../dist/users.js");
  const { registerUserRoutes } = await import("../dist/user-routes.js");
  const { registerAudit } = await import("../dist/audit.js");
  const { registerFleet } = await import("../dist/fleet/routes.js");
  const db = new PrismaClient();
  const app = fastify();
  app.register(sensible);
  app.register(jwt, { secret: secret() });
  app.decorate("users", new PrismaUserStore(db));
  registerAudit(app);
  registerUserRoutes(app);
  registerFleet(app, db);
  await ensureBootstrapAdmin(app.users, "admin", process.env.TEST_PASS);
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();
  process.on("disconnect", () => process.exit(0));
  process.on("message", () => {
    process.send({
      peakMiB: Math.round(process.resourceUsage().maxRSS / 1024),
      lagMaxMs: Math.round(lag.max / 1e6),
      lagP99Ms: Math.round(lag.percentile(99) / 1e6),
    });
    lag.reset();
  });
  process.send(address);
}
async function run() {
  const wifi = process.argv[2] === "--wifi";
  const waves = Number(process.argv[wifi ? 3 : 2] ?? 1);
  assert(Number.isInteger(waves) && waves >= 1 && waves <= 8, "Expected 1 to 8 waves");
  const socket = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}");
  assert(
    socket.startsWith("unix://") && !process.env.DOCKER_HOST,
    "Use a local Docker context without DOCKER_HOST",
  );
  const pass = secret();
  const container = docker(
    "run",
    "--rm",
    "--pull=never",
    "-d",
    "-p",
    "127.0.0.1::5432",
    "-e",
    "POSTGRES_PASSWORD=" + pass,
    "postgres:16",
  );
  let child, hub;
  const shards = [];
  try {
    const port = docker("port", container, "5432/tcp").match(/^127\.0\.0\.1:(\d+)$/)[1];
    const url = (name) =>
      "postgresql://postgres:" + pass + "@127.0.0.1:" + port + "/" + name + "?connection_limit=16";
    const env = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NODE_ENV: "test",
      PRISMA_HIDE_UPDATE_MESSAGE: "1",
      DATABASE_URL: url("hub"),
      TEST_PASS: secret(),
    };
    for (let i = 0; i < 80; i++) {
      try {
        docker("exec", container, "pg_isready", "-q", "-h", "127.0.0.1", "-U", "postgres");
        break;
      } catch {
        await sleep(300);
      }
    }
    for (const name of ["hub", "edge"]) {
      docker("exec", container, "createdb", "-U", "postgres", name);
      execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
        cwd: base,
        env: { ...env, DATABASE_URL: url(name) },
        timeout: 90000,
      });
    }
    hub = new PrismaClient({ datasourceUrl: url("hub") });
    child = fork(fileURLToPath(import.meta.url), ["hub"], { cwd: base, env });
    const message = async () => {
      const [reply] = await once(child, "message", { signal: AbortSignal.timeout(30000) });
      return reply;
    };
    const host = await message();
    assert.match(host, /^http:\/\/127\.0\.0\.1:\d+$/);
    const metrics = async () => {
      child.send("metrics");
      return message();
    };
    if (wifi) {
      const { exerciseWifi } = await import("./fleet-wifi-load.mjs");
      return await exerciseWifi({
        waves,
        hub,
        password: env.TEST_PASS,
        edgeUrl: url("edge"),
        metrics,
        http: client(host),
        pool,
        log,
        stats,
        elapsed,
        tick,
      });
    }
    // Only one local writer per database, as on independently deployed appliances.
    for (let i = 0; i < 12; i++) {
      const name = "edge" + i;
      docker("exec", container, "createdb", "-U", "postgres", "-T", "edge", name);
      shards.push(new PrismaClient({ datasourceUrl: url(name).replace("limit=16", "limit=2") }));
    }
    await exercise(waves, hub, shards, host, env.TEST_PASS, metrics);
  } finally {
    child?.kill();
    await Promise.allSettled([hub?.$disconnect(), ...shards.map((db) => db.$disconnect())]);
    docker("stop", "-t", "2", container);
  }
}

function client(host) {
  let admin;
  async function http(path, data, status = 200, key = admin) {
    const t = tick();
    const res = await fetch(host + path, {
      method: data ? "POST" : "GET",
      signal: AbortSignal.timeout(data && path.includes("/report/") ? 10000 : 35000),
      redirect: "error",
      headers: {
        ...(key ? { authorization: "Bearer " + key } : {}),
        ...(data ? { "content-type": "application/json" } : {}),
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    const bytes = await res.arrayBuffer();
    const str = Buffer.from(bytes).toString();
    assert.equal(res.status, status, path + " " + res.status + " " + (res.ok ? "" : str.slice(0, 180)));
    const body = str ? JSON.parse(str) : null;
    return { body, ms: elapsed(t), bytes: Number(res.headers.get("content-length") || bytes.byteLength) };
  }
  http.login = async (password) => {
    admin = (await http("/api/auth/login", { username: "admin", password })).body.token;
    assert(admin);
  };
  return http;
}

async function exercise(waves, hub, shards, host, password, metrics) {
  const size = 250,
    rooms = 200;
  const fleet = Array.from({ length: 2000 }, (_, i) => ({
    id: "site-" + String(i).padStart(4, "0"),
    key: secret(),
    index: i,
  }));
  const catalog = Array.from({ length: 24 }, (_, n) => ({
    id: "ch-" + n,
    number: n + 1,
    name: "Station " + n,
    kind: n < 20 ? "TV" : "RADIO",
    version: 1,
    source: "udp://239.0.0." + (n + 1) + ":5000",
    guideId: null,
    backupSource: null,
    isActive: true,
  }));
  const changes = {
    lineup: catalog.map((c) => c.number),
    landing: {
      title: "Winter",
      subtitle: "Welcome",
      color: "#801234",
      font: "classic",
      shape: "pill",
      art: "skyline",
      clock: true,
      weather: true,
    },
    tablet: { tv: true, radio: true, cast: false },
  };
  const root = "/api/fleet/hotels";
  const http = client(host);
  await http.login(password);
  const sitePath = (h) => "/api/fleet/report/" + h.id;
  const roomId = (h, i) => h.id + "-" + (i + 101);
  const marks = (h) =>
    Array.from({ length: rooms }, (_, i) =>
      mark({ roomNumber: roomId(h, i), id: roomId(h, i), publication: null }),
    );
  async function report(h, publishing) {
    const captured = new Date().toISOString();
    const data = {
      version: 1,
      captured,
      controls: [],
      configuration: {
        channels: catalog,
        publishing,
        policy: { tv: true, radio: true, cast: true, version: 1 },
      },
      rooms: publishing.map((r) => ({ number: r.number, active: true, tablet: captured, requests: 0 })),
      devices: publishing.map((r) => ({
        id: createHash("sha256")
          .update(r.number)
          .digest("hex")
          .slice(0, 32)
          .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/, "$1-$2-4$3-8$4-$5"),
        room: r.number,
        kind: "tv",
        platform: "lg-webos",
        status: "online",
        checked: captured,
        seen: captured,
      })),
    };
    return (await http(sitePath(h), data, 204, h.key)).ms;
  }
  const seeded = tick();
  await hub.fleetHotel.createMany({
    data: fleet.map((h) => ({
      id: h.id,
      name: "Hotel " + h.id,
      region: "Test",
      keyHash: createHash("sha256").update(h.key).digest("hex"),
    })),
  });
  await Promise.all(
    shards.map(async (edge, shard) => {
      await edge.iptvChannel.createMany({ data: catalog });

      // Each shard uses hotel-prefixed room numbers and shared channel definitions.
      await edge.$executeRaw`INSERT INTO "Room"(id,"roomNumber","chromecastIp","pairingCode","pairingCodeUntil","updatedAt")
 SELECT n,n,'192.0.2.1','0000',now(),now() FROM (SELECT 'site-'||lpad(i::text,4,'0')||'-'||r AS n FROM generate_series(${shard}::int,${waves * size - 1}::int,${shards.length}::int) i CROSS JOIN generate_series(101,300) r) s`;
    }),
  );
  const times = [];
  await pool(fleet, 16, async (h) => {
    times.push(await report(h, marks(h)));
    if (times.length % 500 === 0) log("seed", { hotels: times.length, ms: elapsed(seeded) });
  });
  const overview = await http(root + "?page=80");
  assert.equal(overview.body.summary.rooms, 400000);
  assert.equal(overview.body.summary.hotels, 2000);
  assert.equal(overview.body.rows.length, 25);
  log("ready", {
    node: process.version,
    waves,
    ms: elapsed(seeded),
    reports: stats(times),
    listMs: overview.ms,
    ...(await metrics()),
  });
  const rollups = [];
  for (let index = 0; index < waves; index++) {
    const targets = fleet.slice(index * size, (index + 1) * size);
    const reportTimes = [],
      pollTimes = [],
      lists = [],
      deliveries = [];
    await pool(targets, 16, async (h) => {
      await report(h, marks(h));
    });
    const start = tick();
    let running = true;
    const idle = fleet.filter((h) => !targets.includes(h));
    let cursor = 0;
    const background = async () => {
      while (running) {
        const h = idle[cursor++ % idle.length];
        const t = tick();
        pollTimes.push((await http(sitePath(h) + "/next", {}, 204, h.key)).ms);
        await sleep(Math.max(1, 60 - elapsed(t)));
      }
    };
    const listing = async () => {
      while (running) {
        lists.push((await http(root + "?page=10")).ms);
        await sleep(500);
      }
    };
    // At fleet scale, keep other sites reporting while publications are in flight.
    const beats = [];
    let other = (index * 1000) % idle.length;
    const heartbeat = async () => {
      while (running) {
        const h = idle[other++ % idle.length],
          t = tick();
        const current = marks(h);
        if (h.index < index * size) for (const r of current) r.revision = 2;
        beats.push(await report(h, current));
        await sleep(Math.max(1, 120 - elapsed(t)));
      }
    };
    const monitors = Promise.allSettled([
      listing(),
      ...Array.from({ length: 18 }, background),
      ...Array.from({ length: waves > 1 ? 4 : 0 }, heartbeat),
    ]);
    let original;
    try {
      for (const kind of ["publish", "rollback"]) {
        const t = tick();
        const preview =
          kind === "publish"
            ? await http(root + "/bulk/preview", {
                title: "Wave " + index,
                changes,
                targets: targets.map((h) => ({ id: h.id, rooms: null })),
              })
            : await http(root + "/bulk/rollback/" + original, { hotels: targets.map((h) => h.id) });
        const { id, plan } = preview.body;
        assert.equal(plan.hotels.length, size);
        assert.equal(
          plan.hotels.reduce((n, h) => n + h.rooms.length, 0),
          size * rooms,
        );
        if (kind === "publish") original = id;
        const submit = await http(root + "/bulk/submit/" + id, { confirmed: true }, 202);
        const detail = await http(root + "/bulk/history/" + id);
        assert.equal(detail.body.tasks.length, size);
        assert.deepEqual(detail.body.plan, plan);
        log("queue", {
          kind,
          preview: preview.ms,
          submit: submit.ms,
          history: detail.ms,
          bytes: detail.bytes,
        });
        const dispatch = tick();
        await Promise.all(
          shards.map(async (edge, shard) => {
            for (const h of targets.filter((h) => h.index % shards.length === shard)) {
              const began = tick();
              const path = sitePath(h);
              const { body: task } = await http(path + "/next", {}, 200, h.key);
              assert.equal(task.payload.batchId, id);
              assert.equal(task.payload.kind, kind);
              assert.equal(task.payload.rooms.length, rooms);
              assert(task.payload.rooms.every((r) => r.number.startsWith(h.id + "-")));
              const receipt = await execute(edge, h.id, task, () => {
                throw Error("Unexpected device call");
              });
              assert.equal(receipt.state, "completed", receipt.outcome);
              const rows = await edge.room.findMany({
                where: { roomNumber: { in: task.payload.rooms.map((r) => r.number) } },
                select: { id: true, roomNumber: true, publication: true },
              });
              assert.equal(rows.length, rooms);
              const publishing = rows.map(mark);
              for (const r of publishing) {
                assert.equal(r.revision, kind === "publish" ? 1 : 2);
                for (const k of ["lineupId", "landingId", "tabletId"])
                  assert.equal(r[k], kind === "publish" ? task.id : null);
              }
              reportTimes.push(await report(h, publishing));
              await http(path + "/result", receipt, 204, h.key);
              deliveries.push(elapsed(began));
            }
          }),
        );
        const result = await http(root + "/bulk/history/" + id + "/results");
        assert.equal(result.body.tasks.length, size);
        assert(result.body.tasks.every((t) => t.state === "completed"));
        const summary = {
          index,
          kind,
          preview: preview.ms,
          submit: submit.ms,
          history: detail.ms,
          bytes: detail.bytes,
          delivery: elapsed(dispatch),
          results: result.ms,
          total: elapsed(t),
        };
        rollups.push(summary);
        log("batch", summary);
      }
    } finally {
      running = false;
      for (const r of await monitors) if (r.status === "rejected") throw r.reason;
    }
    log("wave", {
      index,
      ms: elapsed(start),
      idlePolls: stats(pollTimes),
      list: stats(lists),
      reports: stats(reportTimes),
      background: beats.length ? stats(beats) : null,
      perHotel: stats(deliveries),
      ...(await metrics()),
    });
  }
  const sum = async (fn) => (await Promise.all(shards.map(fn))).reduce((s, n) => s + n, 0);
  assert.equal(
    await sum((edge) =>
      edge.roomPublication.count({ where: { revision: 2, tabletId: null, landingId: null, lineupId: null } }),
    ),
    waves * size * rooms,
  );
  const completed = (db) => db.fleetTask.count({ where: { state: "completed" } });
  assert.equal(await completed(hub), waves * size * 2);
  assert.equal(await sum(completed), waves * size * 2);
  assert.equal(await hub.fleetBatch.count({ where: { submitted: { not: null } } }), waves * 2);
  assert.equal(await hub.auditEvent.count({ where: { username: "admin", status: 202 } }), waves * 2);
  log("verified", {
    hotels: waves * size,
    rooms: waves * size * rooms,
    publishMs: stats(rollups.filter((b) => b.kind === "publish").map((b) => b.total)),
    rollbackMs: stats(rollups.filter((b) => b.kind === "rollback").map((b) => b.total)),
  });
}
if (process.send && process.argv[2] === "hub") await server();
else await run();
