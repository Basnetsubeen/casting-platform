import dgram from "node:dgram";
import os from "node:os";
import { describe, expect, it } from "vitest";
import { dgramJoin, Prober, parseSource, type JoinFn } from "../src/probe.js";

const ts = Buffer.alloc(188);
ts[0] = 0x47;
const iface = Object.keys(os.networkInterfaces()).find((k) => os.networkInterfaces()[k]?.some((a) => a.family === "IPv4"))!;

describe("parseSource", () => {
  it("accepts only multicast udp/rtp", () => {
    expect(parseSource("udp://239.1.1.5:1234")).toEqual({ group: "239.1.1.5", port: 1234, rtp: false });
    for (const s of ["udp://10.0.0.1:1234", "udp://240.0.0.1:1", "udp://239.1.1.5:0", "udp://239.1.1.5:70000", "http://239.1.1.5:1", "udp://239.1.1.5:1/x", "udp://@239.1.1.5:1", "udp://239.1.1.256:1"])
      expect(parseSource(s), s).toBeNull();
  });
});

describe("Prober", () => {
  it("probes up to 8 sources at once and marks healthy/unhealthy", async () => {
    let active = 0;
    let peak = 0;
    const join: JoinFn = async (group, _p, _a, _ms, onPacket) => {
      peak = Math.max(peak, ++active);
      await new Promise((r) => setTimeout(r, 5));
      if (group === "239.1.1.1") onPacket(ts);
      active--;
    };
    const p = new Prober({ join, windowMs: 1 });
    const many = Array.from({ length: 20 }, (_, i) => `udp://239.1.1.${i + 1}:1234`);
    p.setTargets({ interfaceName: iface, sources: many });
    p.setTargets({ interfaceName: iface, sources: many }); // mid-run retarget
    await p.idle();
    expect(peak).toBe(8);
    const r = p.results();
    expect(Object.keys(r)).toHaveLength(20);
    expect(r["udp://239.1.1.1:1234"].status).toBe("healthy");
    expect(r["udp://239.1.1.2:1234"].status).toBe("unhealthy");
    expect(p.info().interfaceFound).toBe(true);
    p.setTargets({ interfaceName: iface, sources: ["udp://239.1.1.2:1234"] });
    expect(Object.keys(p.results())).toEqual(["udp://239.1.1.2:1234"]);
    await p.idle();
  });

  it("does not join without a usable interface", async () => {
    let joins = 0;
    const p = new Prober({ join: async () => void joins++ });
    for (const interfaceName of [null, "nope0"]) {
      p.setTargets({ interfaceName, sources: ["udp://239.1.1.1:1"] });
      await p.idle();
      expect(p.info().interfaceFound).toBe(false);
    }
    expect(joins).toBe(0);
  });

  it("a throwing join is unhealthy and the run continues", async () => {
    const join: JoinFn = async (group, _p, _a, _ms, onPacket) => {
      if (group === "239.1.1.1") throw new Error("boom");
      onPacket(ts);
    };
    const p = new Prober({ join });
    p.setTargets({ interfaceName: iface, sources: ["udp://239.1.1.1:1", "udp://239.1.1.2:1"] });
    await p.idle();
    expect(p.results()["udp://239.1.1.1:1"].status).toBe("unhealthy");
    expect(p.results()["udp://239.1.1.2:1"].status).toBe("healthy");
  });
});

describe("dgramJoin", () => {
  // Parallel probes often share a port; a probe must count only packets sent to its own group.
  it("ignores packets on its port that aren't addressed to its group", async () => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const sender = dgram.createSocket("udp4");
    let seen = 0;
    const done = dgramJoin("239.255.77.1", port, "127.0.0.1", 300, () => void seen++).catch(() => undefined);
    const tick = setInterval(() => sender.send(ts, port, "127.0.0.1"), 20);
    await done;
    clearInterval(tick);
    sender.close();
    expect(seen).toBe(0);
  });

  it("still receives multicast sent to its group", async () => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const sender = dgram.createSocket("udp4");
    await new Promise<void>((r) => sender.bind(0, "127.0.0.1", r));
    sender.setMulticastInterface("127.0.0.1");
    sender.setMulticastLoopback(true);
    let seen = 0;
    const done = dgramJoin("239.255.77.2", port, "127.0.0.1", 300, () => void seen++);
    const tick = setInterval(() => sender.send(ts, port, "239.255.77.2"), 20);
    await done;
    clearInterval(tick);
    sender.close();
    expect(seen).toBeGreaterThan(0);
  });
});
