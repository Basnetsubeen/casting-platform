import { beforeEach, describe, expect, test } from "vitest";
import { Holds, type HoldState } from "../src/holds.js";
import { nftRuleset } from "../src/nft.js";
import type { Network } from "../src/networks.js";
import { policySchema } from "../src/policy.js";

const HOUR = 3_600_000, guests: Network = { id: "port2", role: "HOTSPOT", subnet: "10.10.20.0/24" }, office: Network = { id: "port5", role: "CORPORATE", subnet: "10.10.40.0/24" }, manage: Network = { id: "port6", role: "MGMT", subnet: "10.10.99.0/24" };
const mac = (n: number) => `02:00:00:00:00:${n.toString(16).padStart(2, "0")}`;
let now: number, state: HoldState, holds: Holds;
const on = policySchema.parse({ autoIsolate: true });
const bad = (n: number, cause = "2000001") => ({ mac: mac(n), ip: "10.10.40." + n, reason: "ET MALWARE T", signal: "malware" as const, cause });
beforeEach(() => { now = 1_800_000_000_000; state = { isolated: [], admitted: [], waiting: [], banned: [], cleared: {}, decided: [] }; holds = new Holds(() => state, () => now); });

describe("holding a device", () => {
  test("lasts until a person decides, however long that takes", () => {
    expect(holds.hold(on, office, bad(1))).toBe(true);
    now += 400 * 24 * HOUR; holds.expire();
    expect(state.isolated).toMatchObject([{ mac: mac(1), until: null, by: "automatic", network: "port5" }]);
  });
  test("lasts an hour where the hotel chose that", () => {
    holds.hold(policySchema.parse({ autoIsolate: true, respond: { guests: "hour" } }), guests, bad(1));
    now += HOUR + 1;
    expect(holds.expire()).toBe(true);
    expect(state.isolated).toEqual([]);
  });
  test("never happens unasked, on the management network, or to a device staff trust", () => {
    expect(holds.hold(policySchema.parse({}), office, bad(1))).toBe(false);
    expect(holds.hold(on, manage, bad(1))).toBe(false);
    expect(holds.hold(policySchema.parse({ autoIsolate: true, respond: { never: [mac(1)] } }), office, bad(1))).toBe(false);
    expect(state.isolated).toEqual([]);
  });
  test("one bad signature can't cut off the hotel", () => {
    for (let n = 1; n <= 8; n++) holds.hold(on, office, bad(n));
    expect(state.isolated).toHaveLength(3);
    expect(holds.paused).toMatchObject({ reason: "ET MALWARE T" });
    for (let n = 10; n <= 40; n++) holds.hold(on, office, bad(n, "cause" + n));
    expect(state.isolated).toHaveLength(10);
  });
});

describe("a person decides", () => {
  test("letting a device back in is written down with who and why", () => {
    holds.hold(on, office, bad(1)); now += 5 * 60_000;
    expect(holds.decide(mac(1), "release", "sam", "Cleaned it")).toBe(true);
    expect(state).toMatchObject({ isolated: [], cleared: { [mac(1)]: now }, decided: [{ by: "sam", decision: "release", note: "Cleaned it", held: 5 * 60_000 }, { by:"Aurora", decision:"contain" }] });
    expect(holds.decide(mac(1), "release", "sam", "")).toBe(false);
  });
  test("keeping it cut off turns an hour into for good", () => {
    holds.hold(policySchema.parse({ autoIsolate: true, respond: { hotel: "hour" } }), office, bad(1));
    holds.decide(mac(1), "keep", "sam", "Stolen");
    now += 99 * HOUR; holds.expire();
    expect(state.isolated).toMatchObject([{ until: null, kept: { by: "sam", note: "Stolen" } }]);
  });
});

describe("new devices", () => {
  test("one hardware address has independent requests, scope and expiry", () => {
    const tv = {id:"vlan30",role:"IPTV",subnet:"10.10.30.0/24"};
    const knock = () => holds.knocked([office,tv].map(net => ({mac:mac(1),net,ip:null})));
    knock();
    const [a,b] = state.waiting;
    expect(a.id).not.toBe(b.id);
    expect(holds.answer(mac(1),b.id,"temporary","tech","install")).toBe(true);
    knock();
    expect(state.waiting).toEqual([a]);
    expect(holds.answer(mac(1),b.id,"admit","tech","")).toBe(false);
    now += HOUR;
    expect(holds.expire()).toBe(true);
    expect(state.decided[0]).toMatchObject({decision:"lapsed",network:tv.id,by:"Aurora"});
    knock();
    expect(state.waiting[1].id).not.toBe(b.id);
    expect(holds.answer(mac(1),a.id,"admit","tech","")).toBe(true);
    expect(holds.reconcile([{...office,subnet:"10.10.80.0/24"},tv])).toBe(true);
    expect(state.admitted).toEqual([]);
    expect(state.decided[0]).toMatchObject({decision:"revoke",network:"port5"});
  });
  test("wait once, whatever they send, and go in or stay out as staff choose", () => {
    holds.seed([{net:office,mac:mac(9)}]);
    for (let i = 0; i < 3; i++) holds.knocked([1, 2, 9].map((n) => ({ mac: mac(n), net:office, ip:null })));
    expect(state.waiting.map((w) => w.mac)).toEqual([mac(1), mac(2)]);
    const [a,b] = state.waiting;
    holds.answer(mac(1), a.id, "admit", "sam", ""); holds.answer(mac(2), b.id, "refuse", "sam", "Not ours");
    holds.knocked([1, 2].map((n) => ({ mac: mac(n), net:office, ip:null })));
    expect(state).toMatchObject({ waiting: [], admitted: [{mac:mac(9)}, {mac:mac(1)}], isolated: [{ mac: mac(2), until: null }] });
  });
});

describe("visitors from the internet", () => {
  test("stay out longer each time they come back", () => {
    const lasts = () => { const b = holds.ban("203.0.113.7", "scan")!; const h = (b.until - now) / HOUR; now = b.until + 1; return h; };
    expect([lasts(), lasts(), lasts(), lasts(), lasts(), lasts()]).toEqual([1, 6, 24, 168, 720, 720]);
    expect(holds.ban("203.0.113.9", "scan")).not.toBeNull();
    expect(holds.ban("203.0.113.9", "scan")).toBeNull();
  });
});

describe("the firewall", () => {
  const build = (over: object, policy: object = {}) => nftRuleset({ networks: [guests, office, manage], wans: ["port1"], queues: 2, policy: policySchema.parse(policy), isolated: [], ...over });
  test("a held device reaches neither the internet nor the gateway, but may still ask for an address", () => {
    const text = build({ isolated: [{ mac: mac(1), seconds: null }, { mac: mac(2), seconds: 90 }] });
    expect(text).toContain(`elements = { ${mac(1)}, ${mac(2)} timeout 90s }`);
    const input = text.slice(text.indexOf("chain isolate_in"));
    expect(input.indexOf("udp dport 67 accept")).toBeLessThan(input.indexOf("drop"));
    expect(input).toContain('iifname { "port2", "port5" } ether saddr @isolated drop');
  });
  test("only approved devices pass on the chosen networks, never the guests' or the management one", () => {
    const text = build({ admitted: [{network:"port5", mac:mac(3), seconds:120}] }, { approve: ["port2", "port5", "port6"] });
    expect(text).toContain(`elements = { "port5" . ${mac(3)} timeout 120s }`);
    expect(text).toContain('iifname { "port5" } iifname . ether saddr != @admitted drop');
    expect(build({}, {})).not.toContain("newcomers");
  });
  test("bans stop new visits from outside, not answers to our own calls", () => {
    const text = build({ banned: [{ ip: "203.0.113.7", seconds: 60 }] }, { visitors: "block" });
    expect(text).toContain("203.0.113.7 timeout 60s");
    expect(text).toContain('iifname { "port1" } ct state new ip saddr @banned');
  });
});
