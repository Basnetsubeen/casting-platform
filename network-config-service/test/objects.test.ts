import { describe, expect, it } from "vitest";
import { describeChanges } from "../src/describe.js";
import { firstBootPlan } from "../src/gateway.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { cuts, inHours, tagOf, timedItems, timedScript } from "../src/objects.js";
import { checkPlan } from "../src/plan.js";
import { parseHits, parseSeen } from "../src/tools.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig } from "../src/types.js";

const base = (change: Partial<PortsConfig> = {}): PortsConfig => {
  const c = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones);
  c.ports[0].staticWan = { address: "198.51.100.2/28", gateway: "198.51.100.1", dns: ["9.9.9.9"] };
  c.ports[2].vlanIds = [30, 130];
  c.ports[2].tags = [{ id: 30, subnet: "10.10.30.0/24" }, { id: 130, name: "Phones", service: "LAN", subnet: "10.30.0.0/24" }];
  c.ports[3] = { portId: "port4", interfaceName: "port4", role: "LAN", mode: "ACCESS", vlanIds: [], subnet: "10.10.60.0/24", internet: false };
  return { ...c, ...change };
};
const rules = (c: PortsConfig) => generateNftablesRuleset(c, zones).split("\n").map((l) => l.trim());
const back = { name: "Back office", networks: ["port4", "vlan130"] };
const web = { name: "Web and calls", tcp: ["80", "443", "8000-8010"], udp: ["5060"], ping: true };
const policy = { name: "Office", from: "zone:Back office", to: "port5", protocol: "tcp" as const, port: 443, action: "accept" as const };
const SYDNEY = "Australia/Sydney";
const nights = { name: "Nights", days: [5, 6], from: "22:00", to: "06:00", timeZone: SYDNEY };
const at = (text: string) => Date.parse(text);

describe("zones", () => {
  it("applies one policy to every network in a zone, each with its own addresses", () => {
    const c = base({ zones: [back], rules: [policy] });
    expect(checkPlan(c)).toEqual([]);
    const made = rules(c).filter((l) => l.endsWith('comment "policy 0";'));
    expect(made.map((l) => l.split(" counter ")[0])).toEqual([
      'iifname "port4" oifname "port5" ip saddr 10.10.60.0/24 ip daddr 10.10.40.0/24 tcp dport 443',
      'iifname "vlan130" oifname "port5" ip saddr 10.30.0.0/24 ip daddr 10.10.40.0/24 tcp dport 443',
    ]);
  });
  it("lets the networks of one zone reach each other, but not themselves", () => {
    const c = base({ zones: [back], rules: [{ ...policy, to: "zone:Back office" }] });
    expect(checkPlan(c)).toEqual([]);
    expect(rules(c).filter((l) => l.includes('comment "policy 0"')).map((l) => l.match(/^iifname "(\w+)" oifname "(\w+)"/)!.slice(1))).toEqual([["port4", "vlan130"], ["vlan130", "port4"]]);
  });
  it("only lets a source list count on the network its addresses belong to", () => {
    const c = base({ zones: [back], addressLists: [{ name: "Desks", entries: ["10.10.60.8/29", "10.30.0.9"] }], rules: [{ ...policy, sourceList: "Desks" }] });
    expect(checkPlan(c)).toEqual([]);
    const made = rules(c).filter((l) => l.includes('comment "policy 0"')).join("\n");
    expect(made).toContain('iifname "port4" oifname "port5" ip saddr { 10.10.60.8/29 }');
    expect(made).toContain('iifname "vlan130" oifname "port5" ip saddr { 10.30.0.9 }');
  });
  it("reaches the internet through every line, also for connections that are opened to read them", () => {
    const text = rules(base({ zones: [back], rules: [{ ...policy, to: "port1" }] })).filter((l) => l.includes('comment "policy 0"'));
    expect(text.filter((l) => l.includes('oifname "port1"'))).toHaveLength(2);
    expect(text.filter((l) => !l.includes("oifname"))).toHaveLength(2);
  });
  it.each([
    ["a zone with guests and hotel networks", { zones: [{ name: "Mix", networks: ["port2", "port4"] }] }, /guest/i],
    ["a zone with a missing network", { zones: [{ name: "Gone", networks: ["vlan999"] }] }, /exist/],
    ["the same network twice", { zones: [{ name: "Twice", networks: ["port4", "port4"] }] }, /once|Duplicate/i],
    ["two zones with one name", { zones: [back, { ...back, name: "back office" }] }, /Duplicate/],
    ["a policy for a zone that is gone", { rules: [policy] }, /zone/i],
    ["guests of a zone into the staff network", { zones: [{ name: "All guests", networks: ["port2"] }], rules: [{ ...policy, from: "zone:All guests" }] }, /Guests/],
  ] as [string, Partial<PortsConfig>, RegExp][])("refuses %s", (_, change, message) => expect(checkPlan(base(change)).join()).toMatch(message));
});

describe("service groups", () => {
  const c = base({ services: [web], rules: [{ from: "port4", to: "port5", protocol: "group", service: "Web and calls", action: "accept" }] });
  it("opens every service in the group and nothing else", () => {
    expect(checkPlan(c)).toEqual([]);
    expect(rules(c).filter((l) => l.includes('comment "policy 0"')).map((l) => l.match(/10\.10\.40\.0\/24 (.+?) counter/)![1])).toEqual(["tcp dport { 80, 443, 8000-8010 }", "udp dport { 5060 }", "icmp type echo-request"]);
  });
  it.each([
    ["an empty group", { services: [{ name: "Empty" }] }, /at least one/i],
    ["overlapping ports", { services: [{ name: "Twice", tcp: ["80", "79-81"] }] }, /once/],
    ["a policy for a group that is gone", { services: undefined }, /service/i],
  ] as [string, Partial<PortsConfig>, RegExp][])("refuses %s", (_, change, message) => expect(checkPlan({ ...c, ...change }).join()).toMatch(message));
});

describe("hours and end dates", () => {
  it("follows the hotel's own clock, through midnight and daylight saving", () => {
    // Friday 2 January 2026, Sydney is 11 hours ahead. In July it is 10.
    expect(inHours(nights, at("2026-01-02T10:59:00Z"))).toBe(false);
    expect(inHours(nights, at("2026-01-02T11:00:00Z"))).toBe(true);
    expect(inHours(nights, at("2026-01-03T18:59:00Z"))).toBe(true);
    expect(inHours(nights, at("2026-01-03T19:00:00Z"))).toBe(false);
    expect(inHours(nights, at("2026-07-03T11:59:00Z"))).toBe(false);
    expect(inHours(nights, at("2026-07-03T12:00:00Z"))).toBe(true);
    // Early Monday belongs to Sunday, which isn't chosen.
    expect(inHours(nights, at("2026-01-04T15:00:00Z"))).toBe(false);
    expect(inHours({ ...nights, days: [1], from: "00:00", to: "00:00" }, at("2026-01-04T14:00:00Z"))).toBe(true);
  });
  const c = base({ schedules: [nights], rules: [{ ...policy, from: "port4", when: "Nights" }, { ...policy, from: "port4", port: 22, action: "drop", when: "Nights" }, { ...policy, from: "port4", port: 25, until: at("2026-01-02T12:00:00Z") }],
    forwards: [{ name: "Contractor", protocol: "tcp", port: 9443, to: "10.10.60.10", toPort: 443, until: at("2026-01-02T12:00:00Z") }] });
  it("starts closed for allow and active for block, until the clock has been read", () => {
    expect(checkPlan(c)).toEqual([]);
    const text = rules(c);
    expect(text).toContain("set policy_0_on { type ifname; flags timeout; }");
    expect(text).toContain('set policy_1_on { type ifname; flags timeout; elements = { "port4" } }');
    expect(text.find((l) => l.includes('comment "policy 0"'))).toContain('iifname @policy_0_on');
    expect(text.find((l) => l.includes('comment "forward 0"'))).toContain('iifname @forward_0_on');
  });
  it("opens what is due, and lets it lapse by itself if this service stops", () => {
    const open = timedScript(timedItems(c, at("2026-01-02T11:30:00Z")));
    expect(open).toBe('flush set inet hotelgw policy_0_on; add element inet hotelgw policy_0_on { "port4" timeout 2m }; flush set inet hotelgw policy_1_on; add element inet hotelgw policy_1_on { "port4" }; '
      + 'flush set inet hotelgw policy_2_on; add element inet hotelgw policy_2_on { "port4" timeout 2m }; flush set inet hotelgw forward_0_on; add element inet hotelgw forward_0_on { "port1" timeout 2m }');
    expect(timedScript(timedItems(c, at("2026-01-02T20:00:00Z")))).toBe("flush set inet hotelgw policy_0_on; flush set inet hotelgw policy_1_on; flush set inet hotelgw policy_2_on; flush set inet hotelgw forward_0_on");
  });
  it.each([
    ["hours without a day", { schedules: [{ ...nights, days: [] }] }, /day/i],
    ["a time zone that doesn't exist", { schedules: [{ ...nights, timeZone: "Mars/Base" }] }, /time zone/i],
    ["hours that are gone", { schedules: undefined }, /hours/i],
  ] as [string, Partial<PortsConfig>, RegExp][])("refuses %s", (_, change, message) => expect(checkPlan({ ...c, ...change }).join()).toMatch(message));
});

describe("connections that are already open", () => {
  const open = { ...policy, from: "port4" };
  it("tags what a policy lets through, and keeps the tag when the policy is renamed or moved", () => {
    const c = base({ rules: [open] }), tag = tagOf(c, open);
    expect(tag).toMatch(/^0x00[0-9a-f]{6}$/);
    expect(rules(c).find((l) => l.includes('comment "policy 0"'))).toContain(`counter ct mark set ct mark or ${tag} accept`);
    expect(tagOf(c, { ...open, name: "Other name", log: true })).toBe(tag);
    expect(tagOf(c, { ...open, port: 444 })).not.toBe(tag);
  });
  it("cuts only what a removed or changed policy had opened", () => {
    const other = { ...open, port: 22 }, was = base({ rules: [open, other] });
    expect(cuts(was, base({ rules: [other, { ...open, name: "Renamed" }] }))).toEqual([]);
    expect(cuts(was, base({ rules: [other] }))).toEqual([["--mark", tagOf(was, open) + "/0x00ffffff"]]);
    expect(cuts(was, base({ rules: [{ ...open, off: true }, other] }))).toEqual([["--mark", tagOf(was, open) + "/0x00ffffff"]]);
  });
  it("cuts a changed zone's or list's connections too", () => {
    const was = base({ zones: [back], rules: [policy] }), now = base({ zones: [{ ...back, networks: ["port4"] }], rules: [policy] });
    expect(cuts(was, now)).toEqual([["--mark", tagOf(was, policy) + "/0x00ffffff"]]);
  });
  it("cuts what a new block policy forbids", () => {
    expect(cuts(base(), base({ services: [web], rules: [{ ...open, to: "port1", protocol: "group", port: undefined, service: "Web and calls", action: "drop" }] })).slice(0, 3)).toEqual([
      ["-s", "10.10.60.0/24", "-p", "tcp", "--dport", "80"], ["-s", "10.10.60.0/24", "-p", "tcp", "--dport", "443"], ["-s", "10.10.60.0/24", "-p", "tcp", "--dport", "8000"]]);
    expect(cuts(base(), base({ rules: [{ ...open, protocol: "any", port: undefined, action: "drop" }] }))).toEqual([["-s", "10.10.60.0/24", "-d", "10.10.40.0/24"]]);
  });
});

describe("port ranges from the internet", () => {
  const range = { name: "Recorder", protocol: "tcp" as const, port: 9000, portEnd: 9010, to: "10.10.60.10", toPort: 9000 };
  it("sends a range to the same ports inside", () => {
    const c = base({ forwards: [range] });
    expect(checkPlan(c)).toEqual([]);
    expect(rules(c).join("\n")).toContain("tcp dport 9000-9010 dnat to 10.10.60.10;");
    expect(rules(c).find((l) => l.includes('comment "forward 0"'))).toContain("tcp dport 9000-9010 ct status dnat");
  });
  it.each([
    ["a range that moves", { toPort: 80 }, /same port/i], ["a backwards range", { portEnd: 8999 }, /low to high/],
    ["a range over a port this device uses", { port: 4090, portEnd: 4110, toPort: 4090 }, /4100/],
  ])("refuses %s", (_, change, message) => expect(checkPlan(base({ forwards: [{ ...range, ...change }] })).join()).toMatch(message));
  it("refuses two forwards for the same outside port", () => expect(checkPlan(base({ forwards: [range, { ...range, name: "Two", port: 9005, portEnd: undefined, toPort: 9005 }] })).join()).toMatch(/already/));
});

describe("what was refused, and what a policy matched", () => {
  it("notes connections between hotel networks that no policy allows, never a guest's", () => {
    const line = rules(base()).find((l) => l.includes("@refused"))!;
    expect(line).toBe('iifname { "vlan30", "vlan130", "port4", "port5" } oifname { "vlan30", "vlan130", "port4", "port5" } ct state new meta l4proto { tcp, udp } update @refused { ip saddr . ip daddr . meta l4proto . th dport counter };');
  });
  it("never lists what guests visit", () => {
    expect(checkPlan(base({ rules: [{ ...policy, from: "port2", to: "port1", action: "drop", log: true }] })).join()).toMatch(/guests/i);
  });
  it("notes what a policy matched only when asked", () => {
    const text = rules(base({ rules: [{ ...policy, from: "port4", log: true }, { ...policy, from: "port4", port: 22 }] })).join("\n");
    expect(text).toContain("update @policy_0_seen { ip saddr . ip daddr . meta l4proto . th dport counter };");
    expect(text).not.toContain("policy_1_seen");
  });
  it("counts port forwards apart from policies", () => {
    const rule = (comment: string, packets: number) => ({ rule: { comment, expr: [{ counter: { packets, bytes: packets * 60 } }] } });
    const json = JSON.stringify({ nftables: [rule("policy 0", 2), rule("policy 0", 3), rule("forward 0", 7)] });
    expect(parseHits(json)).toEqual({ 0: { packets: 5, bytes: 300 } });
    expect(parseHits(json, "forward")).toEqual({ 0: { packets: 7, bytes: 420 } });
  });
  it("reads them back, newest first", () => {
    const elem = (port: number, expires: number, packets: number) => ({ elem: { val: { concat: ["10.10.60.9", "10.10.40.10", "tcp", port] }, timeout: 86400, expires, counter: { packets, bytes: 60 } } });
    const json = JSON.stringify({ nftables: [{ metainfo: {} }, { set: { name: "refused", elem: [elem(445, 86000, 3), elem(3389, 86390, 9)] } }, { set: { name: "policy_2_seen", elem: [elem(443, 86400, 1)] } }] });
    expect(parseSeen(json)).toEqual({ refused: [{ from: "10.10.60.9", to: "10.10.40.10", service: "tcp/3389", count: 9, ago: 10 }, { from: "10.10.60.9", to: "10.10.40.10", service: "tcp/445", count: 3, ago: 400 }], policies: { 2: [{ from: "10.10.60.9", to: "10.10.40.10", service: "tcp/443", count: 1, ago: 0 }] } });
  });
});

it("describes zones, groups, hours and end dates in plain words", () => {
  expect(describeChanges(base(), base({ zones: [back], services: [web], schedules: [nights], rules: [{ ...policy, protocol: "group", port: undefined, service: "Web and calls", when: "Nights", until: at("2026-01-02T12:00:00Z") }] }))).toEqual([
    "Add zone “Back office”: Private network, Phones", "Add service group “Web and calls”: TCP 80, TCP 443, TCP 8000-8010, UDP 5060, ping", "Add hours “Nights”: Fri, Sat 22:00–06:00",
    "Add policy “Office”: allow Back office → Staff network, Web and calls, Nights only, until 2026-01-02 12:00 UTC",
  ]);
});
