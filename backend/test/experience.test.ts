import { expect, it, vi } from "vitest";
import { Experience } from "../src/alerts/experience.js";
import type { Snapshot } from "../src/alerts/checks.js";

function sample(): Snapshot {
  return {
    services: [{ id: "portal-service", name: "Wi-Fi", state: "up", detail: "ready" }],
    recovery: "active",
    events: [],
    conditions: [],
    skipped: [],
  };
}
it("counts only matching outcomes once and expires silence without inferring failure", () => {
  let at = 1;
  const x = new Experience(() => at);
  x.begin("wifi", "private-session");
  x.begin("cast", "private-session");
  at += 510;
  x.finish("wifi", "wrong");
  x.finish("wifi", "private-session");
  x.finish("wifi", "private-session", false);
  const report = x.report(sample());
  expect(JSON.stringify(report)).not.toContain("private-session");
  expect(report.paths.find((p) => p.id === "wifi")).toMatchObject({
    confirmed: 1,
    p95: 510,
    failed: 0,
    pending: 0,
  });
  expect(report.paths.find((p) => p.id === "cast")).toMatchObject({ confirmed: 0, pending: 1 });
  at += 301000;
  expect(x.report(sample()).paths.find((p) => p.id === "cast")).toMatchObject({
    unconfirmed: 1,
    failed: 0,
    pending: 0,
  });
  at += 901000;
  expect(x.report(sample()).paths.every((p) => !p.confirmed && !p.unconfirmed)).toBe(true);
});
it("keeps paths isolated under load, marks missing evidence and identifies upstream trouble", () => {
  const x = new Experience();
  x.begin("room", "lamp");
  for (let i = 0; i < 20000; i++) x.begin("iptv", String(i));
  x.finish("room", "lamp");
  const s = sample();
  s.services.push({ id: "network-config-service", name: "WAN", state: "down", detail: "No active route" });
  for (let i = 0; i < 4; i++) {
    x.begin("wifi", String(i));
    x.finish("wifi", String(i), false);
  }
  const paths = x.report(s).paths;
  expect(paths.find((p) => p.id === "room")?.confirmed).toBe(1);
  expect(paths.find((p) => p.id === "iptv")!.pending).toBeLessThanOrEqual(4096);
  expect(paths.find((p) => p.id === "wifi")?.advice).toContain("No active route");
  expect(s.conditions.map((c) => c.key)).toContain("experience:path:wifi");
  expect(s.services[0].state).toBe("warning");
});
it("limits automatic recovery across concurrent guests and respects maintenance", async () => {
  let now = 1000,
    allowed = true;
  const x = new Experience(
    () => now,
    () => allowed,
  );
  const run = vi.fn(async () => true);
  await Promise.all(Array.from({ length: 100 }, () => x.retry("room", run)));
  expect(run).toHaveBeenCalledTimes(1);
  now += 61000;
  allowed = false;
  expect(await x.retry("room", run)).toBe(false);
  expect(run).toHaveBeenCalledTimes(1);
  allowed = true;
  expect(
    await x.retry("room", async () => {
      throw Error("private");
    }),
  ).toBe(false);
  expect(x.report(sample()).paths.find((p) => p.id === "room")).toMatchObject({ retried: 2, restored: 1 });
});
it("never confirms a newer room action from an earlier read or a missing controller", () => {
  const x = new Experience();
  x.begin("room", "light.private", (s) => s === "on");
  const old = x.readback("light.private");
  x.begin("room", "light.private", (s) => s === "on");
  old?.("on", {});
  const room = x
    .report(sample(), { configured: true, recent: 10, unavailable: 2 })
    .paths.find((p) => p.id === "room");
  expect(room).toMatchObject({ confirmed: 0, pending: 1, unconfirmed: 1, status: "Check devices" });
  expect(
    x.report(sample(), { configured: false, recent: 0, unavailable: 0 }).paths.find((p) => p.id === "room")
      ?.status,
  ).toBe("Not configured");
});
it("ignores repeated polls as evidence and flags long gateway delays separately from guest choice", () => {
  let now = 0;
  const x = new Experience(() => now);
  for (let i = 0; i < 10; i++) {
    x.begin("wifi", "s");
    x.begin("cast", "c");
    now += 6000;
    x.finish("wifi", "s");
    x.finish("cast", "c");
  }
  const first = sample(),
    second = sample();
  x.report(first);
  x.report(second);
  expect(first.conditions.map((c) => c.title)).toEqual(["Wi-Fi · Slow confirmations"]);
  expect(first.conditions[0].reading).toBe(second.conditions[0].reading);
});
