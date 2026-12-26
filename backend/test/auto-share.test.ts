import Fastify from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import { judge, registerAutoShare, type LineDay } from "../src/auto-share.js";
import { limitsFor } from "../src/fair-use.js";
import type { WifiStore } from "../src/wifi-store.js";

const MIN = 60_000, STEP = 5 * MIN, T0 = Date.UTC(2036, 0, 7, 18), mb = (mbps: number) => (mbps * STEP) / 8000 * 1e6;
const day = (now: number, last: [delay: number | null, down: number][]) => [...Array.from({ length: 24 }, () => [20, 10] as [number, number]), ...last]
  .map(([delay, down], i, all) => [Math.floor(now / STEP) * STEP - (all.length - i) * STEP, delay, 0, mb(down), mb(1)] as LineDay["day"][number]);
const line = (now: number, last: [number | null, number][], tests: LineDay["tests"] = [{ at: T0 - 86_400_000, down: 100, up: 50 }]): LineDay => ({ id: "port1", day: day(now, last), tests });

describe("judging an internet line", () => {
  it("calls it full near its measured speed, slow when answers take far longer under load, and easy otherwise", () => {
    expect(judge(line(T0, [[25, 92]]), T0)).toMatchObject({ state: "full", use: 92, delay: 25, usual: 20 });
    expect(judge(line(T0, [[180, 60]]), T0)).toMatchObject({ state: "slow", delay: 180 });
    expect(judge(line(T0, [[22, 40]]), T0)).toMatchObject({ state: "easy" });
    expect(judge(line(T0, [[22, 75]]), T0)).toMatchObject({ state: "steady" });
  });
  it("does not blame guests for a slow line that carries little", () => expect(judge(line(T0, [[300, 5]]), T0).state).toBe("steady"));
  it("works from the delay when the line was never tested", () => {
    expect(judge(line(T0, [[180, 60]], []), T0)).toMatchObject({ state: "slow", use: null });
    expect(judge(line(T0, [[20, 60]], []), T0).state).toBe("easy");
  });
  it("knows nothing from a missing reading, or one with a speed test in it", () => {
    expect(judge(line(T0 - 20 * MIN, [[25, 92]]), T0).state).toBe("unknown");
    expect(judge(line(T0, [[25, 92]], [{ at: T0 - 86_400_000, down: 100, up: 50 }, { at: T0 - 3 * MIN, down: 98, up: 50 }]), T0).state).toBe("unknown");
    expect(judge(line(T0, [[null, 0]], []), T0).state).toBe("unknown");
  });
});

describe("speeds that tune themselves", () => {
  let now = T0, last: [number | null, number][] = [], kicks = 0, rows: Record<string, unknown> = {}, down = false;
  const db = { siteConfig: { findUnique: async ({ where }: { where: { id: string } }) => (rows[where.id] ? { payload: structuredClone(rows[where.id]) } : null),
    upsert: async ({ where, create }: { where: { id: string }; create: { payload: unknown } }) => { rows[where.id] = structuredClone(create.payload); } } };
  const make = () => registerAutoShare(Fastify(), db as never, { lines: async () => { if (down) throw new Error("no answer"); return [line(now, last)]; }, name: async () => "Fibre", changed: () => { kicks++; } }, () => now);
  let auto: ReturnType<typeof make>;
  /** Five more minutes like this. */
  const go = async (...next: [number | null, number][]) => { for (const n of next) { now += STEP; last = [...last, n].slice(-20); await auto.round(); } };
  const share = async () => (await auto.now())?.share ?? 100;
  beforeEach(async () => { now = T0; last = []; kicks = 0; rows = {}; down = false; auto = make(); await auto.set({ on: true, floorKbps: 4000, keep: ["gold"] }); });

  it("steps down while the line is full, and back up once it has been easy for ten minutes", async () => {
    await go([90, 95]); expect(await share()).toBe(75);
    await auto.round(); expect(await share()).toBe(75);
    await go([90, 95]); expect(await share()).toBe(56);
    await go([30, 80]); expect(await share()).toBe(56);
    await go([20, 40]); expect(await share()).toBe(56);
    await go([20, 40]); expect(await share()).toBe(70);
    await go([20, 40], [20, 40]); expect(await share()).toBe(100);
    expect(kicks).toBeGreaterThanOrEqual(5);
    expect((rows["auto-share"] as { lines: object[] }).lines).toMatchObject([{ name: "Fibre", state: "easy" }]);
    expect((await auto.review.list()).past).toEqual([expect.objectContaining({ by: "Aurora", product: "gateway", fixed: true, title: "Fibre was full", decision: "Guest speeds went down to 56%, then back to normal", note: "Answers took up to 90 ms, and 20 ms after." })]);
  });
  it("never goes below a quarter", async () => { await go(...Array(12).fill([200, 99])); expect(await share()).toBe(25); });
  it("gives everyone their speed back when it can't see the lines, is switched off, or has stopped", async () => {
    await go([90, 95]);
    down = true; await go([90, 95], [90, 95]); expect(await share()).toBe(75);
    await go([90, 95]); expect(await share()).toBe(100);
    down = false; await go([90, 95]); expect(await share()).toBe(75);
    expect((await auto.review.list()).past.map((p) => p.fixed)).toEqual([undefined]);
    now += 16 * MIN; expect(await share()).toBe(100);
    now -= 16 * MIN; await auto.set({ on: false, floorKbps: 4000, keep: [] }); expect(await share()).toBe(100);
  });
  it("can start once the server is listening, and stops with it", async () => {
    const app = Fastify(), own = registerAutoShare(app, db as never, { lines: async () => [], name: async () => "", changed: () => {} }, () => now);
    await app.ready(); own.start(); await app.close();
  });
  it("does nothing while it is off", async () => { await auto.set({ on: false, floorKbps: 4000, keep: [] }); await go([200, 99], [200, 99]); expect(await share()).toBe(100); });

  it("lowers each plan's speed but not below the floor, and spares chosen plans and devices without limits", async () => {
    await go([90, 95], [90, 95], [90, 95], [90, 95]);
    const s = (id: string, planId: string, downKbps: number) => ({ id, planId, mac: id, codeId: null, downKbps, upKbps: 2000 }) as never;
    const plan = (id: string) => ({ id, dataMb: null });
    const store = { listPlans: async () => ["free", "gold"].map(plan), codesById: async () => [], deviceRules: async () => [{ mac: "vip", unlimited: true }], fairUse: async () => ({ busy: [], standard: [] }), autoShare: () => auto.now() } as unknown as WifiStore;
    const got = await limitsFor(store, [s("a", "free", 40_000), s("b", "free", 6000), s("c", "gold", 40_000), s("vip", "free", 40_000)], new Date(now));
    expect([...got.values()].map((l) => [l.downKbps, l.upKbps, l.reason])).toEqual([[12_800, 2000, "line"], [4000, 2000, "line"], [40_000, 2000, null], [40_000, 2000, null]]);
  });
});
