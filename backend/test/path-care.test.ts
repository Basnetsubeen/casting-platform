import sensible from "@fastify/sensible";
import Fastify, { type FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { gatewayVlans, registerPathCare, type Paths, type PathMissing } from "../src/path-care.js";
vi.mock("../src/auth.js", () => ({ requirePermission: () => async () => undefined }));

const gap = (o: Partial<PathMissing> = {}): PathMissing => ({ id: "s1/102/20", kind: "point", equipment: "s1", name: "Floor 1", port: "gi2", label: "", vlan: 20, network: "Guest Wi-Fi", guest: true, others: 5, point: "AP c", able: true, allowed: true, ...o });
const paths = (found: PathMissing[]): Paths => ({ found, networks: [{ vlan: 20, name: "Guest Wi-Fi", guest: true, switches: 2, points: 5 }], read: 2, unread: [], points: 6 });

describe("networks that stop at a switch", () => {
  let app: FastifyInstance, now: number, kept: unknown, care: ReturnType<typeof registerPathCare>, asked: string[], seen: Paths | null, refuse: string | null;
  const db = { siteConfig: { findUnique: async () => (kept ? { payload: kept } : null), upsert: async ({ update }: { update: { payload: unknown } }) => { kept = update.payload; } } };
  const step = async (n = 1) => { for (let i = 0; i < n; i++) { now += 5 * 60_000; await care.round(); } }, items = async () => (await care.review.list()).items, past = async () => (await care.review.list()).past;
  const say = (choice: string, id = "s1/102/20") => care.review.decide(id, choice, { id: "1", name: "sam" }, "");
  beforeEach(() => { now = 1_800_000_000_000; kept = null; asked = []; seen = paths([gap()]); refuse = null; app = Fastify(); app.register(sensible);
    care = registerPathCare(app, db as never, { read: async () => seen, add: async (id, careful) => { asked.push(`add ${id} ${careful}`); if (refuse) throw new Error(refuse); seen = paths([]); }, drop: async (id) => { asked.push("drop " + id); seen = paths([gap()]); } }, () => now); });

  it("takes the networks on VLANs from the gateway's own plan", () => {
    expect(gatewayVlans([{ role: "HOTSPOT", interfaceName: "port2", subnet: "10.1.0.0/24" }, { role: "VLAN_TRUNK", interfaceName: "port3", tags: [{ id: 30, subnet: "10.3.0.0/24" }, { id: 20, service: "GUEST", name: "Guest Wi-Fi", subnet: "10.2.0.0/24" }, { id: 40, service: "LAN", subnet: "10.4.0.0/24", off: true }] }]))
      .toEqual([{ vlan: 30, name: "VLAN 30", guest: false }, { vlan: 20, name: "Guest Wi-Fi", guest: true }]);
  });

  it("reports a gap only when it is still there at the next reading, and changes nothing while off", async () => {
    await step(); expect(await items()).toEqual([]);
    await step(); expect(await items()).toMatchObject([{ title: "Guest Wi-Fi is missing at AP c", choices: [{ id: "add" }, { id: "leave" }], alert: "A network is missing on a switch socket" }]);
    expect(asked).toEqual([]);
    seen = null; await step(3); expect(await items()).toHaveLength(1);
    seen = paths([]); await step(); expect(await items()).toEqual([]); expect(await past()).toMatchObject([{ decision: "Gone by itself" }]);
  });

  it("adds a guest network by itself when it is on, and waits for a person to confirm", async () => {
    await care.set(true); await step(2);
    expect(asked).toEqual(["add s1/102/20 true"]);
    // The table shows it at once, not five minutes later.
    const missing = async () => (await app.inject("/api/ops/path-care")).json().networks[0].missing.length;
    expect(await missing()).toBe(0);
    expect(await items()).toMatchObject([{ title: "Guest Wi-Fi was added at AP c", choices: [{ id: "keep" }, { id: "undo" }] }]);
    expect(await past()).toMatchObject([{ by: "Aurora", decision: "Network added", fixed: true }]);
    await step(3); expect(asked).toHaveLength(1);
    await say("undo"); expect(asked[1]).toBe("drop s1/102/20"); expect(await missing()).toBe(1);
    // It is missing again, on purpose now, so it is not added a second time.
    await step(3); expect(asked).toHaveLength(2); expect(await items()).toMatchObject([{ settled: { by: "sam" } }]);
  });

  it("lets a person keep it, and says so when the switch forgets it", async () => {
    await care.set(true); await step(2); await say("keep"); expect(await items()).toEqual([]);
    seen = paths([gap()]); await step(2);
    expect(asked).toEqual(["add s1/102/20 true", "add s1/102/20 true"]);
    expect((await items())[0].detail).toMatch(/again.*Save the settings on the switch/);
  });

  it("leaves a hotel network, one the switch doesn't know and a switch that may not to a person", async () => {
    await care.set(true); seen = paths([gap({ guest: false, network: "TV network" }), gap({ id: "a", able: false }), gap({ id: "b", allowed: false }), gap({ id: "c", kind: "nowhere", able: false, point: undefined })]); await step(4);
    expect(asked).toEqual([]);
    const all = await items(); expect(all.map((i) => i.choices.map((c) => c.id))).toEqual([["add", "leave"], ["leave"], ["leave"], ["leave"]]);
    expect(all[1].detail).toMatch(/Create VLAN 20 on Floor 1/); expect(all[2].detail).toMatch(/Allow/); expect(all[3].title).toBe("No switch carries Guest Wi-Fi");
    await say("add"); expect(asked).toEqual(["add s1/102/20 false"]);
  });

  it("gives up on a switch that takes the network and drops it again", async () => {
    await care.set(true); for (let i = 0; i < 12; i++) { seen = paths([gap()]); await step(); }
    expect(asked).toHaveLength(3); expect(await items()).toMatchObject([{ choices: [{ id: "add" }, { id: "leave" }] }]);
  });

  it("tries three times and then shows the switch's own words", async () => {
    await care.set(true); refuse = "Floor 1 refused."; await step(8);
    expect(asked).toHaveLength(3); expect((await items())[0].detail).toContain("Floor 1 refused.");
    await expect(say("add")).rejects.toThrow("Floor 1 refused."); await expect(say("undo")).rejects.toThrow(/Choose/); await expect(say("add", "x")).rejects.toThrow(/settled/);
  });
});
