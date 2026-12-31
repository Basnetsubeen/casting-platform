import { expect, it, vi } from "vitest";
import { setImmediate } from "node:timers/promises";
import { TimerPolicy, AdaptiveBfd, classify } from "../src/adaptive-bfd.js";
import type { Routing } from "../src/live-routing.js";

const p: Routing = {
  protocol: "bgp",
  local: 64512,
  remote: 64513,
  imports: ["172.20.0.0/24"],
  exports: [],
  link: "port4",
  peer: "10.20.0.2",
  peers: [{ endpoint: "10.20.0.2", publicKey: Buffer.alloc(32, 1).toString("base64") }],
  bfd: true,
  bfdIntervalMs: 100,
  bfdAdaptive: true,
};

it("separates unreachable, lossy, jittery and clean ping samples", () => {
  const output = (rx: number, stats: string) =>
    `5 packets transmitted, ${rx} received, 0% packet loss\nrtt min/avg/max/mdev = ${stats} ms`;
  expect(classify(output(0, "0/0/0/0"))).toBe("unknown");
  expect(classify(output(5, "1/3/7/2"))).toBe("clean");
  expect(classify(output(4, "1/3/7/2"))).toBe("poor");
  expect(classify(output(5, "1/30/85/18"))).toBe("poor");
  expect(classify(output(5, "61/64/66/2"))).toBe("mixed");
  expect(classify("ping: not permitted")).toBe("unknown");
});
it("requires consecutive evidence, expires stale windows and holds a wider timer", () => {
  const policy = new TimerPolicy();
  for (const at of [0, 9000]) expect(policy.observe(100, "poor", at)).toBeUndefined();
  policy.observe(100, "unknown", 12000);
  expect(policy.observe(100, "poor", 15000)).toBeUndefined();
  expect(policy.observe(100, "poor", 18000)).toBe(200);
  policy.changed(200, 18000);
  for (let i = 1; i <= 6; i++) expect(policy.observe(200, "clean", 18000 + 3000 * i)).toBeUndefined();
  expect(policy.observe(200, "clean", 39000)).toBe(100);
});

function fixture(status = "up", ignore = false) {
  let now = 0,
    ms = 100;
  const probe = vi.fn(async () => "poor" as const);
  const controller = new AdaptiveBfd(probe, () => now);
  const log = vi.fn(async () => {});
  const writes: number[] = [];
  const runner = {
    run: async (_: string, args: string[]) => {
      if (args.includes("configure terminal")) {
        const next = Number(args.find((a) => a.startsWith("receive-interval "))?.split(" ")[1]);
        writes.push(next);
        if (!ignore) ms = next;
      }
      return {
        stdout: JSON.stringify([
          {
            status,
            interface: "aur-r1",
            peer: "10.254.250.2",
            "detect-multiplier": ms === 200 ? 4 : 3,
            "receive-interval": ms,
            "transmit-interval": ms,
            "remote-receive-interval": 100,
            "remote-transmit-interval": 100,
            "remote-detect-multiplier": 3,
          },
        ]),
        stderr: "",
      };
    },
  };
  const tick = async (profile: Routing = p) => {
    await controller.tick(profile, runner, log);
    await setImmediate();
    now += 3000;
  };
  return { tick, probe, log, writes, controller };
}
it("does not write for fixed policy, stale results, or a failed session", async () => {
  const f = fixture();
  await f.tick({ ...p, bfdAdaptive: false });
  expect(f.probe).not.toHaveBeenCalled();
  await f.tick();
  await f.tick();
  f.controller.reset();
  await f.tick();
  expect(f.writes).toEqual([]);
  const d = fixture("down");
  for (let i = 0; i < 5; i++) await d.tick();
  expect(d.writes).toEqual([]);
});
it("checks the active timer, compensates ignored writes and backs off", async () => {
  for (const ignored of [true, false]) {
    const f = fixture("up", ignored);
    for (let i = 0; i < 6; i++) await f.tick();
    expect(f.writes).toEqual(ignored ? [200, 100] : [200]);
    expect(f.log).toHaveBeenCalledWith(ignored ? "BFD timer change failed" : "BFD timer adjusted", expect.any(Array));
    expect(f.log).toHaveBeenCalledTimes(1);
  }
});
