import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { describeChanges } from "../src/describe.js";
import { firstBootPlan, Gateway } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { sixNow } from "../src/ipv6.js";
import { hostLists } from "../src/objects.js";
import { checkPlan } from "../src/plan.js";
import { peerFile } from "../src/pppoe.js";
import { Uplinks } from "../src/uplinks.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig } from "../src/types.js";

const six = { wan: "port1", networks: [{ network: "port2", id: 1 }, { network: "vlan130", id: 7 }] };
const base = (change: Partial<PortsConfig> = {}): PortsConfig => {
  const c = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones);
  c.ports[2].vlanIds = [30, 130];
  c.ports[2].tags = [{ id: 30, subnet: "10.10.30.0/24" }, { id: 130, name: "Office", service: "LAN", subnet: "10.30.0.0/24", internet: true }];
  return { ...c, ipv6: six, ...change };
};
/** A second internet line, so there is something to fail over to. */
const dual = (change: Partial<PortsConfig> = {}) => {
  const c = base(change);
  c.ports[0].uplink = { target: "1.1.1.1", port: 443, weight: 1, tier: 1 };
  c.ports[3] = { portId: "port4", interfaceName: "port4", role: "WAN", mode: "ACCESS", vlanIds: [], uplink: { target: "9.9.9.9", port: 443, weight: 1, tier: 2 } };
  return c;
};
const dialled = (change: Partial<PortsConfig> = {}) => {
  const c = base(change);
  c.ports[0] = { ...c.ports[0], interfaceName: "pppoe1", pppoe: { user: "hotel", key: "a".repeat(32), dns: ["9.9.9.9"] } };
  return c;
};
const file = (c: PortsConfig, name: string) => generateNetworkdFiles(c, zones).find((f) => f.filename === name)!.content;
const rules = (c: PortsConfig) => generateNftablesRuleset(c, zones).split("\n").map((l) => l.trim());
const chain = (c: PortsConfig, name: string) => { const all = rules(c), at = all.indexOf(`chain ${name} {`); return at < 0 ? [] : all.slice(at + 1, all.indexOf("}", at)); };
const fixed = { address: "2001:db8:ffff::2/64", gateway: "2001:db8:ffff::1", prefix: "2001:db8:40::/48" };

describe("addresses", () => {
  it("changes nothing until IPv6 is turned on", () => {
    const { ipv6: _, ...off } = base();
    expect(checkPlan(off)).toEqual([]);
    expect(JSON.stringify(generateNetworkdFiles(off, zones))).not.toMatch(/IPv6SendRA|LinkLocalAddressing=ipv6|IPForward=yes/);
    expect(generateNftablesRuleset(off, zones)).not.toMatch(/icmpv6|chain six/);
  });
  it("asks the provider for a block and gives each chosen network its own part", () => {
    const c = base();
    expect(checkPlan(c)).toEqual([]);
    const line = file(c, "10-port1.network");
    for (const wanted of ["DHCP=yes", "IPv6AcceptRA=yes", "LinkLocalAddressing=ipv6", "IPForward=yes", "PrefixDelegationHint=::/56", "DHCPv6Client=always"]) expect(line).toContain("\n" + wanted + "\n");
    expect(line.match(/^UseDNS=no$/gm)).toHaveLength(2);
    const guests = file(c, "10-port2.network");
    for (const wanted of ["IPv6SendRA=yes", "DHCPPrefixDelegation=yes", "IPv6AcceptRA=no", "UplinkInterface=port1", "SubnetId=0x1", "Token=static:::1", "EmitDNS=no"]) expect(guests).toContain("\n" + wanted + "\n");
    expect(file(c, "20-vlan130.network")).toContain("SubnetId=0x7");
    expect(file(c, "20-vlan30.network")).toContain("LinkLocalAddressing=no");
    // Settings of one section never land in another.
    expect(guests.split("\n\n").find((s) => s.startsWith("[Network]"))).toContain("Address=10.10.20.1/24");
  });
  it("uses a fixed block as the provider gave it", () => {
    const c = base({ ipv6: { ...six, static: fixed } });
    expect(checkPlan(c)).toEqual([]);
    const line = file(c, "10-port1.network");
    expect(line).toContain("\nDHCP=ipv4\n");
    expect(line).toContain("\nIPv6AcceptRA=no\n");
    expect(line).toContain("[Route]\nGateway=2001:db8:ffff::1\nGatewayOnLink=yes\n");
    // What nobody uses must not bounce between us and the provider.
    expect(line).toContain("[Route]\nDestination=2001:db8:40::/48\nType=unreachable\n");
    expect(file(c, "20-vlan130.network")).toContain("\nAddress=2001:db8:40:7:0:0:0:1/64\n");
    expect(file(c, "20-vlan130.network")).toContain("[IPv6Prefix]\nPrefix=2001:db8:40:7::/64\n");
  });
  it("keeps DHCP for phones on the same network working", () => {
    const c = base();
    c.ports[2].tags![1].pool = { start: "10.30.0.10", end: "10.30.0.99", lease: 3600 };
    const text = file(c, "20-vlan130.network");
    expect(text).toMatch(/\[DHCPServer\]\nPoolOffset=10\n/);
    expect(text.split("\n\n").find((s) => s.startsWith("[Network]"))).toContain("DHCPServer=yes");
  });
});

describe("a line that dials in with PPPoE", () => {
  it("asks on the dialled link, which is also where the firewall looks", () => {
    const c = dialled();
    expect(checkPlan(c)).toEqual([]);
    const line = file(c, "10-pppoe1.network");
    for (const wanted of ["DHCP=ipv6", "IPv6AcceptRA=yes", "LinkLocalAddressing=ipv6", "IPForward=yes", "KeepConfiguration=static", "PrefixDelegationHint=::/56", "DHCPv6Client=always"]) expect(line).toContain("\n" + wanted + "\n");
    expect(file(c, "10-port1.network")).toContain("LinkLocalAddressing=no");
    expect(file(c, "10-port2.network")).toContain("\nUplinkInterface=pppoe1\n");
    expect(chain(c, "six").join("\n")).toContain('oifname "pppoe1" accept;');
    expect([...chain(c, "six_in"), ...chain(c, "six")].join("\n")).not.toContain('"port1"');
    // 20 bytes more header than IPv4, inside the same 1492.
    expect(chain(c, "six")).toContain('oifname "pppoe1" tcp flags syn / syn,rst tcp option maxseg size > 1432 tcp option maxseg size set 1432;');
    expect(chain(base(), "six").join("\n")).not.toContain("maxseg");
  });
  it("agrees on IPv6 while dialling, only on the line that carries it", () => {
    const c = dialled(), four = dialled({ ipv6: undefined });
    expect(peerFile(c.ports[0], "x", true)).toContain("\n+ipv6\n");
    expect(peerFile(four.ports[0], "x", false)).toContain("\nnoipv6\n");
  });
  it("reads what the provider gave from the dialled link", async () => {
    const run = vi.fn(async (_: string, args: string[]) => ({ stderr: "", stdout: JSON.stringify(args.includes("addr") ? [{ ifname: "pppoe1", addr_info: [{ local: "2001:db8:ffff::9" }] }] : [{ dev: "pppoe1", gateway: "fe80::1" }]) }));
    expect(await sixNow(dialled(), { run })).toMatchObject({ line: "2001:db8:ffff::9", router: "fe80::1" });
  });
});

describe("what is refused", () => {
  const bad = (ipv6: PortsConfig["ipv6"], change: Partial<PortsConfig> = {}) => checkPlan(base({ ...change, ipv6 })).join(" ");
  it("needs a line, and networks that go online", () => {
    expect(bad({ ...six, wan: "port2" })).toMatch(/internet line/);
    expect(bad({ ...six, networks: [{ network: "vlan30", id: 1 }] })).toMatch(/internet/);
    expect(bad({ ...six, networks: [{ network: "vlan99", id: 1 }] })).toMatch(/exist/);
    expect(bad({ ...six, networks: [{ network: "port2", id: 1 }, { network: "vlan130", id: 1 }] })).toMatch(/Duplicate/);
    expect(bad({ ...six, networks: [{ network: "port2", id: 1 }, { network: "port2", id: 2 }] })).toMatch(/Duplicate/);
  });
  it("checks a fixed block", () => {
    const at = (change: object) => bad({ ...six, static: { ...fixed, ...change } });
    expect(at({ prefix: "2001:db8:40::1/48" })).toMatch(/block/);
    expect(at({ prefix: "2001:db8:40::/72" })).toMatch(/block/);
    expect(at({ prefix: "fe80::/48" })).toMatch(/block/);
    expect(at({ gateway: "2001:db8:ffff::2" })).toMatch(/router/);
    expect(at({ address: "2001:db8:40:1::5/64" })).toMatch(/overlap/);
    expect(at({ prefix: "2001:db8:40:8::/63" })).toMatch(/too small/);
  });
  it("won’t let IPv6 around a policy or a line rule", () => {
    const list = [{ name: "Lobby_PC", entries: ["10.30.0.50"] }];
    const one = { from: "vlan130", to: "port1", protocol: "any" as const };
    expect(bad(six, { addressLists: list, rules: [{ ...one, sourceList: "Lobby_PC", action: "drop" }] })).toMatch(/Policy 1.*IPv6/);
    expect(bad(six, { addressLists: list, rules: [{ ...one, sourceList: "Lobby_PC", action: "accept" }] })).toBe("");
    const other = (s: object) => checkPlan(dual({ steering: [{ name: "Out", from: "vlan130", wan: "port4", ...s }] })).join(" ");
    expect(other({})).toMatch(/Line rule 1.*IPv6/);
    expect(other({ only: true, protocol: "tcp", port: 25 })).toMatch(/Line rule 1.*IPv6/);
    expect(other({ protocol: "tcp", port: 25 })).toBe("");
    expect(other({ wan: "port1", only: true })).toBe("");
  });
  it("takes no fixed block on a line that dials in", () => {
    const c = dialled({ ipv6: { ...six, static: fixed } });
    expect(checkPlan(c).join(" ")).toMatch(/PPPoE.*provider/);
  });
});

describe("firewall", () => {
  it("lets the gateway itself hear only what IPv6 needs", () => {
    const c = base(), input = chain(c, "input"), own = chain(c, "six_in");
    const jump = input.indexOf("meta nfproto ipv6 jump six_in;");
    expect(jump).toBeGreaterThan(0);
    expect(jump).toBeLessThan(input.indexOf('iifname "port6" accept;') >= 0 ? input.indexOf('iifname "port6" accept;') : input.indexOf('iifname "port5" accept;'));
    expect(own.at(-1)).toBe("drop;");
    expect(own.some((l) => /dport (22|3000|4000|53)\b/.test(l))).toBe(false);
    expect(own.find((l) => l.includes("nd-router-advert"))).toContain('iifname "port1"');
    expect(own.find((l) => l.includes("dport 546"))).toBe('iifname "port1" ip6 saddr fe80::/10 udp sport 547 udp dport 546 accept;');
  });
  it("lets chosen networks out, nobody in, and none across", () => {
    const six = chain(base(), "six"), out = six.filter((l) => l.endsWith(" accept;") && l.startsWith("iifname"));
    expect(out).toEqual(['iifname { "port2", "vlan130" } oifname "port1" accept;']);
    expect(six.indexOf('iifname { "port2", "vlan130" } fib saddr . iif oif missing drop;')).toBeLessThan(six.indexOf("ct state established,related accept;"));
    expect(six.at(-1)).toBe("drop;");
    expect(rules(base())).not.toContain('iifname "port2" meta nfproto ipv6 drop;');
    // A guest network that wasn't chosen stays closed.
    expect(rules(base({ ipv6: { ...six_only("vlan130") } }))).toContain('iifname "port2" meta nfproto ipv6 drop;');
  });
  it("repeats every internet policy, in the same order", () => {
    const c = base({
      addressLists: [{ name: "Bad", entries: ["203.0.113.0/24"], six: ["2001:db8:bad::/48"], hosts: ["bad.example.com"] }, { name: "Old", entries: ["203.0.113.9"] }],
      services: [{ name: "Mail", tcp: ["25", "587"], ping: true }],
      rules: [
        { from: "vlan130", to: "port1", protocol: "any", destinationList: "Bad", action: "drop" },
        { from: "port2", to: "port1", protocol: "group", service: "Mail", action: "drop" },
        { from: "vlan130", to: "port1", protocol: "tcp", port: 443, destinationList: "Old", action: "accept" },
        { from: "vlan130", to: "port1", protocol: "any", action: "drop", off: true },
        { from: "vlan130", to: "port1", protocol: "udp", port: 443, action: "drop" },
      ],
    });
    expect(checkPlan(c)).toEqual([]);
    const set = hostLists(c)[0].set;
    expect(chain(c, "six").filter((l) => l.includes('comment "policy')).map((l) => l.replace(/ counter.*comment/, ""))).toEqual([
      'iifname "vlan130" oifname "port1" ip6 daddr { 2001:db8:bad::/48 } "policy 0";',
      `iifname "vlan130" oifname "port1" ip6 daddr @${set}_six "policy 0";`,
      'iifname "port2" oifname "port1" tcp dport { 25, 587 } "policy 1";',
      'iifname "port2" oifname "port1" icmpv6 type echo-request "policy 1";',
      'iifname "vlan130" oifname "port1" udp dport 443 "policy 4";',
    ]);
    expect(rules(c)).toContain(`set ${set}_six { type ipv6_addr; flags timeout; timeout 1h; size 4096; }`);
  });
  it.each([
    ["as a source", { rules: [{ from: "vlan130", to: "port1", protocol: "any" as const, sourceList: "New", action: "accept" as const }] }],
    ["between hotel networks", { rules: [{ from: "vlan130", to: "port5", protocol: "any" as const, destinationList: "New", action: "accept" as const }] }],
  ])("refuses a list with IPv6 addresses alone %s", (_, change) =>
    expect(checkPlan(base({ addressLists: [{ name: "New", entries: [], six: ["2001:db8::9"] }], ...change })).join()).toMatch(/IPv4/));
  it("turns IPv6 away at once while its line is down, so devices use IPv4", () => {
    expect(chain(dual(), "six")[0]).toBe("jump six_line;");
    expect(chain(dual(), "six_line")).toEqual(["meta l4proto tcp reject with tcp reset;", "reject with icmpv6 admin-prohibited;"]);
    expect(chain(base(), "six_line")).toEqual([]);
  });
});
const six_only = (network: string) => ({ wan: "port1", networks: [{ network, id: 1 }] });

it("tells staff what changes", () => {
  const { ipv6: _, ...off } = base();
  expect(describeChanges(off, base())).toEqual(["IPv6 on for Guest Wi-Fi, Office through Internet"]);
  expect(describeChanges(base(), off)).toEqual(["IPv6 off"]);
  expect(describeChanges(base(), base({ ipv6: { ...six, static: fixed } }))[0]).toContain("2001:db8:40::/48");
  const list = (six?: string[]) => base({ addressLists: [{ name: "Bad", entries: ["203.0.113.9"], ...(six && { six }) }] });
  expect(describeChanges(list(), list(["2001:db8::9"]))[0]).toContain("2001:db8::9");
});

describe("while it runs", () => {
  const setup = async (c: PortsConfig, resolve: (n: string) => Promise<string[]> = async () => []) => {
    const dir = await mkdtemp(join(tmpdir(), "six-")), ran: string[] = [], said: Record<string, string> = {};
    await writeFile(join(dir, "ports.json"), JSON.stringify(c));
    const g = new Gateway({ networkdDir: dir, nftablesConfPath: join(dir, "nft"), portsConfigPath: join(dir, "ports.json") }, zones,
      { run: async (cmd, args) => { const line = [cmd, ...args].join(" "); ran.push(line); return { stdout: said[line] ?? "", stderr: "" }; } }, { simulation: false, guestPath: join(dir, "guest"), resolve });
    return { g, ran, said, end: async () => { g.close(); await rm(dir, { recursive: true, force: true }); } };
  };
  it("finds the IPv6 addresses of names too, and looks at open connections again", async () => {
    const c = base({ addressLists: [{ name: "Payments", entries: [], hosts: ["pay.example.com"] }], rules: [{ from: "vlan130", to: "port1", protocol: "any", destinationList: "Payments", action: "drop" }] });
    const set = hostLists(c)[0].set, { g, ran, end } = await setup(c, async () => ["192.0.2.1", "2001:db8::1"]);
    await g.monitor();
    await vi.waitFor(() => expect(ran.some((l) => l.startsWith("conntrack -D -f ipv6"))).toBe(true));
    expect(ran).toContain(`nft flush set inet hotelgw ${set}; add element inet hotelgw ${set} { 192.0.2.1 timeout 1h }`);
    expect(ran).toContain(`nft flush set inet hotelgw ${set}_six; add element inet hotelgw ${set}_six { 2001:db8::1 timeout 1h }`);
    expect(ran.filter((l) => l.startsWith("conntrack"))).toEqual(["conntrack -D -f ipv4 -s 10.30.0.0/24 -d 192.0.2.1", "conntrack -D -f ipv6"]);
    await end();
  });
  it("shows what the provider gave and who has it", async () => {
    const { g, said, end } = await setup(base());
    said["ip -j -6 addr show scope global"] = JSON.stringify([
      { ifname: "port1", addr_info: [{ local: "2001:db8:1::5", prefixlen: 64 }] },
      { ifname: "port2", addr_info: [{ local: "2001:db8:40:1::1", prefixlen: 64, deprecated: true }, { local: "2001:db8:41:1::1", prefixlen: 64 }] },
    ]);
    said["ip -j -6 route show default"] = JSON.stringify([{ dst: "default", gateway: "fe80::1", dev: "port1" }]);
    expect((await g.state()).six).toEqual({ line: "2001:db8:1::5", router: "fe80::1", networks: { port2: "2001:db8:41:1::1", vlan130: null } });
    await end();
  });
  it("opens the way while the line answers and closes it when it stops", async () => {
    const ran: string[] = [], c = dual();
    c.ports[0].staticWan = { address: "192.0.2.2/24", gateway: "192.0.2.1", dns: ["9.9.9.9"] };
    c.ports[3].staticWan = { address: "198.51.100.2/24", gateway: "198.51.100.1", dns: ["9.9.9.9"] };
    let first: number | null = 5, kept = "";
    const u = new Uplinks({ run: async (cmd, args) => { const l = [cmd, ...args].join(" "); if (l.includes("six_line") && cmd === "nft" && l.includes("flush")) { ran.push(l); kept = l.includes("reject") ? "meta l4proto tcp reject with tcp reset" : ""; } return { stdout: l.includes("list chain inet hotelgw six_line") ? kept : "", stderr: "" }; } }, async () => [first, 5], 0);
    expect(checkPlan(c)).toEqual([]);
    for (let i = 0; i < 4; i++) await u.refresh(c);
    expect(ran).toEqual(["nft flush chain inet hotelgw six_line;"]);
    first = null;
    for (let i = 0; i < 4; i++) await u.refresh(c);
    expect(ran.slice(1)).toEqual(["nft flush chain inet hotelgw six_line; add rule inet hotelgw six_line meta l4proto tcp reject with tcp reset; add rule inet hotelgw six_line reject with icmpv6 admin-prohibited;"]);
    u.close();
  });
});
