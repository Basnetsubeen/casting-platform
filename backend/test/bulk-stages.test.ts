import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import { mark } from "../src/fleet/editions.js";
import { registerFleet } from "../src/fleet/routes.js";
import { bearer, buildTestApp } from "./helpers.js";

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL;
const bulk = "/api/fleet/hotels/bulk";
const minutes = (n: number) => new Date(Date.now() - n * 60_000);

async function setup(run: (t: {
  db: PrismaClient;
  ids: string[];
  post: (path: string, payload: object) => Promise<{ statusCode: number; json: () => any }>;
  get: (path: string) => Promise<any>;
  preview: () => Promise<string>;
  settle: (batchId: string, state?: string) => Promise<unknown>;
  sent: (batchId: string) => Promise<string[]>;
}) => Promise<void>) {
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/fleet_scope_test");
  const db = new PrismaClient({ datasourceUrl: url });
  const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db));
  const prefix = "stage-" + randomUUID().slice(0, 8) + "-";
  const ids = ["a", "b", "c"].map((n) => prefix + n);
  try {
    const headers = bearer((await tokenFor("ADMINISTRATOR")).token);
    for (const id of ids)
      await db.fleetHotel.create({
        data: {
          id, name: id, region: "Test", keyHash: "test", received: new Date(), healthScore: 95,
          inventory: { configuration: {
            publishing: [mark({ id: randomUUID(), roomNumber: "101", publication: null })], channels: [],
          } },
        },
      });
    const post = (path: string, payload: object) => app.inject({ method: "POST", url: bulk + path, headers, payload });
    await run({
      db, ids, post,
      get: async (path) => (await app.inject({ url: bulk + path, headers })).json(),
      preview: async () => {
        const r = await post("/preview", {
          title: "Welcome", changes: { tablet: { tv: true, radio: false, cast: true } },
          targets: ids.map((id) => ({ id, rooms: null })),
        });
        expect(r.statusCode).toBe(200);
        return r.json().id;
      },
      // What the hotels report back, long enough ago to have been watched.
      settle: (batchId, state = "completed") =>
        db.fleetTask.updateMany({ where: { batchId, finished: null }, data: { state, slot: null, finished: minutes(11) } }),
      sent: async (batchId) =>
        (await db.fleetTask.findMany({ where: { batchId }, orderBy: { hotelId: "asc" } })).map((t) => t.hotelId),
    });
  } finally {
    await app.close();
    await db.fleetIncident.deleteMany({ where: { hotelId: { in: ids } } });
    const batches = await db.fleetTask.findMany({ where: { hotelId: { in: ids } }, select: { batchId: true } });
    await db.fleetTask.deleteMany({ where: { hotelId: { in: ids } } });
    await db.fleetBatch.deleteMany({ where: { id: { in: batches.map((b) => b.batchId!) } } });
    await db.fleetHotel.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  }
}

it.skipIf(!url)("sends to the first hotels only, then to the rest once they are confirmed and healthy", () =>
  setup(async ({ ids, post, get, preview, settle, sent }) => {
    const id = await preview();
    expect((await post("/submit/" + id, { confirmed: true, first: [ids[0]] })).statusCode).toBe(202);
    expect(await sent(id)).toEqual([ids[0]]);

    // Not confirmed yet.
    expect((await get("/history/" + id + "/results")).hold).toMatch(/has not confirmed/);
    expect((await post("/continue/" + id, { confirmed: true })).statusCode).toBe(409);
    expect(await sent(id)).toEqual([ids[0]]);

    await settle(id);
    expect((await get("/history/" + id)).hold).toBeNull();
    expect((await post("/continue/" + id, {})).statusCode).toBe(400);
    expect((await post("/continue/" + id, { confirmed: true })).statusCode).toBe(202);
    expect(await sent(id)).toEqual(ids);

    // Nothing is left to send, so a second click changes nothing.
    await settle(id);
    expect((await get("/history/" + id)).hold).toBeUndefined();
    expect((await post("/continue/" + id, { confirmed: true })).statusCode).toBe(409);
    expect(await sent(id)).toEqual(ids);
  }));

it.skipIf(!url)("sends to every hotel at once when no first group is chosen", () =>
  setup(async ({ ids, post, preview, sent }) => {
    const id = await preview();
    expect((await post("/submit/" + id, { confirmed: true })).statusCode).toBe(202);
    expect(await sent(id)).toEqual(ids);
  }));

it.skipIf(!url)("refuses a first group that is unknown, is everyone, or has no health reading", () =>
  setup(async ({ db, ids, post, preview, sent }) => {
    const id = await preview();
    for (const first of [[], ["elsewhere"], [ids[0], ids[0]]])
      expect((await post("/submit/" + id, { confirmed: true, first })).statusCode).toBeGreaterThanOrEqual(400);
    expect((await post("/submit/" + id, { confirmed: true, first: ids })).statusCode).toBe(409);
    await db.fleetHotel.update({ where: { id: ids[0] }, data: { healthScore: null } });
    const blind = await post("/submit/" + id, { confirmed: true, first: [ids[0]] });
    expect(blind.statusCode).toBe(409);
    expect(blind.json().message).toMatch(/health/);
    expect(await sent(id)).toEqual([]);
    // A refused attempt leaves the preview usable.
    expect((await post("/submit/" + id, { confirmed: true, first: [ids[1]] })).statusCode).toBe(202);
  }));

it.skipIf(!url)("holds the rest while a first hotel looks worse, goes quiet or was only just changed", () =>
  setup(async ({ db, ids, post, get, preview, settle, sent }) => {
    const id = await preview();
    await post("/submit/" + id, { confirmed: true, first: [ids[0]] });
    await settle(id);
    const hotel = (data: object) => db.fleetHotel.update({ where: { id: ids[0] }, data });
    const blocked = async (reason: RegExp) => {
      expect((await get("/history/" + id + "/results")).hold).toMatch(reason);
      const r = await post("/continue/" + id, { confirmed: true });
      expect(r.statusCode).toBe(409);
      expect(r.json().message).toMatch(reason);
      expect(await sent(id)).toEqual([ids[0]]);
    };
    await hotel({ healthScore: 87 });
    await blocked(/health fell from 95 to 87/);
    await hotel({ healthScore: null });
    await blocked(/no health reading/);
    await hotel({ healthScore: 95, received: minutes(4) });
    await blocked(/stopped reporting/);
    await hotel({ received: new Date() });

    const open = await db.fleetIncident.create({
      data: { hotelId: ids[0], service: "iptv", reason: "Test", score: 95, simulated: true, status: "Open" },
    });
    await blocked(/open incident/);
    await db.fleetIncident.update({ where: { id: open.id }, data: { closed: new Date() } });

    await db.fleetTask.updateMany({ where: { batchId: id }, data: { finished: minutes(2) } });
    await blocked(/Watching/);
    await db.fleetTask.updateMany({ where: { batchId: id }, data: { finished: minutes(11), state: "failed" } });
    await blocked(/did not apply/);
  }));

it.skipIf(!url)("does not continue a publication that was rolled back", () =>
  setup(async ({ db, ids, post, get, preview, settle, sent }) => {
    const id = await preview();
    await post("/submit/" + id, { confirmed: true, first: [ids[0]] });
    await settle(id);
    const undo = randomUUID();
    await db.fleetBatch.create({
      data: { id: undo, title: "Restore", actor: "a", actorId: "a", rollbackOf: id, submitted: new Date(), plan: {} },
    });
    try {
      expect((await get("/history/" + id)).hold).toMatch(/rolled back/);
      expect((await post("/continue/" + id, { confirmed: true })).statusCode).toBe(409);
      expect(await sent(id)).toEqual([ids[0]]);
    } finally {
      await db.fleetBatch.delete({ where: { id: undo } });
    }
  }));

it.skipIf(!url)("sends the rest once when two administrators continue together", () =>
  setup(async ({ ids, post, preview, settle, sent }) => {
    const id = await preview();
    await post("/submit/" + id, { confirmed: true, first: [ids[0]] });
    await settle(id);
    const both = await Promise.all([1, 2].map(() => post("/continue/" + id, { confirmed: true })));
    expect(both.map((r) => r.statusCode).sort()).toEqual([202, 409]);
    expect(await sent(id)).toEqual(ids);
  }));

it.skipIf(!url)("holds a healthy pilot until every enrolled screen has the exact landing revision", () =>
  setup(async ({ db, ids, post, get, settle, sent }) => {
    const landing = { title: "Welcome", subtitle: "", color: "#123456", font: "modern", shape: "pill",
      clock: true, weather: true, art: "skyline" };
    const result = await post("/preview", { title: "Screen pilot", changes: { landing },
      targets: ids.map(id => ({ id, rooms: null })) });
    expect(result.statusCode).toBe(200);
    const { id, plan } = result.json();
    const hotelId = ids[0], before = plan.hotels.find((h: {id:string}) => h.id === hotelId).rooms[0];
    expect((await post("/submit/" + id, { confirmed: true, first: [hotelId] })).statusCode).toBe(202);
    await settle(id);
    const task = await db.fleetTask.findFirstOrThrow({where:{batchId:id}});
    const current = { ...before, landingId: task.id, revision: 1 };
    const counts = { ref: before.ref, total: 2, confirmed: 2, offline: 0, resetting: 0, revision: 1 };
    const update = async (changes = {}, captured = new Date()) => db.fleetHotel.update({
      where: {id:hotelId}, data:{ received:new Date(), captured, inventory:{configuration:{
        publishing:[current], channels:[], displays:[{...counts,...changes}],
      }}},
    });
    const details = "/history/" + id + "/displays/" + hotelId;
    const release = () => post("/continue/" + id, {confirmed:true});
    expect((await release()).statusCode).toBe(409);
    for (const [changes, reason] of [
      [{ total:0, confirmed:0 }, "No enrolled TV"], [{ revision:2 }, "Waiting for screen report"],
      [{ confirmed:1, offline:1 }, "TV offline"], [{confirmed:1, resetting:1}, "Checkout reset pending"],
      [{ confirmed:1 }, "Waiting for TV home"],
    ] as const) {
      await update(changes);
      expect((await get(details)).blocked[0]).toMatchObject({room:"101",reason});
      expect((await release()).statusCode).toBe(409);
    }
    await update({}, minutes(10));
    expect((await release()).statusCode).toBe(409);
    await update();
    expect((await get(details))).toMatchObject({ready:1, confirmed:2, blocked:[]});
    expect((await get("/history/" + id + "/results")).hold).toBeNull();
    // A healthy result already loaded in a browser cannot release a now-failing site.
    await update({ confirmed:1, offline:1 });
    expect((await release()).statusCode).toBe(409);
    expect(await sent(id)).toEqual([hotelId]);
    await update();
    expect((await release()).statusCode).toBe(202);
    expect(await sent(id)).toEqual(ids);

    const undo = await post("/rollback/" + id, {hotels:[hotelId]});
    expect(undo.statusCode).toBe(200);
    const restore = undo.json().id;
    expect((await post("/submit/" + restore, {confirmed:true})).statusCode).toBe(202);
    await settle(restore);
    const restored = "/history/" + restore + "/displays/" + hotelId;
    expect((await get(restored)).ready).toBe(0);
    current.landingId = null;
    current.revision = 2;
    await update();
    expect((await get(restored)).ready).toBe(0);
    await update({revision:2});
    expect((await get(restored)).ready).toBe(1);
  }));
