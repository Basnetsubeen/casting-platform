import { afterEach, describe, expect, it } from "vitest";
import { FiasAdapter, testFias, type FiasConfig } from "../src/fias/adapter.js";
import type { PmsEventBody } from "../src/types.js";
import { FakeIfc, until } from "./fake-ifc.js";

const cfg = (over: Partial<FiasConfig> = {}): FiasConfig => ({
  mode: "connect", host: "127.0.0.1", port: 0, keepAliveSec: 0.05, charset: "utf-8", ...over,
});
const gi = (rn: string, extra: Record<string, string> = {}) => ({
  type: "GI", fields: { RN: rn, "G#": "R1", GN: "Basnet", GF: "Sub", GT: "MR", GL: "EN", GV: "0", GA: "261204", GD: "261206", ...extra },
});

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });

async function setup(over: Partial<FiasConfig> = {}, answerLA = true) {
  const fake = await FakeIfc.listen(answerLA);
  const events: PmsEventBody[] = [];
  const a = new FiasAdapter(cfg({ port: fake.port, ...over }), (e) => events.push(e), { backoffMs: [30, 60] });
  cleanup.push(() => a.stop(), () => fake.close());
  a.start();
  return { fake, events, a };
}

describe("FiasAdapter", () => {
  it("sends the link description, record list and alive, then asks for a resync", async () => {
    const { fake } = await setup();
    await until(() => fake.records.length >= 6);
    expect(fake.types().slice(0, 8)).toEqual(["LD", "LR", "LR", "LR", "LR", "LR", "LA", "DR"]);
    const gc = fake.records.filter((r) => r.type === "LR").find((r) => r.fields.RI === "GC")!;
    expect(gc.fields.FL).toContain("RO");
  });

  it("tells the PMS a room was cleaned, only when the hotel turned that on", async () => {
    const off = await setup();
    await until(() => off.fake.records.length >= 6);
    expect(off.a.roomStatus({ room: "2781", code: 3, by: "Mia" })).toBe(false);
    const { fake, a } = await setup({ roomStatus: true });
    await until(() => fake.types().includes("DR"));
    expect(fake.records.find((r) => r.type === "LR" && r.fields.RI === "RE")!.fields.FL).toBe("RNRSID");
    expect(a.roomStatus({ room: "2781", code: 3, by: "Mia" })).toBe(true);
    await until(() => fake.types().includes("RE"));
    expect(fake.records.find((r) => r.type === "RE")!.fields).toMatchObject({ RN: "2781", RS: "3", ID: "Mia" });
  });

  it("turns a resync into a snapshot", async () => {
    const { fake, events } = await setup();
    await until(() => fake.types().includes("DR"));
    fake.send({ type: "DS", fields: {} });
    fake.send(gi("101"));
    fake.send(gi("102", { "G#": "R2" }));
    fake.send({ type: "DE", fields: {} });
    await until(() => events.length >= 4);
    expect(events.map((e) => (e.type === "resyncEnd" ? e : e.type))).toEqual([
      "resyncStart", "checkIn", "checkIn", { type: "resyncEnd", complete: true },
    ]);
    const ci = events[1] as Extract<PmsEventBody, { type: "checkIn" }>;
    expect(ci.room).toBe("101");
    expect(ci.guest.lastName).toBe("Basnet");
    expect(ci.guest.title).toBe("MR");
    expect(ci.arrival).toBe("2026-12-04");
  });

  it("marks a resync incomplete when the link drops before DE", async () => {
    const { fake, events } = await setup();
    await until(() => fake.types().includes("DR"));
    fake.send({ type: "DS", fields: {} });
    fake.send(gi("101"));
    await until(() => events.length >= 2);
    fake.drop();
    await until(() => events.at(-1)?.type === "resyncEnd");
    expect(events.at(-1)).toEqual({ type: "resyncEnd", complete: false });
    await until(() => fake.types().filter((t) => t === "DR").length >= 2);
  });

  it("maps GO, GC and room moves", async () => {
    const { fake, events } = await setup();
    await until(() => fake.types().includes("DR"));
    fake.send({ type: "GO", fields: { RN: "101", "G#": "R1" } });
    fake.send({ type: "GC", fields: { RN: "101", RO: "101", "G#": "R1", GN: "Lee" } });
    fake.send({ type: "GC", fields: { RN: "205", RO: "101", "G#": "R1", GN: "Lee" } });
    await until(() => events.length >= 3);
    expect(events[0]).toEqual({ type: "checkOut", room: "101", reservationId: "R1" });
    expect(events[1]).toMatchObject({ type: "guestChange", room: "101", guest: { lastName: "Lee", firstName: null } });
    expect(events[2]).toEqual({ type: "roomMove", fromRoom: "101", toRoom: "205", reservationId: "R1" });
  });

  it("reconnects when IFC stops answering", async () => {
    const { fake, a } = await setup({}, false);
    await until(() => a.status().state === "connected");
    await until(() => a.status().state === "connecting"); // 3 silent intervals -> socket destroyed
    await until(() => a.status().state === "connected" && fake.connections >= 2);
  });

  it("does not reconnect while IFC keeps answering", async () => {
    const { fake } = await setup();
    await until(() => fake.types().filter((t) => t === "LA").length >= 6);
    expect(fake.connections).toBe(1);
  });

  it("works in listen mode", async () => {
    const events: PmsEventBody[] = [];
    const a = new FiasAdapter(cfg({ mode: "listen" }), (e) => events.push(e), { backoffMs: [30, 60] });
    cleanup.push(() => a.stop());
    a.start();
    await until(() => a.listenPort !== null);
    const fake = await FakeIfc.dial(a.listenPort!);
    cleanup.push(() => fake.close());
    await until(() => fake.records.length >= 6);
    expect(fake.types().slice(0, 8)).toEqual(["LD", "LR", "LR", "LR", "LR", "LR", "LA", "DR"]);
    fake.send(gi("101"));
    await until(() => events.length === 1);
    expect(a.status().lastEventAt).not.toBeNull();
  });

  it("reports error when the port is closed and off after stop", async () => {
    const fake = await FakeIfc.listen();
    const port = fake.port;
    await fake.close();
    const a = new FiasAdapter(cfg({ port }), () => {}, { backoffMs: [30, 60] });
    a.start();
    await until(() => a.status().state === "error");
    expect(a.status().message).toContain(`127.0.0.1:${port}`);
    await a.stop();
    expect(a.status().state).toBe("off");
  });

  it("resync() sends DR only when connected", async () => {
    const idle = new FiasAdapter(cfg(), () => {});
    idle.resync(); // not started: no-op, must not throw
    const { fake, a } = await setup();
    await until(() => fake.types().includes("DR"));
    a.resync();
    await until(() => fake.types().filter((t) => t === "DR").length === 2);
  });
});

describe("resync boundaries and teardown", () => {
  const ends = (ev: PmsEventBody[]) => ev.filter((e) => e.type === "resyncEnd");
  const ds = { type: "DS", fields: {} };

  async function inResync(over: Partial<FiasConfig> = {}, answerLA = true) {
    const s = await setup(over, answerLA);
    await until(() => s.fake.types().includes("DR"));
    s.fake.send(ds);
    await until(() => s.events.length === 1);
    return s;
  }

  it("ignores a DE with no open DS", async () => {
    const { fake, events } = await setup();
    await until(() => fake.types().includes("DR"));
    fake.send({ type: "DE", fields: {} });
    fake.send(gi("101"));
    await until(() => events.length >= 1);
    expect(events.map((e) => e.type)).toEqual(["checkIn"]);
  });

  it("closes an open resync as incomplete on a second DS", async () => {
    const { fake, events } = await inResync();
    fake.send(ds);
    await until(() => events.length === 3);
    expect(events).toEqual([{ type: "resyncStart" }, { type: "resyncEnd", complete: false }, { type: "resyncStart" }]);
  });

  it("closes an open resync as incomplete on LS and re-handshakes", async () => {
    const { fake, events } = await inResync();
    fake.send({ type: "LS", fields: {} });
    await until(() => fake.types().filter((t) => t === "LD").length === 2);
    expect(events.at(-1)).toEqual({ type: "resyncEnd", complete: false });
    expect(fake.types().filter((t) => t === "DR").length).toBe(2);
  });

  it("stop() mid-resync emits one incomplete end", async () => {
    const { events, a } = await inResync();
    await a.stop();
    expect(ends(events)).toEqual([{ type: "resyncEnd", complete: false }]);
  });

  it("keep-alive timeout mid-resync emits one incomplete end", async () => {
    const { fake, events } = await inResync({}, false);
    await until(() => fake.connections >= 2);
    expect(ends(events)).toEqual([{ type: "resyncEnd", complete: false }]);
  });

  it("a replaced listen connection mid-resync emits one incomplete end", async () => {
    const events: PmsEventBody[] = [];
    const a = new FiasAdapter(cfg({ mode: "listen" }), (e) => events.push(e));
    cleanup.push(() => a.stop());
    a.start();
    await until(() => a.listenPort !== null);
    const f1 = await FakeIfc.dial(a.listenPort!);
    cleanup.push(() => f1.close());
    await until(() => f1.types().includes("DR"));
    f1.send(ds);
    await until(() => events.length === 1);
    const f2 = await FakeIfc.dial(a.listenPort!);
    cleanup.push(() => f2.close());
    await until(() => f2.types().includes("DR"));
    expect(ends(events)).toEqual([{ type: "resyncEnd", complete: false }]);
  });
});

describe("charset", () => {
  it("decodes windows-1252 names", async () => {
    const fake = await FakeIfc.listen(true, "windows-1252");
    const events: PmsEventBody[] = [];
    const a = new FiasAdapter(cfg({ port: fake.port, charset: "windows-1252" }), (e) => events.push(e), { backoffMs: [30, 60] });
    cleanup.push(() => a.stop(), () => fake.close());
    a.start();
    await until(() => fake.types().includes("DR"));
    fake.send(gi("101", { GN: "Müller" }));
    await until(() => events.length === 1);
    expect(events[0]).toMatchObject({ type: "checkIn", guest: { lastName: "Müller" } });
  });
});

describe("testFias", () => {
  it("reports success and failure", async () => {
    const fake = await FakeIfc.listen(true);
    cleanup.push(() => fake.close());
    expect((await testFias(cfg({ port: fake.port }), 1000)).ok).toBe(true);
    const port = fake.port;
    await fake.close();
    const bad = await testFias(cfg({ port }), 1000);
    expect(bad.ok).toBe(false);
    expect(bad.message).not.toBe("");
  });
});
