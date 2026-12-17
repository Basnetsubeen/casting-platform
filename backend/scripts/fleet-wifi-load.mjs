// Run via fleet-load.mjs --wifi [cycles]. No existing database or appliance is used.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { crc32, deflateSync } from "node:zlib";
import { Prisma, PrismaClient } from "@prisma/client";
import { execute } from "../dist/fleet/execute.js";
import { mark } from "../dist/fleet/editions.js";
import { applyWireless, PlanInUse, readWireless } from "../dist/fleet/wireless.js";

const digest = (data) => createHash("sha256").update(data).digest("hex");
const size = 250,
  rooms = 200,
  workers = 12;
const root = "/api/fleet/hotels",
  bulk = root + "/bulk/";
const reportPath = (h) => "/api/fleet/report/" + h.id;

// A deterministic RGB image with enough entropy to exercise real transfers.
function artwork() {
  const word = (n) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  function chunk(type, data) {
    const payload = Buffer.concat([Buffer.from(type), data]);
    return Buffer.concat([word(data.length), payload, word(crc32(payload))]);
  }
  const width = 512,
    height = 320;
  let state = 1;
  const rows = Array.from({ length: height }, () => {
    const row = Buffer.alloc(width * 3 + 1);
    for (let i = 1; i < row.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      row[i] = state >>> 24;
    }
    return row;
  });
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.concat([word(width), word(height), Buffer.from([8, 2, 0, 0, 0])])),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function prepare(hub, edgeUrl, sites) {
  await hub.fleetHotel.createMany({
    data: sites.map((h) => ({
      id: h.id,
      name: "Hotel " + h.id,
      region: "Test",
      keyHash: digest(h.key),
    })),
  });
  // Existing audit activity ensures the log is not benchmarked against an empty table.
  await hub.$executeRaw`INSERT INTO "AuditEvent" (id,at,username,method,route,target,status)
    SELECT 'event-'||n, now()-n*interval '1 second','fixture','POST','/history','/history',200
    FROM generate_series(1,100000) n`;
  const db = new PrismaClient({ datasourceUrl: edgeUrl });
  try {
    // Hotel-wide settings use singleton keys. A shared schema would invalidate isolation.
    // Bound DDL locks per transaction under stock PostgreSQL limits.
    for (let first = 0; first < size; first += 10) {
      const range = Prisma.raw(first + ".." + Math.min(first + 9, size - 1));
      await db.$executeRaw`DO $$
      DECLARE i integer; tbl text; s text;
      BEGIN
        FOR i IN ${range} LOOP
          s := 'hotel_'||i;
          EXECUTE format('CREATE SCHEMA %I',s);
          FOREACH tbl IN ARRAY ARRAY['Room','RoomPublication','SiteConfig','WifiPlan','WifiCode','WifiSession','FleetTask','PortalAsset'] LOOP
            EXECUTE format('CREATE TABLE %I.%I (LIKE public.%I INCLUDING ALL)',s,tbl,tbl);
          END LOOP;
        END LOOP;
      END $$`;
    }
  } finally {
    await db.$disconnect();
  }
}
async function seed(edge, h) {
  await edge.$executeRaw`INSERT INTO "Room"(id,"roomNumber","chromecastIp","pairingCode","pairingCodeUntil","updatedAt")
    SELECT ${h.id}||'-'||n,n::text,'192.0.2.1','0000',now(),now() FROM generate_series(101,300) n`;
  await edge.siteConfig.create({
    data: {
      id: "portal",
      payload: {
        hotelName: "Hotel " + h.id,
        networkName: "WiFi-" + h.id,
        headline: "Welcome to " + h.id,
        brandColor: "#543210",
      },
    },
  });
  await edge.wifiPlan.createMany({
    data: Array.from({ length: 13 }, (_, i) => ({
      id: "local-" + i,
      name: i ? "Plan " + i : "Original",
      isFreePlan: i === 0,
      active: true,
      downKbps: 5000 + h.index,
      upKbps: 1000,
      maxDevices: 2,
      durationMinutes: 120,
    })),
  });
  await edge.$executeRaw`INSERT INTO "WifiSession"(id, mac, ip, method, "planId","downKbps","upKbps","startedAt","expiresAt","endedAt")
    SELECT n::text, 'test-'||n, '192.0.2.1','TERMS','local-0',5000,1000,now()-interval '2 days',now()-interval '1 day',now()-interval '1 day' FROM generate_series(1,2000) n`;
  await edge.$executeRaw`INSERT INTO "WifiCode"(id,code,kind,"planId","createdBy")
    SELECT n::text, 'test-'||n,'GUEST','local-1','fixture' FROM generate_series(1,200) n`;
}
async function inventory(edge) {
  const rows = await edge.room.findMany({
    orderBy: { roomNumber: "asc" },
    select: { id: true, roomNumber: true, updatedAt: true, isActive: true },
  });
  assert.equal(rows.length, rooms);
  assert.equal(await edge.roomPublication.count(), 0);
  assert(rows.every((r, i) => r.roomNumber === String(101 + i) && r.isActive));
  return rows;
}

// Confirm that one reference prevents deletion of the entire set, even when
// other rows in the same DELETE were eligible. Run outside measured batches.
async function checkProtection(edgeUrl, h, restore, change) {
  const edge = new PrismaClient({ datasourceUrl: edgeUrl + "&schema=hotel_" + h.index });
  const plan = h.applied.plans.find((p) => p.id.startsWith("wf-"));
  const job = {
    restore,
    change,
    art: [],
    wifi: { before: h.applied, after: { ...h.initial, revision: h.applied.revision + 1 } },
  };
  const blocked = async () => {
    await assert.rejects(applyWireless(edge, h.id, "guard-test", job), PlanInUse);
    assert.deepEqual(await readWireless(edge), h.applied);
  };
  try {
    await edge.$executeRaw`INSERT INTO "WifiCode" (id,code,kind,"planId","createdBy")
      VALUES ('guard','guard','GUEST',${plan.id},'fixture')`;
    await blocked();
    await edge.$executeRaw`DELETE FROM "WifiCode" WHERE id='guard'`;
    await edge.$executeRaw`INSERT INTO "WifiSession" (id,mac,ip,method,"planId","downKbps","upKbps","startedAt","expiresAt")
      VALUES ('guard','test','192.0.2.1','TERMS',${plan.id},5000,1000,now(),now()+interval '1 hour')`;
    await blocked();
    await edge.$executeRaw`DELETE FROM "WifiSession" WHERE id='guard'`;
  } finally {
    await edge.$disconnect();
  }
}

export async function exerciseWifi({
  waves,
  hub,
  password,
  edgeUrl,
  metrics,
  http,
  pool,
  log,
  stats,
  elapsed,
  tick,
}) {
  const sites = Array.from({ length: size }, (_, index) => ({
    id: "hotel-" + index,
    index,
    key: randomBytes(32).toString("hex"),
  }));
  const image = artwork();
  const start = tick();
  await http.login(password);
  await prepare(hub, edgeUrl, sites);
  const edges = (fn) =>
    pool(sites, workers, async (h) => {
      const edge = new PrismaClient({
        datasourceUrl: edgeUrl.replace("limit=16", "limit=1") + "&schema=hotel_" + h.index,
      });
      try {
        await fn(edge, h);
      } finally {
        await edge.$disconnect();
      }
    });
  async function report(h, wifi) {
    const captured = new Date().toISOString();
    const publishing = h.rows.map((r) => mark({ ...r, publication: null }));
    return (
      await http(
        reportPath(h),
        {
          version: 1,
          captured,
          controls: [],
          rooms: publishing.map((r) => ({ number: r.number, active: true, tablet: captured, requests: 0 })),
          devices: h.deviceIds.map((id, i) => ({
            id,
            room: publishing[i].number,
            kind: "tv",
            platform: "lg-webos",
            status: "online",
            checked: captured,
            seen: captured,
          })),
          configuration: {
            publishing,
            wifi,
            channels: [],
            policy: { tv: true, cast: true, radio: true, version: 1 },
          },
        },
        204,
        h.key,
      )
    ).ms;
  }
  await edges(async (edge, h) => {
    await seed(edge, h);
    h.rows = await inventory(edge);
    h.deviceIds = h.rows.map((r) =>
      digest(r.id)
        .slice(0, 32)
        .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/, "$1-$2-4$3-8$4-$5"),
    );
    h.initial = await readWireless(edge);
    assert.equal(h.initial.portal.networkName, "WiFi-" + h.id);
  });
  log("seed", {
    ms: elapsed(start),
    hotels: size,
    rooms: size * rooms,
    artBytes: image.length,
    node: process.version,
  });
  const plans = Array.from({ length: 24 }, (_, i) => ({
    name: "Plan " + (i + 1),
    use: i === 0 ? "free" : i === 1 ? "room" : "code",
    downKbps: 25000 + i * 1000,
    upKbps: 5000,
    maxDevices: 4,
    durationMinutes: 1440,
  }));
  const totals = [];
  for (let cycle = 0; cycle < waves; cycle++) {
    await pool(sites, workers, (h) => report(h, { ...h.initial, revision: cycle * 2 }));
    const summary = (await http(root)).body.summary;
    assert.equal(summary.hotels, size);
    assert.equal(summary.rooms, size * rooms);
    const reads = { audit: [], history: [], dashboard: [] };
    const expected = [];
    const receipts = new Map(sites.map((h) => [h.id, []]));
    async function post(path, body, status = 200) {
      const r = await http(bulk + path, body, status);
      expected.push({ target: bulk + path, status });
      return r;
    }
    let running = true;
    const watch = async (key, url) => {
      while (running) {
        const r = await http(url);
        if (key === "audit") assert.equal(r.body.length, 200);
        reads[key].push(r.ms);
        await sleep(200);
      }
    };
    const monitors = Promise.allSettled([
      watch("audit", "/api/audit?limit=200"),
      watch("history", bulk + "history?scope=wifi"),
      watch("dashboard", root),
    ]);
    const originalTasks = new Map();
    try {
      const art = await post("art", { mime: "image/png", dataBase64: image.toString("base64") });
      assert.equal(art.body.id, "wf-" + digest(image));
      const changes = {
        wifi: {
          design: {
            headline: "By the sea " + cycle,
            backgroundAssetId: art.body.id,
            brandColor: "#105365",
            methodRoom: true,
            methodTerms: true,
            methodCode: true,
            primaryMethod: "room",
          },
          plans,
        },
      };
      const targets = sites.map((h) => ({ id: h.id, rooms: null }));
      let original;
      for (const kind of ["publish", "rollback"]) {
        const publish = kind === "publish",
          t = tick();
        const preview = publish
          ? await post("preview", { title: "Wi-Fi " + cycle, targets, changes })
          : await post("rollback/" + original, { hotels: sites.map((h) => h.id) });
        const { id, plan } = preview.body;
        if (publish) original = id;
        const reviewed = new Map(plan.hotels.map((h) => [h.id, h]));
        assert.equal(reviewed.size, size);
        assert.equal(preview.body.actor, "admin");
        assert.equal(preview.body.rollbackOf, publish ? null : original);
        for (const h of sites) {
          const entry = reviewed.get(h.id);
          assert.equal(entry.rooms.length, 0);
          assert.deepEqual(entry.wifi.before, publish ? { ...h.initial, revision: cycle * 2 } : h.applied);
          assert.equal(entry.wifi.after.portal.networkName, h.initial.portal.networkName);
          assert.equal(entry.wifi.after.portal.hotelName, h.initial.portal.hotelName);
        }
        const submit = await post("submit/" + id, { confirmed: true }, 202);
        const detail = await http(bulk + "history/" + id);
        assert.deepEqual(detail.body.plan, plan);
        assert.equal(detail.body.tasks.length, size);
        const dispatch = tick(),
          samples = { claim: [], apply: [], report: [], receipt: [], hotel: [] };
        let received = 0;
        await edges(async (edge, h) => {
          const began = tick(),
            path = reportPath(h);
          const {
            body: task,
            ms,
            bytes,
          } = await http(path + "/next", h.knownArt ? { knownArt: h.knownArt } : {}, 200, h.key);
          samples.claim.push(ms);
          received += bytes;
          assert.equal(task.actor, "admin");
          assert.equal(task.payload.art?.length ?? 0, publish && !h.knownArt ? 1 : 0);
          assert.equal(task.hotelId, h.id);
          assert.equal(task.payload.batchId, id);
          assert.equal(task.payload.kind, kind);
          assert.equal(task.payload.rooms.length, 0);
          assert.equal(task.payload.restore, publish ? null : originalTasks.get(h.id));
          if (publish) originalTasks.set(h.id, task.id);
          receipts.get(h.id).push({ id: task.id, kind });
          const apply = tick();
          const receipt = await execute(edge, h.id, task, () => {
            throw Error("Unexpected device call");
          });
          samples.apply.push(elapsed(apply));
          assert.equal(receipt.state, "completed", receipt.outcome);
          const current = await readWireless(edge);
          assert.deepEqual(current, reviewed.get(h.id).wifi.after);
          if (publish) {
            assert.equal(current.revision, cycle * 2 + 1);
            assert.equal(current.portal.headline, changes.wifi.design.headline);
            assert.equal(current.portal.backgroundAssetId, art.body.id);
            assert.equal(current.portal.roomPlanId, "local-2");
            assert.equal(current.plans.length, 25);
            assert.deepEqual(
              current.plans.filter((p) => p.isFreePlan).map((p) => p.id),
              ["local-1"],
            );
            for (const { use, ...plan } of plans) {
              const { id, active, isFreePlan, ...actual } = current.plans.find((p) => p.name === plan.name);
              assert(active);
              assert.equal(isFreePlan, use === "free");
              assert.deepEqual(actual, plan);
            }
            const stored = await edge.portalAsset.findUniqueOrThrow({ where: { id: art.body.id } });
            assert.equal(digest(stored.data), digest(image));
            h.applied = current;
            h.knownArt = [current.portal.backgroundAssetId];
          } else {
            assert.deepEqual(current, { ...h.initial, revision: cycle * 2 + 2 });
            assert.equal(await edge.wifiSession.count(), 2000);
            assert.equal(await edge.wifiCode.count(), 200);
          }
          assert.deepEqual(await inventory(edge), h.rows);
          const local = await edge.fleetTask.findUniqueOrThrow({
            where: { id: task.id },
            select: { actor: true, hotelId: true, state: true, kind: true, batchId: true },
          });
          assert.deepEqual(local, { actor: "admin", hotelId: h.id, state: "completed", kind, batchId: id });
          samples.report.push(await report(h, current));
          samples.receipt.push((await http(path + "/result", receipt, 204, h.key)).ms);
          samples.hotel.push(elapsed(began));
        });
        const results = await http(bulk + "history/" + id + "/results");
        const tasks = results.body.tasks;
        assert.equal(tasks.length, size);
        assert.equal(new Set(tasks.map((task) => task.hotelId)).size, size);
        assert(tasks.every((task) => task.state === "completed" && reviewed.has(task.hotelId)));
        const result = {
          cycle,
          kind,
          preview: preview.ms,
          submit: submit.ms,
          history: detail.ms,
          historyBytes: detail.bytes,
          dispatch: elapsed(dispatch),
          results: results.ms,
          total: elapsed(t),
          received,
          ...Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, stats(v)])),
          ...(await metrics()),
        };
        totals.push(result);
        log("batch", result);
        if (publish) {
          await post("submit/" + id, { confirmed: true }, 409);
          if (cycle === waves - 1) {
            await checkProtection(edgeUrl, sites[0], originalTasks.get(sites[0].id), changes.wifi);
            log("guards", { code: true, session: true });
          }
        }
      }
    } finally {
      running = false;
      for (const r of await monitors) if (r.status === "rejected") throw r.reason;
    }
    const audits = (await http("/api/audit?limit=200")).body.filter(
      (a) => a.username === "admin" && a.method === "POST" && a.target?.startsWith(bulk),
    );
    assert.equal(audits.length, expected.length * (cycle + 1));
    assert.deepEqual(
      audits
        .slice(0, expected.length)
        .map(({ target, status }) => ({ target, status }))
        .reverse(),
      expected,
    );
    assert.equal(
      await hub.fleetTask.count({ where: { state: "completed", actor: "admin", slot: null } }),
      size * 2 * (cycle + 1),
    );
    assert.equal(
      await hub.fleetBatch.count({ where: { actor: "admin", submitted: { not: null } } }),
      2 * (cycle + 1),
    );
    const actions = [];
    await pool(sites, workers, async (h) => {
      const r = await http(root + "/" + h.id + "/actions");
      actions.push(r.ms);
      assert.equal(r.body.length, 2 * (cycle + 1));
      for (const { id, kind } of receipts.get(h.id)) {
        const entry = r.body.find((e) => e.id === id);
        assert(
          entry &&
            entry.kind === kind &&
            entry.actor === "admin" &&
            entry.finished &&
            entry.state === "completed",
        );
        assert(!("payload" in entry) && !("prior" in entry));
      }
    });
    const history = await http(bulk + "history?scope=wifi");
    assert.equal(history.body.rows.length, 2 * (cycle + 1));
    assert.equal((await http(bulk + "history?scope=rooms")).body.rows.length, 0);
    log("audit", {
      cycle,
      verified: audits.length,
      actions: stats(actions),
      ...Object.fromEntries(Object.entries(reads).map(([k, v]) => [k, stats(v)])),
    });
  }
  // Exercise audit writes independently of the batch workflow. One draft per
  // property, all using the public API, with no additional dispatches.
  const auditUrl = "/api/audit?limit=1000";
  const previous = (await http(auditUrl)).body;
  const seen = new Set(previous.map((row) => row.id));
  const previewTimes = [],
    drafts = new Set();
  const burstStart = tick();
  await pool(sites, workers, async (h) => {
    const draft = await http(bulk + "preview", {
      title: "Audit check " + h.id,
      targets: [{ id: h.id, rooms: null }],
      changes: { wifi: { design: { headline: "Audit preview" }, plans: [] } },
    });
    assert.equal(draft.body.plan.hotels[0].id, h.id);
    assert.equal(draft.body.submitted, null);
    drafts.add(draft.body.id);
    previewTimes.push(draft.ms);
  });
  assert.equal(drafts.size, size);
  const burstMs = elapsed(burstStart);
  // The audit hook runs after each HTTP response.
  let fresh = [];
  for (let i = 0; i < 50; i++) {
    fresh = (await http(auditUrl)).body.filter((row) => !seen.has(row.id));
    if (fresh.length >= size) break;
    await sleep(100);
  }
  assert.equal(fresh.length, size);
  assert.equal(new Set(fresh.map((row) => row.id)).size, size);
  assert(
    fresh.every(
      (row) =>
        row.username === "admin" &&
        row.method === "POST" &&
        row.target === bulk + "preview" &&
        row.status === 200,
    ),
  );
  assert.equal(await hub.fleetTask.count(), size * 2 * waves);
  log("auditBurst", { verified: fresh.length, ms: burstMs, preview: stats(previewTimes) });
  log("verified", {
    hotels: size,
    rooms: size * rooms,
    cycles: waves,
    completed: size * 2 * waves,
    publishMs: stats(totals.filter((t) => t.kind === "publish").map((t) => t.total)),
    rollbackMs: stats(totals.filter((t) => t.kind === "rollback").map((t) => t.total)),
  });
}
