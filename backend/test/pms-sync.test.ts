import { beforeEach, describe, expect, it } from "vitest";
import { PmsApplier } from "../src/pms/apply.js";
import { MemoryPmsStore } from "../src/pms/store.js";
import { PmsSync } from "../src/pms/sync.js";
import { FakePmsClient } from "./helpers.js";

const guest = { title: "Mr", firstName: "Subin", lastName: "Basnet", language: null, vip: null };

const quiet = { info: () => {}, warn: () => {}, error: () => {} };

let client: FakePmsClient;
let store: MemoryPmsStore;
let applier: PmsApplier;
let clock: Date;
let sync: PmsSync;

beforeEach(() => {
  client = new FakePmsClient();
  store = new MemoryPmsStore(["101", "102"]);
  applier = new PmsApplier(store, { endStay: async () => {}, rotatePairing: async () => {} }, async () => ({
    nameFormat: "{TITLE} {First} {LAST}",
    ignoreZeros: true,
  }));
  clock = new Date("2026-12-04T10:00:00Z");
  sync = new PmsSync(client, applier, store, quiet, () => clock);
});

const at = "2026-12-04T09:00:00Z";

describe("PmsSync", () => {
  it("applies events in order, saves the sequence and acknowledges", async () => {
    client.outbox = [
      { seq: 1, at, type: "checkIn", room: "101", reservationId: "R1", guest, arrival: null, departure: null },
      { seq: 2, at, type: "roomMove", fromRoom: "101", toRoom: "102", reservationId: "R1" },
    ];
    await sync.runOnce();
    expect(store.byRoom.get("101")!.reservationId).toBeNull();
    expect(store.byRoom.get("102")).toMatchObject({ reservationId: "R1", guestDisplayName: "MR Subin BASNET" });
    expect(store.seq).toBe(2);
    expect(client.acked).toEqual([2]);
  });

  it("after a crash before ack, re-delivered events change nothing", async () => {
    client.outbox = [{ seq: 1, at, type: "checkIn", room: "101", reservationId: "R1", guest, arrival: null, departure: null }];
    await sync.runOnce();
    const before = { ...store.byRoom.get("101")! };
    // The backend saved seq 1 but crashed before the ack: pms-service sends it again, and the seq was lost too.
    store.seq = 0;
    await sync.runOnce();
    expect(store.byRoom.get("101")).toEqual(before);
    expect(store.events.at(-1)).toMatchObject({ result: "IGNORED", note: "no change" });
  });

  it("starts over from 0 when pms-service's outbox was reset", async () => {
    const warnings: string[] = [];
    sync = new PmsSync(client, applier, store, { ...quiet, warn: (m) => warnings.push(m) }, () => clock);
    store.seq = 50;
    client.outbox = [{ seq: 1, at, type: "checkIn", room: "101", reservationId: "R1", guest, arrival: null, departure: null }];
    await sync.runOnce();
    expect(store.byRoom.get("101")!.reservationId).toBe("R1");
    expect(store.seq).toBe(1);
    expect(client.acked).toEqual([1]);
    expect(warnings).toEqual([expect.stringContaining("reset")]);
  });

  it("keeps going when pms-service is down", async () => {
    client.outbox = [{ seq: 1, at, type: "checkIn", room: "101", reservationId: "R1", guest, arrival: null, departure: null }];
    await sync.runOnce();
    client.down = true;
    await expect(sync.runOnce()).resolves.toBeUndefined();
    expect(store.byRoom.get("101")!.reservationId).toBe("R1");
    expect(store.seq).toBe(1);
  });

  it("pushes the saved interface when pms-service runs a different one, at most once a minute", async () => {
    await store.saveSettings({ ...(await store.settings()), adapter: "fias", fias: { mode: "connect", host: "10.0.0.5", port: 5010, keepAliveSec: 60, charset: "utf-8" } });
    await sync.runOnce();
    expect(client.pushed.map((c) => c.adapter)).toEqual(["fias"]);
    client.running = "none"; // pms-service restarted without its config
    await sync.runOnce();
    expect(client.pushed).toHaveLength(1);
    clock = new Date(clock.getTime() + 61_000);
    await sync.runOnce();
    expect(client.pushed.map((c) => c.adapter)).toEqual(["fias", "fias"]);
  });

  it("sends the stored OHIP secret and nothing for manual or webhook", async () => {
    const ohip = { gatewayUrl: "https://ohip.example.com", clientId: "id", appKey: "k", hotelId: "H1", pollSec: 120 };
    await store.saveSettings({ ...(await store.settings()), adapter: "ohip", ohip, ohipSecret: "s3cret" });
    await sync.pushConfig();
    expect(client.pushed.at(-1)).toEqual({ adapter: "ohip", ohip: { ...ohip, clientSecret: "s3cret" } });
    await store.saveSettings({ ...(await store.settings()), adapter: "webhook" });
    await sync.pushConfig();
    expect(client.pushed.at(-1)).toEqual({ adapter: "none" });
  });

  it("deletes event log rows older than 30 days", async () => {
    await store.log({ type: "checkIn", room: "101", reservationId: "OLD", result: "APPLIED" });
    store.events[0].at = new Date("2026-11-01T00:00:00Z");
    await store.log({ type: "checkIn", room: "101", reservationId: "NEW", result: "APPLIED" });
    store.events[1].at = new Date("2026-11-20T00:00:00Z");
    await sync.runOnce();
    expect(store.events.map((e) => e.reservationId)).toEqual(["NEW"]);
    // Once a day only.
    store.events[0].at = new Date("2026-11-01T00:00:00Z");
    clock = new Date(clock.getTime() + 60 * 60_000);
    await sync.runOnce();
    expect(store.events).toHaveLength(1);
    clock = new Date(clock.getTime() + 24 * 60 * 60_000);
    await sync.runOnce();
    expect(store.events).toHaveLength(0);
  });
});
