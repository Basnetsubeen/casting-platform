import { beforeEach, describe, expect, it } from "vitest";
import { policyUse, type LiveHits } from "../src/policy-use.js";
import { reviewPolicies } from "../src/rating.js";

const MIN = 60_000, DAY = 24 * 60 * MIN;
const ports = [{ portId: "port1", role: "WAN" }, { portId: "port3", role: "LAN", subnet: "10.10.20.0/24" }, { portId: "port4", role: "LAN", subnet: "10.10.30.0/24" }];
const door = { name: "Doors", from: "port3", to: "port4", protocol: "tcp", port: 443, action: "accept" };
const wide = { name: "Office", from: "port3", to: "port4", protocol: "any", action: "accept" };

describe("how long nobody has used a policy", () => {
  let kept: unknown, now: number, plan: any, hits: LiveHits | null, use: ReturnType<typeof policyUse>;
  const db = { siteConfig: { findUnique: async () => (kept ? { payload: kept } : null), upsert: async ({ create }: { create: { payload: unknown } }) => { kept = create.payload; } } };
  // Ten-minute steps, as the gateway is read.
  const days = async (n: number, each: () => void = () => {}) => { for (let i = 0; i < n * 144; i++) { now += 10 * MIN; each(); await use.note(); } };
  const review = async () => reviewPolicies(plan, hits, await use.read(plan));
  beforeEach(() => { kept = null; now = 1_800_000_000_000; plan = { ports, rules: [door] }; hits = { 0: { packets: 0 } }; use = policyUse(db as never, async () => ({ plan, hits }), () => now); });

  it("says nothing for a month, then offers to switch the policy off", async () => {
    await days(29); expect(await review()).toEqual([]);
    await days(2); expect(await review()).toEqual([{ index: 0, kind: "unused", text: "Nobody has used it for 31 days.", fix: { do: "off" } }]);
  });
  it("starts again when it is used, also when the count was reset in between", async () => {
    await days(20); hits![0].packets = 5; await days(20); expect(await review()).toEqual([]);
    hits![0].packets = 2; await days(29); expect(await review()).toEqual([]); // a restart, then two more
    hits![0].packets = 0; await days(2); expect((await review())[0]).toMatchObject({ kind: "unused", text: "Nobody has used it for 31 days." });
  });
  it("does not inherit idle history from a policy on a different schedule", async () => {
    await days(29);
    plan.rules=[{...door,when:"Office"}];
    await days(3);
    expect(await review()).toEqual([]);
  });
  it("counts only the days it could watch", async () => {
    await days(10); now += 60 * DAY; await days(10); hits = null; await days(30); hits = { 0: { packets: 0 } };
    expect(await review()).toEqual([]);
  });
  it("follows a policy that moves or gets a new name, and starts again when it changes", async () => {
    await days(31); plan = { ports, rules: [{ ...door, port: 80 }, { ...door, name: "Front doors" }] }; hits = { 0: { packets: 0 }, 1: { packets: 0 } }; await days(1);
    expect((await review()).map((r) => r.index)).toEqual([1]);
    plan = { ports, rules: [{ ...door, sourceList: "A" }], addressLists: [{ name: "A", entries: ["10.10.20.7"] }] }; hits = { 0: { packets: 0 } };
    await days(31); expect(await review()).toHaveLength(1);
    plan = { ...plan, addressLists: [{ name: "A", entries: ["10.10.20.8"] }] }; await days(1); expect(await review()).toEqual([]);
    await days(30); expect(await review()).not.toEqual([]);
    plan = { ...plan, addressLists: [{ name: "A", entries: ["10.10.20.8"], six: ["2001:db8::8"] }] }; await days(1); expect(await review()).toEqual([]);
  });
  it("starts again when a zone or service group it uses changes", async () => {
    plan = { ports, zones: [{ name: "Z", networks: ["port3"] }], services: [{ name: "S", tcp: ["443"] }], rules: [{ from: "zone:Z", to: "port4", protocol: "group", service: "S", action: "accept" }] };
    await days(31); expect(await review()).toHaveLength(1);
    plan = { ...plan, services: [{ name: "S", tcp: ["443", "80"] }] }; await days(1); expect(await review()).toEqual([]);
    await days(31); expect(await review()).toHaveLength(1);
    plan = { ...plan, zones: [{ name: "Z", networks: ["port3", "port5"] }] }; await days(1); expect(await review()).toEqual([]);
  });
  it("never offers to remove a block, because it would open something", async () => {
    plan = { ports, rules: [{ ...door, action: "drop" }] }; await days(40); expect(await review()).toEqual([]);
  });
  it("offers to limit a wide policy to what it was used for", async () => {
    plan = { ports, rules: [wide] }; hits = { 0: { packets: 9, services: ["tcp/443", "udp/53"], other: ["icmp"] } };
    await days(13); expect((await review())[0].fix).toBeUndefined();
    hits = { 0: { packets: 1, services: ["tcp/554"], other: [] } }; await days(2); // after a restart
    expect((await review())[0]).toMatchObject({ kind: "broad", fix: { do: "limit", days: 15, services: [{ protocol: "tcp", port: 443 }, { protocol: "tcp", port: 554 }, { protocol: "udp", port: 53 }], other: ["icmp"] } });
  });
  it("does not offer it when too many services were used, or a note is full", async () => {
    plan = { ports, rules: [wide] }; hits = { 0: { packets: 9, services: Array.from({ length: 9 }, (_, i) => "tcp/" + (100 + i)), other: [] } };
    await days(15); expect((await review())[0].fix).toBeUndefined();
  });
  it("offers to switch off a wide policy nobody used, and one that repeats another", async () => {
    plan = { ports, rules: [wide, door] }; hits = { 0: { packets: 0, services: [], other: [] }, 1: { packets: 0 } }; await days(31);
    expect(await review()).toMatchObject([{ index: 0, kind: "broad", fix: { do: "off" } }, { index: 1, kind: "repeat", fix: { do: "off" } }]);
  });
});
