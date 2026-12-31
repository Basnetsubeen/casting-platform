import { expect, it } from "vitest";
import { cableAlerts, gateway, gatewayStatus } from "../src/alerts/gateway.js";
import { AlertEngine } from "../src/alerts/engine.js";
import { Experience } from "../src/alerts/experience.js";

const now = 1800000000000;
const row = { port: "port2", peer: "port3", status: "isolated" };
const data = (sampledAt = now, rows: object[] = [row], phase = "live") =>
  gateway.parse({
    simulation: false,
    pending: null,
    loopGuard: { phase, sampledAt, checked: ["port2", "port3"], rows },
    ports: [{ portId: "port1", state: "up" }],
    config: {
      ports: [
        { portId: "port1", role: "WAN" },
        { portId: "port2", role: "HOTSPOT" },
        { portId: "port3", role: "IPTV" },
      ],
    },
  });
it("alerts on first confirmed loop regardless of WAN and requires two distinct fresh recovery readings", () => {
  const engine = new AlertEngine();
  const g = data();
  expect(gatewayStatus(g, now).state).toBe("warning");
  const event = cableAlerts(g, now);
  expect(engine.step(event, [], new Date(now))).toEqual([expect.objectContaining({ type: "open" })]);
  const open = [{ id: "1", key: "cable:pair:port2:port3", openedAt: new Date(now), clearedAt: null }];
  const step = (s: ReturnType<typeof data>) =>
    engine.step(cableAlerts(s, now), open, new Date(now)).filter((x) => x.type === "clear");
  for (const s of [
    data(now - 18000, []),
    data(now, [], "error"),
    { ...g, loopGuard: undefined },
    { ...g, pending: { deadline: now + 1 } },
    data(now + 1, []),
  ]) {
    expect(step(s)).toHaveLength(0);
  }
  expect(step(data(now - 1, []))).toHaveLength(0);
  expect(step(data(now - 1, []))).toHaveLength(0);
  expect(step(data(now, []))).toHaveLength(1);
});
it("maps the affected interfaces to guest journeys without exposing unrelated rooms", () => {
  const x = new Experience(() => now);
  const { impact, conditions } = cableAlerts(data(), now);
  const result = x.report({
    cableImpact: impact,
    conditions,
    skipped: [],
    events: [],
    services: [],
    recovery: "active",
  });
  for (const path of result.paths) expect(path.advice.includes("Cable loop")).toBe(path.id !== "room");
  expect(
    cableAlerts(data(now, [{ ...row, status: "failed" }], "error"), now).conditions.some(
      (c) => c.severity === "critical",
    ),
  ).toBe(true);
});
it.each(["cast", "iptv"] as const)(
  "backs off persistent %s retry failures independently and resets on success",
  async (id) => {
    let at = now;
    const x = new Experience(() => at);
    let attempts = 0;
    const fail = async () => {
      attempts++;
      return false;
    };
    await x.retry(id, fail);
    at += 30000;
    await x.retry(id, fail);
    expect(x.canRetry(id)).toBe(false);
    expect(x.canRetry(id === "cast" ? "iptv" : "cast")).toBe(true);
    at += 30000;
    await x.retry(id, fail);
    expect(attempts).toBe(2);
    at += 30000;
    expect(await x.retry(id, async () => true)).toBe(true);
    expect(x.canRetry(id)).toBe(true);
    at += 30000;
    await x.retry(id, fail);
    expect(x.canRetry(id)).toBe(true);
  },
);

it("shows short-lived automatic restorations without exposing operator history", () => {
  const g = data(now, []);
  const checked = gateway.parse({
    ...g,
    loopGuard: {
      ...g.loopGuard,
      restored: [{ port: "port2", peer: "port3", at: now - 4000, actor: "do not expose" }],
    },
  });
  const { events, conditions } = cableAlerts(checked, now);
  expect(conditions).toHaveLength(0);
  expect(events).toEqual([{ name: "Cable isolation · Port 2 (peer 3)", action: "restored", at: now / 1000 - 4 }]);
});
