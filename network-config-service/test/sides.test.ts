import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { describeChanges } from "../src/describe.js";
import { firstBootPlan, Gateway } from "../src/gateway.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { cuts, hostLists, hostsScript, tagOf, timedItems } from "../src/objects.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig } from "../src/types.js";

const KEY = "A".repeat(42) + "A=", KEY2 = "B".repeat(42) + "A=", KEY3 = "C".repeat(42) + "A=";
const base = (change: Partial<PortsConfig> = {}): PortsConfig => {
  const c = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones);
  c.ports[0].staticWan = { address: "198.51.100.2/28", gateway: "198.51.100.1", dns: ["9.9.9.9"] };
  c.ports[3] = { portId: "port4", interfaceName: "port4", role: "LAN", mode: "ACCESS", vlanIds: [], subnet: "10.10.60.0/24", internet: false };
  return { ...c, vpn: { port: 51821, subnet: "10.99.0.0/24", staff: [{ name: "Engineer", publicKey: KEY, address: "10.99.0.2", access: [] }, { name: "Manager", publicKey: KEY2, address: "10.99.0.3", access: ["port5"] }],
    sites: [{ name: "Sister hotel", publicKey: KEY3, networks: ["172.20.0.0/24", "172.21.0.0/24"], access: [] }] },
    tunnels: [{ id: 3, name: "Head office", remote: "203.0.113.9", key: "a".repeat(32), networks: ["172.30.0.0/16"], access: ["port5"] }], ...change };
};
const rules = (c: PortsConfig) => generateNftablesRuleset(c, zones).split("\n").map((l) => l.trim());
const mine = (c: PortsConfig) => rules(c).filter((l) => l.includes('comment "policy 0"')).map((l) => l.split(" counter ")[0]);
const ssh = { name: "Repairs", from: "vpn:Engineer", to: "port4", protocol: "tcp" as const, port: 22, action: "accept" as const };

describe("a VPN as one side of a policy", () => {
  it("gives one person one service, without opening the network to them", () => {
    const c = base({ rules: [ssh] });
    expect(checkPlan(c)).toEqual([]);
    expect(mine(c)).toEqual(['iifname "wg-hotel" oifname "port4" ip saddr 10.99.0.2/32 ip daddr 10.10.60.0/24 tcp dport 22']);
    expect(rules(c).some((l) => l.startsWith('iifname "wg-hotel" oifname "port4" ip saddr 10.99.0.2 '))).toBe(false);
  });
  it("covers everyone who works from outside, a linked hotel's networks, and an IPsec link", () => {
    expect(mine(base({ rules: [{ ...ssh, from: "vpn" }] }))).toHaveLength(2);
    expect(mine(base({ rules: [{ ...ssh, from: "port4", to: "vpn:Sister hotel" }] }))).toEqual([
      'iifname "port4" oifname "wg-hotel" ip saddr 10.10.60.0/24 ip daddr 172.20.0.0/24 tcp dport 22',
      'iifname "port4" oifname "wg-hotel" ip saddr 10.10.60.0/24 ip daddr 172.21.0.0/24 tcp dport 22',
    ]);
    expect(mine(base({ rules: [{ ...ssh, from: "ipsec3", to: "port5" }] }))).toEqual(['iifname "ipsec3" oifname "port5" ip saddr 172.30.0.0/16 ip daddr 10.10.40.0/24 tcp dport 22']);
  });
  it("blocks before the networks ticked on the VPN are opened", () => {
    const c = base({ rules: [{ ...ssh, from: "vpn:Manager", to: "port5", action: "drop" }] }), text = rules(c);
    expect(text.findIndex((l) => l.includes('comment "policy 0"'))).toBeLessThan(text.findIndex((l) => l.startsWith('iifname "wg-hotel" oifname "port5" ip saddr 10.99.0.3 ')));
    expect(cuts(base({ rules: [] }), c)).toContainEqual(["-s", "10.99.0.3/32", "-d", "10.10.40.0/24", "-p", "tcp", "--dport", "22"]);
  });
  it("counts at set hours too", () => expect(timedItems(base({ rules: [{ ...ssh, until: 5000 }] }), 1)[0]).toMatchObject({ on: true, ports: ["wg-hotel"] }));
  it.each([
    ["someone who isn't there", { rules: [{ ...ssh, from: "vpn:Nobody" }] }, /exist/],
    ["a link that isn't there", { rules: [{ ...ssh, from: "ipsec9", to: "port5" }] }, /exist/],
    ["a VPN to the guest network", { rules: [{ ...ssh, to: "port2" }] }, /Guests/],
    ["guests to a VPN", { rules: [{ ...ssh, from: "port2", to: "vpn" }] }, /Guests/],
    ["a VPN to the internet", { rules: [{ ...ssh, to: "port1" }] }, /hotel network/],
    ["one VPN to another", { rules: [{ ...ssh, to: "vpn:Sister hotel" }] }, /hotel network/],
    ["an IPsec link to a network it doesn't carry", { rules: [{ ...ssh, from: "ipsec3" }] }, /Tick/],
    ["two VPNs with one name", { rules: [ssh], vpn: { ...base().vpn!, sites: [{ ...base().vpn!.sites[0], name: "engineer" }] } }, /Duplicate|name/i],
  ] as [string, Partial<PortsConfig>, RegExp][])("refuses %s", (_, change, message) => expect(checkPlan(base(change)).join()).toMatch(message));
  it("is named in the review", () => expect(describeChanges(base(), base({ rules: [ssh, { ...ssh, name: "All", from: "vpn", to: "port5" }, { ...ssh, name: "Office", from: "ipsec3", to: "port5" }] })).join("\n")).toMatch(/allow Engineer →[^]*allow everyone on the VPN →[^]*allow Head office →/));
});

describe("host names in an address list", () => {
  const pay = { name: "Payments", entries: ["192.0.2.10"], hosts: ["pay.example.com", "api.example.com"] };
  const till = { name: "Tills", from: "port4", to: "port1", protocol: "tcp" as const, port: 443, destinationList: "Payments", action: "accept" as const };
  it("matches the addresses and the names, each with a rule of its own", () => {
    const c = base({ addressLists: [pay], rules: [till] }), set = hostLists(c)[0].set;
    expect(checkPlan(c)).toEqual([]);
    expect(rules(c)).toContain(`set ${set} { type ipv4_addr; flags timeout; timeout 1h; size 4096; }`);
    expect(mine(c).filter((l) => l.includes("oifname"))).toEqual([
      'iifname "port4" oifname "port1" ip saddr 10.10.60.0/24 ip daddr { 192.0.2.10 } tcp dport 443',
      `iifname "port4" oifname "port1" ip saddr 10.10.60.0/24 ip daddr @${set} tcp dport 443`,
    ]);
    expect(mine(c).filter((l) => !l.includes("oifname"))).toHaveLength(2);
  });
  it("never turns a list of only names into the whole internet", () => {
    const c = base({ addressLists: [{ ...pay, entries: [] }], rules: [till] });
    expect(checkPlan(c)).toEqual([]);
    expect(mine(c)).toHaveLength(2);
    expect(mine(c).every((l) => l.includes("ip daddr @hosts_"))).toBe(true);
    const block = base({ addressLists: [{ ...pay, entries: [] }], rules: [{ ...till, action: "drop" }] });
    expect(cuts(base(), block)).toEqual([]);
  });
  it("keeps the tag of a policy that has no names", () => {
    const c = base({ addressLists: [{ name: "Payments", entries: ["192.0.2.10"] }], rules: [till] });
    expect(tagOf(c, till)).not.toBe(tagOf({ ...c, addressLists: [pay] }, till));
    expect(tagOf(c, till)).toBe(tagOf({ ...c, addressLists: [{ ...c.addressLists![0], hosts: undefined }] }, till));
  });
  it("replaces what was found in one step, and lets it lapse when the service stops", () => {
    expect(hostsScript("hosts_1", ["192.0.2.1", "192.0.2.2"])).toBe("flush set inet hotelgw hosts_1; add element inet hotelgw hosts_1 { 192.0.2.1 timeout 1h, 192.0.2.2 timeout 1h }");
    expect(hostsScript("hosts_1", [])).toBe("flush set inet hotelgw hosts_1");
  });
  it.each([
    ["an empty list", { addressLists: [{ name: "Empty", entries: [] }] }, /address or a name/],
    ["names between hotel networks", { addressLists: [pay], rules: [{ ...till, to: "port5" }] }, /internet/],
    ["names as a source", { addressLists: [pay], rules: [{ ...till, sourceList: "Payments", destinationList: undefined }] }, /source/],
    ["the same name twice", { addressLists: [{ ...pay, hosts: ["pay.example.com", "pay.example.com"] }] }, /once/],
  ] as [string, Partial<PortsConfig>, RegExp][])("refuses %s", (_, change, message) => expect(checkPlan(base(change)).join()).toMatch(message));
});

describe("looking names up", () => {
  it("fills the list, keeps an address for an hour, ends what a block missed, and never waits for a slow answer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const dir = await mkdtemp(join(tmpdir(), "names-")), ran: string[] = [];
    try {
      const c = base({ addressLists: [{ name: "Payments", entries: [], hosts: ["pay.example.com"] }], rules: [{ name: "No pay", from: "port4", to: "port1", protocol: "any", destinationList: "Payments", action: "drop" }] });
      const set = hostLists(c)[0].set, ports = join(dir, "ports.json");
      await writeFile(ports, JSON.stringify(c));
      let answer: (v: string[]) => void = () => {};
      const g = new Gateway({ networkdDir: dir, nftablesConfPath: join(dir, "nft"), portsConfigPath: ports }, zones, { run: async (cmd, args) => { ran.push([cmd, ...args].join(" ")); return { stdout: "", stderr: "" }; } },
        { simulation: false, guestPath: join(dir, "guest"), resolve: () => new Promise((r) => { answer = r; }) });
      const about = () => ran.filter((l) => l.includes(set) || l.startsWith("conntrack"));
      await g.monitor();
      expect(about()).toEqual([]);
      const give = async (list: string[]) => { answer(list); await vi.waitFor(() => expect(about().length).toBeGreaterThan(0)); await new Promise((r) => setTimeout(r, 10)); const seen = about(); ran.length = 0; return seen; };
      expect(await give(["192.0.2.1"])).toEqual([`nft flush set inet hotelgw ${set}; add element inet hotelgw ${set} { 192.0.2.1 timeout 1h }`, "conntrack -D -f ipv4 -s 10.10.60.0/24 -d 192.0.2.1"]);
      await g.monitor();
      expect(about()).toEqual([]);
      vi.advanceTimersByTime(61_000);
      await g.monitor();
      expect((await give(["192.0.2.2"]))[0]).toContain("{ 192.0.2.1 timeout 1h, 192.0.2.2 timeout 1h }");
      vi.advanceTimersByTime(3_601_000);
      await g.monitor();
      expect((await give(["192.0.2.2"]))[0]).toContain("{ 192.0.2.2 timeout 1h }");
    } finally { vi.useRealTimers(); await rm(dir, { recursive: true, force: true }); }
  });
});

describe("protection chosen by a policy", () => {
  const open = { name: "To office", from: "port4", to: "port5", protocol: "any" as const, action: "accept" as const };
  const marks = (c: PortsConfig) => rules(c).filter((l) => l.includes('comment "policy 0"')).map((l) => Number(/ct mark or (0x\w+)/.exec(l)![1]));
  it("asks for inspection between hotel networks", () => {
    const c = base({ rules: [{ ...open, protection: "inspect" }] });
    expect(checkPlan(c)).toEqual([]);
    expect(marks(c)[0] & 0x18000000).toBe(0x08000000);
  });
  it("leaves trusted traffic alone, and nothing unless it was chosen", () => {
    expect(marks(base({ rules: [{ ...open, to: "port1", protection: "skip" }] })).every((m) => (m & 0x18000000) === 0x10000000)).toBe(true);
    expect(marks(base({ rules: [open] }))[0] & 0x18000000).toBe(0);
  });
  it("starts connections again when it changes, so the new choice counts for them", () =>
    expect(cuts(base({ rules: [open] }), base({ rules: [{ ...open, protection: "inspect" }] }))).toEqual([["--mark", tagOf(base(), open) + "/0x00ffffff"]]));
  it.each([
    ["on a block", { rules: [{ ...open, action: "drop" as const, protection: "inspect" as const }] }, /allow/],
    ["asked for on the internet, which follows its network", { rules: [{ ...open, to: "port1", protection: "inspect" as const }] }, /network/],
    ["taken away from guests", { rules: [{ ...open, from: "port2", to: "port1", protection: "skip" as const }] }, /[Gg]uest/],
  ] as [string, Partial<PortsConfig>, RegExp][])("refuses it %s", (_, change, message) => expect(checkPlan(base(change)).join()).toMatch(message));
});
