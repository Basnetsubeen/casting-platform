import Fastify from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import { registerChangeWatch, type GuestReport } from "../src/change-watch.js";

const MIN = 60_000, T0 = Date.UTC(2036, 0, 7, 10);
type Version = { id: string; time: number; actor: string | null; changes: string[]; current: boolean };

describe("network changes that are watched", () => {
  let now = T0, rows: Record<string, unknown> = {}, versions: Version[], plans: Record<string, unknown>, pending: { id: string; plan: string } | null, report: GuestReport, failing: Set<string>, casts: number | null, line: boolean, tests: number, orders: string[], broken: (live: unknown) => void, down: boolean, outside: unknown;
  const db = { siteConfig: { findUnique: async ({ where }: { where: { id: string } }) => (rows[where.id] ? { payload: structuredClone(rows[where.id]) } : null),
    upsert: async ({ where, create }: { where: { id: string }; create: { payload: unknown } }) => { rows[where.id] = structuredClone(create.payload); } } };
  const live = () => plans[versions[0].id];
  /** Someone keeps a change. */
  const change = (id: string, plan: unknown, actor = "maria") => { versions = [{ id, time: now, actor, changes: ["Guest addresses changed"], current: true }, ...versions.map((v) => ({ ...v, current: false }))]; plans[id] = plan; outside = null; broken(plan); };
  const make = () => registerChangeWatch(Fastify(), db as never, {
    gateway: async () => { if (down) throw new Error("no answer"); return { config: outside ?? live(), base: "b" + versions[0].id + (pending?.id ?? ""), pending: pending && { id: pending.id }, uplinks: { error: null, links: [{ healthy: line }] } }; },
    versions: async () => versions, plan: async (id) => plans[id] ?? null,
    order: async (c) => {
      orders.push(c.action);
      if (c.action === "apply") { pending = { id: "p" + orders.length, plan: JSON.stringify(c.plan) }; broken(c.plan); return { status: 200, body: { base: "b" + versions[0].id + pending.id, pending: { id: pending.id } } }; }
      if (c.action === "revert") { pending = null; broken(live()); return { status: 200, body: {} }; }
      if (!line) return { status: 409, body: { message: "Wait for a healthy uplink or revert the trial." } };
      const plan = JSON.parse(pending!.plan); pending = null; change("back" + orders.length, plan, c.actor); return { status: 200, body: {} };
    },
    guests: async () => report, test: async () => { tests++; report = { at: now, networks: report!.networks.map((n) => ({ ...n, state: failing.has(n.id) ? "failed" : "ok", say: failing.has(n.id) ? "No address was handed out." : "Fine.", checks: [{ id: "address", ok: !failing.has(n.id), say: "" }] })) }; },
    casts: async () => casts, wait: async () => undefined,
  }, () => now);
  let watch: ReturnType<typeof make>;
  const minutes = async (n: number) => { for (let i = 0; i < n; i++) { now += MIN; await watch.round(); } };
  const items = async () => (await watch.review.list()).items, past = async () => (await watch.review.list()).past;
  const result = async (id: string) => (await watch.view()).results[id]?.state;
  beforeEach(async () => {
    now = T0; rows = {}; pending = null; failing = new Set(); casts = 40; line = true; tests = 0; orders = []; down = false; outside = null; broken = () => undefined;
    versions = [{ id: "v1", time: T0 - 86_400_000, actor: "maria", changes: [], current: true }]; plans = { v1: { n: 1 } };
    report = { at: T0, networks: [{ id: "port2", name: "Guest Wi-Fi", state: "ok", say: "", checks: [] }] };
    watch = make(); await watch.set(true); await minutes(2);
  });

  it("leaves versions alone that were there before it started", async () => { expect(await result("v1")).toBeUndefined(); expect(tests).toBe(0); });

  it("watches a change for half an hour, and says that nothing got worse", async () => {
    change("v2", { n: 2 }); await minutes(5);
    expect((await watch.view()).watch).toMatchObject({ id: "v2", until: T0 + 32 * MIN, state: "watching" });
    await minutes(28);
    expect((await watch.view()).watch).toBeNull(); expect((await watch.view()).results.v2).toMatchObject({ state: "fine", saw: { guests: 1, casts: 40, internet: true } });
    expect(tests).toBeGreaterThan(2); expect(orders).toEqual([]); expect(await items()).toEqual([]);
  });

  it("goes back by itself when guests can't get online any more, and checks that it helped", async () => {
    broken = (p) => { failing = new Set((p as { n: number }).n === 2 ? ["port2"] : []); };
    change("v2", { n: 2 }); await minutes(12);
    expect(orders).toEqual(["apply", "confirm"]); expect(versions[0]).toMatchObject({ actor: "Aurora", current: true }); expect(live()).toEqual({ n: 1 });
    expect(await result("v2")).toBe("undone"); expect(await items()).toEqual([]);
    expect(await past()).toEqual([expect.objectContaining({ by: "Aurora", product: "gateway", fixed: true, decision: "Went back to the settings before, and it works again" })]);
  });

  it("puts back exactly what was in force, also when a restored backup never became a saved version", async () => {
    outside = { n: 1, rules: ["from a backup"] }; await minutes(2); broken = (p) => { failing = new Set((p as { n: number }).n === 2 ? ["port2"] : []); };
    change("v2", { n: 2 }); await minutes(12); expect(live()).toEqual({ n: 1, rules: ["from a backup"] });
    broken = (p) => { failing = new Set((p as { n: number }).n === 5 ? ["port2"] : []); }; change("v3", { n: 3 }); await minutes(2); change("v4", { n: 4 }); change("v5", { n: 5 }); await minutes(12); expect(live()).toEqual({ n: 4 });
  });

  it("asks a person when it may not go back by itself, and goes back when they say so", async () => {
    await watch.set(false); broken = (p) => { failing = new Set((p as { n: number }).n === 2 ? ["port2"] : []); };
    change("v2", { n: 2 }); await minutes(12);
    expect(orders).toEqual([]);
    const [item] = await items(); expect(item).toMatchObject({ level: "critical", title: "A network change made something worse" }); expect(item.choices.map((c) => c.id)).toEqual(["undo", "keep"]);
    expect(item.facts.find((f) => f.label === "What got worse")!.value).toBe("Guest Wi-Fi: No address was handed out."); expect(item.alert).not.toMatch(/Wi-Fi|maria/);
    await watch.review.decide(item.id, "undo", { id: "1", name: "lena" }, ""); await minutes(6);
    expect(live()).toEqual({ n: 1 }); expect((await past())[0]).toMatchObject({ by: "lena" }); expect((await past())[0].fixed).toBeUndefined();
  });

  it("says so when going back didn't help, and offers the change again", async () => {
    broken = () => { failing = new Set(["port2"]); };
    change("v2", { n: 2 }); await minutes(25);
    const [item] = await items(); expect(item.title).toBe("Going back did not help, so the change was not the cause"); expect(item.choices.map((c) => c.id)).toEqual(["again", "leave"]);
    expect((await past()).some((p) => p.fixed)).toBe(false);
    await watch.review.decide(item.id, "again", { id: "1", name: "lena" }, ""); await minutes(3);
    expect(live()).toEqual({ n: 2 }); expect(await items()).toEqual([]);
    await minutes(12); expect(orders.filter((o) => o === "apply")).toHaveLength(2);
  });

  it("keeps the change when the internet stays away with the settings before too", async () => {
    change("v2", { n: 2 }); await minutes(2); line = false; await minutes(6);
    expect(orders[0]).toBe("apply"); expect(orders.at(-1)).toBe("revert"); expect(versions[0].id).toBe("v2");
    expect((await items())[0].detail).toContain("still away with the settings before"); await minutes(5); expect(orders.filter((o) => o === "apply")).toHaveLength(1);
  });

  it("notices Chromecasts that stopped answering, but not a few that are off", async () => {
    change("v2", { n: 2 }); casts = 33; await minutes(10); expect(orders).toEqual([]);
    casts = 12; await minutes(4); expect(orders).toEqual([]); await minutes(3); expect(orders[0]).toBe("apply");
    expect((await watch.view()).watch?.worse).toEqual(["28 of 40 Chromecasts stopped answering."]);
  });

  it("blames no change for what failed before it, for a full address list, or for one bad test", async () => {
    failing = new Set(["port2"]); report = { at: now, networks: [{ ...report!.networks[0], state: "failed", checks: [{ id: "address", ok: false, say: "" }] }] }; await minutes(1);
    change("v2", { n: 2 }); await minutes(32); expect(orders).toEqual([]); expect(await result("v2")).toBe("fine");
    failing = new Set(); report = { at: now, networks: [{ ...report!.networks[0], state: "ok" }] }; await minutes(1); change("v3", { n: 3 }); await minutes(1);
    failing = new Set(["port2"]); await minutes(3); failing = new Set(); await minutes(28); expect(orders).toEqual([]);
  });

  it("goes back no more than twice a day, and never again for settings staff insist on", async () => {
    broken = (p) => { failing = new Set((p as { n: number }).n > 1 ? ["port2"] : []); };
    change("v2", { n: 2 }); await minutes(12); expect(live()).toEqual({ n: 1 });
    change("v3", { n: 2 }); await minutes(12); expect(live()).toEqual({ n: 2 }); expect((await items())).toHaveLength(1);
    failing = new Set(); change("v4", { n: 1 }); await minutes(34); change("v5", { n: 5 }); await minutes(12); expect(live()).toEqual({ n: 1 });
    change("v6", { n: 6 }); await minutes(12); expect(live()).toEqual({ n: 6 }); expect((await items())).toHaveLength(1);
  });

  it("claims nothing it couldn't compare, and waits while the gateway doesn't answer", async () => {
    report = null; casts = null; watch = make(); change("v2", { n: 2 }); await minutes(32); expect(await result("v2")).toBe("unknown");
    change("v3", { n: 3 }); down = true; await minutes(3); down = false; await minutes(1); expect((await watch.view()).watch?.id).toBe("v3");
  });

  it("leaves a change that someone is still trying", async () => {
    pending = { id: "x", plan: "{}" }; broken = () => undefined; await minutes(3); expect((await watch.view()).watch).toBeNull(); expect(orders).toEqual([]);
  });
});
