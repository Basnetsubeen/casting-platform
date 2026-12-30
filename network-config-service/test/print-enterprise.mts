// Writes one full configuration (two internet lines, a guest VLAN, NAT, line rules, policies, VPN, DHCP options)
// into the folder given, for test/enterprise.sh and test/dhcp-options.sh.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { cuts, hostLists, hostsScript, timedItems, timedScript } from "../src/objects.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortConfig, type PortsConfig } from "../src/types.js";
import { lineRules } from "../src/uplinks.js";
import { newKeys } from "../src/vpn.js";

const out = process.argv[2];
const laptop = newKeys(), gateway = newKeys(), stranger = newKeys();
const wan = (portId: string, address: string, router: string, tier: number): PortConfig => ({
  portId, interfaceName: portId, role: "WAN", mode: "ACCESS", vlanIds: [],
  staticWan: { address, gateway: router, dns: ["9.9.9.9"] }, uplink: { target: router, port: 443, weight: 1, tier },
});
const c: PortsConfig = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones);
c.ports[0] = wan("port1", "198.51.100.2/28", "198.51.100.1", 1);
c.ports[3] = wan("port4", "203.0.113.2/24", "203.0.113.1", 2);
c.ports[3].uplink!.maxLoss = 5;
c.ports[2].vlanIds = [30, 120, 130];
c.ports[2].tags = [
  ...c.ports[2].tags!,
  { id: 120, name: "Conference", service: "GUEST", subnet: "10.20.0.0/24", internet: true },
  { id: 130, name: "Phones", service: "LAN", subnet: "10.30.0.0/24", internet: false, pool: {
    start: "10.30.0.20", end: "10.30.0.200", lease: 3600, dns: ["10.30.0.5"], domain: "voice.hotel.example",
    options: [{ code: 42, value: "10.30.0.6" }, { code: 66, value: "phones.example.com" }, { code: 160, value: "https://phones.example.com/cfg" }, { code: 150, value: "10.30.0.7, 10.30.0.8" }, { code: 43, value: "01:04:0a:1e:00:09" }],
    reserved: [{ name: "Switchboard", mac: "02:00:00:00:00:55", address: "10.30.0.10" }],
  } },
];
c.rules = [
  { name: "Phones to staff web", from: "vlan130", to: "port5", protocol: "tcp", port: 443, action: "accept" },
  { name: "Staff to phone settings", from: "port5", to: "vlan130", protocol: "tcp", port: 443, action: "accept" },
  { name: "Staff to all of the phones", from: "port5", to: "vlan130", protocol: "any", action: "accept", protection: "inspect" },
  { name: "No mail from staff", from: "port5", to: "port1", protocol: "tcp", port: 25, action: "drop" },
  { name: "Files for an hour", from: "zone:Back office", to: "zone:Back office", protocol: "group", service: "Files and ping", until: 3_600_000, log: true, action: "accept" },
  { name: "Laptop to one phone page", from: "vpn:Laptop", to: "vlan130", protocol: "tcp", port: 447, action: "accept" },
  { name: "No shop", from: "port5", to: "port1", protocol: "tcp", port: 82, destinationList: "Shop", action: "drop" },
];
c.addressLists = [{ name: "Shop", entries: ["192.0.2.99"], hosts: ["shop.example.com"] }];
c.zones = [{ name: "Back office", networks: ["port5", "vlan130"] }];
c.services = [{ name: "Files and ping", tcp: ["445", "8800-8810"], ping: true }];
c.nat = [{ name: "Staff", from: "port5", wan: "port1", address: "198.51.100.5" }];
c.mappings = [{ name: "Switchboard", wan: "port1", address: "198.51.100.7", to: "10.30.0.50", tcp: ["440-443"], sources: ["198.51.100.0/28"] }, { name: "Server", wan: "port4", address: "203.0.113.7", to: "10.10.40.20", udp: ["5060"] }];
c.steering = [
  { name: "Films on line two", from: "port2", wan: "port4", sites: ["example.com"] },
  { name: "Staff secure web on line two", from: "port5", protocol: "tcp", port: 443, wan: "port4" },
  { name: "Calls", from: "port5", protocol: "tcp", port: 81, wan: "best" },
  { name: "Backups", from: "port5", protocol: "tcp", port: 82, wan: "port4" },
  { name: "Conference only on line one", from: "vlan120", wan: "port1", only: true },
];
c.forwards = [
  { name: "Camera on line two", protocol: "tcp", port: 8443, to: "10.10.40.10", toPort: 443, wan: "port4" },
  { name: "Own address", protocol: "tcp", port: 22, to: "10.10.40.10", toPort: 443, wan: "port1", address: "198.51.100.6" },
  { name: "Range", protocol: "tcp", port: 9000, portEnd: 9010, to: "10.10.40.10", toPort: 9000, wan: "port4" },
];
c.vpn = { port: 51821, subnet: "10.99.0.0/24", sites: [], staff: [
  { name: "Laptop", publicKey: laptop.publicKey, address: "10.99.0.10", access: ["port5"] },
  { name: "Other", publicKey: stranger.publicKey, address: "10.99.0.11", access: [] },
] };
const problems = checkPlan(c);
if (problems.length) throw Error(problems.join("\n"));
mkdirSync(join(out, "network"), { recursive: true });
writeFileSync(join(out, "rules.nft"), generateNftablesRuleset(c, zones));
// What gateway.ts sends at one minute and at the hour, and the connections a new block ends.
const cut = (all: string[][]) => all.map((a) => "conntrack -D -f ipv4 " + a.join(" ") + "\n").join("");
for (const [name, now] of [["open", 60_000], ["closed", 3_600_000]] as const) writeFileSync(join(out, "timed-" + name), timedScript(timedItems(c, now)) + "\n");
writeFileSync(join(out, "names"), hostsScript(hostLists(c)[0].set, ["192.0.2.80"]) + "\n");
writeFileSync(join(out, "cut-timed"), cut(timedItems(c, 3_600_000)[0].cut));
writeFileSync(join(out, "cut-block"), cut(cuts(c, { ...c, rules: [...c.rules, { from: "port5", to: "vlan130", protocol: "tcp", port: 90, action: "drop" }] })));
for (const f of generateNetworkdFiles(c, zones)) writeFileSync(join(out, "network", f.filename), f.content);
for (const [name, healthy] of [["both", ["port1", "port4"]], ["one", ["port1"]]] as const)
  writeFileSync(join(out, "lines-" + name), lineRules([...healthy], c.ports.flatMap((p) => (p.staticWan ? [{ id: p.portId, from: p.staticWan.address.split("/")[0] }] : []))).map((r) => "ip -4 rule add " + r.join(" ") + " proto 196\n").join(""));
writeFileSync(join(out, "keys"), `LAPTOP=${laptop.privateKey}\nLAPTOP_PUB=${laptop.publicKey}\nGW=${gateway.privateKey}\nGW_PUB=${gateway.publicKey}\n`);
