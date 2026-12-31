import { describe, expect, it } from "vitest";
import {
  inSubnet,
  classMinor,
  dnsmasqConf,
  guestEntries,
  guestNetFrom,
  guestNetworks,
  nftRuleset,
  sitesRuleset,
  isBestEffort,
  tcAddDevice,
  tcChangeDevice,
  tcDelDevice,
  tcSetupCommands,
} from "../src/generators.js";

const ports = [
  { role: "WAN", interfaceName: "port1" },
  { role: "HOTSPOT", interfaceName: "port2" },
  { role: "VLAN_TRUNK", interfaceName: "port3" },
];
const net = guestNetFrom(ports);
const A = { mac: "aa:bb:cc:dd:ee:01", ip: "10.10.20.37", downKbps: 10000, upKbps: 5000 };

describe("guestNetFrom", () => {
  it("compares unsigned IPv4 addresses on high-bit hotel subnets",()=>{
    for (const prefix of ["172.20.1.","192.168.55."]) {
      const subnet=prefix+"0/24";
      const n=guestNetFrom([ports[0],{...ports[1],subnet,pool:{start:prefix+"20",end:prefix+"50",lease:600}}]);
      expect(inSubnet(n.poolStart,subnet)).toBe(true);
      expect(inSubnet("10.0.0.1",subnet)).toBe(false);
    }
  });
  it("serves the selected scope and passes only listed WAN HTTPS before login",()=>{
    const guest={...ports[1],pool:{start:"10.10.20.50",end:"10.10.20.80",lease:1800},preAuthHttps:["8.8.8.8"]};
    const customized=guestNetFrom([ports[0],guest]);
    expect(dnsmasqConf(customized)).toContain("dhcp-range=10.10.20.50,10.10.20.80,255.255.255.0,1800s");
    expect(nftRuleset(customized,[])).toContain('iifname "port2" oifname "port1" ip saddr 10.10.20.0/24 ip daddr { 8.8.8.8 } tcp dport 443 accept');
    expect(nftRuleset(net,[])).not.toContain("tcp dport 443 accept");
    guest.pool.end="10.10.21.1";
    expect(()=>guestNetFrom([ports[0],guest])).toThrow();
  });
  it("lets unsigned guests reach named websites without rebuilding what was learned",()=>{
    const named=guestNetFrom([ports[0],{...ports[1],preAuthSites:["login.example.com","pay.example.net"]}]);
    expect(dnsmasqConf(named, "/s", "/n").split("\n")).toEqual(expect.arrayContaining(["hostsdir=/n/hosts", "servers-file=/n/servers"]));
    const conf=dnsmasqConf(named).split("\n");
    expect(conf).toContain("nftset=/login.example.com/4#inet#hotelgw_sites#sites");
    expect(conf).toContain("nftset=/pay.example.net/4#inet#hotelgw_sites#sites");
    // An address is only learned when a name is looked up upstream, so answers must not outlive it.
    expect(conf).toContain("max-cache-ttl=300");
    const learned=sitesRuleset(named);
    expect(learned.startsWith("table inet hotelgw_sites {}\ndelete table inet hotelgw_sites;")).toBe(true);
    expect(learned).toContain("set sites {");
    expect(learned).toContain("flags timeout; timeout 1d;");
    // A name answering with a private address must not open the hotel's own network.
    expect(learned).toContain('iifname "port2" oifname "port1" ip saddr 10.10.20.0/24 ip daddr != { 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16 } ip daddr @sites tcp dport 443 meta mark set 0x53495445');
    const rules=nftRuleset(named,[A]);
    expect(rules.indexOf("meta mark 0x53495445 accept")).toBeGreaterThan(0);
    expect(rules.indexOf("meta mark 0x53495445 accept")).toBeLessThan(rules.indexOf("!= @allowed drop"));
    expect(rules).not.toContain("hotelgw_sites");
  });
  it("opens nothing by name when no website is listed",()=>{
    expect(dnsmasqConf(net)).not.toContain("nftset");
    expect(dnsmasqConf(net)).not.toContain("max-cache-ttl");
    expect(nftRuleset(net,[])).not.toContain("meta mark");
    expect(sitesRuleset(net)).toBe("table inet hotelgw_sites {}\ndelete table inet hotelgw_sites;\n");
  });
  it("keeps each guest network's websites apart",()=>{
    const nets=guestNetworks([ports[0],{...ports[1],preAuthSites:["a.example.com"]},
      {role:"HOTSPOT",interfaceName:"port4",subnet:"10.20.0.0/24",preAuthSites:["b.example.com"]}]);
    expect(dnsmasqConf(nets)).toContain("nftset=/b.example.com/4#inet#hotelgw_sites#sites_1");
    expect(sitesRuleset(nets)).toMatch(/iifname "port4".*@sites_1 /);
    expect(sitesRuleset(nets)).not.toMatch(/iifname "port4".*@sites /);
  });
  it("opens a website for every guest network that lists it or its parent",()=>{
    // dnsmasq uses only the closest match for a name, so every set goes on that line.
    const nets=guestNetworks([ports[0],{...ports[1],preAuthSites:["example.com"]},
      {role:"HOTSPOT",interfaceName:"port4",subnet:"10.20.0.0/24",preAuthSites:["a.example.com"]}]);
    expect(dnsmasqConf(nets)).toContain("nftset=/a.example.com/4#inet#hotelgw_sites#sites,4#inet#hotelgw_sites#sites_1");
    expect(dnsmasqConf(nets).split("\n")).toContain("nftset=/example.com/4#inet#hotelgw_sites#sites");
  });
  it("learns addresses for line rules that name an app, next to the sign-in websites",()=>{
    const rules=[{sites:["example.com"]},{sites:["b.example.com","example.net"]},{}];
    const conf=dnsmasqConf(guestNetworks(guestEntries([ports[0],{...ports[1],preAuthSites:["example.com"]}],undefined,rules))).split("\n");
    // The same name in network-config-service, which owns the set.
    expect(conf).toContain("nftset=/example.com/4#inet#hotelgw_sites#sites,4#inet#hotelgw#names_a379a6f6ee");
    expect(conf.find((l)=>l.startsWith("nftset=/b.example.com/"))).toMatch(/#sites,4#inet#hotelgw#names_a379a6f6ee,4#inet#hotelgw#names_[0-9a-f]{10}$/);
    expect(conf).toContain("max-cache-ttl=300");
    expect(()=>guestNetworks(guestEntries([ports[0],ports[1]],undefined,[{sites:["x/4#inet#hotelgw_portal#allowed"]}]))).toThrow(/website/);
  });
  it("uses the hotel's DNS servers and local names",()=>{
    const conf=dnsmasqConf(guestNetFrom([ports[0],{...ports[1],dns:{servers:["9.9.9.9"],names:[{name:"tv.hotel.example",address:"10.50.0.5"}]}}])).split("\n");
    expect(conf).toEqual(expect.arrayContaining(["no-resolv","server=9.9.9.9","host-record=tv.hotel.example,10.50.0.5"]));
    expect(dnsmasqConf(net)).not.toContain("no-resolv");
  });
  it("refuses a name that could write its own DNS settings",()=>{
    for(const bad of ["a.example.com/evil","a.example.com\nserver=1.1.1.1","example","*.example.com"]){
      expect(()=>guestNetFrom([ports[0],{...ports[1],preAuthSites:[bad]}])).toThrow();
      expect(()=>guestNetFrom([ports[0],{...ports[1],dns:{names:[{name:bad,address:"10.50.0.5"}]}}])).toThrow();
    }
    expect(()=>guestNetFrom([ports[0],{...ports[1],dns:{servers:["9.9.9.9\nx"]}}])).toThrow();
  });
  it("derives the guest network from the port roles", () => {
    expect(net).toEqual({
      guestIf: "port2",
      wanIf: "port1",
      gatewayIp: "10.10.20.1",
      subnet: "10.10.20.0/24",
      poolStart: "10.10.20.10",
      poolEnd: "10.10.20.250",
      portalUrl: "http://10.10.20.1:5173/?view=portal",
    });
  });

  it("refuses a config without a HOTSPOT port", () => {
    expect(() => guestNetFrom([{ role: "WAN", interfaceName: "port1" }])).toThrow(/HOTSPOT/);
  });

  it("refuses a config without a WAN port", () => {
    expect(() => guestNetFrom([{ role: "HOTSPOT", interfaceName: "port2" }])).toThrow(/WAN/);
  });
});

describe("classMinor", () => {
  it("is the host part of the address", () => {
    expect(classMinor("10.10.20.37", "10.10.20.0/24")).toBe(37);
  });
  it("refuses an address outside the subnet", () => {
    expect(() => classMinor("10.10.40.5", "10.10.20.0/24")).toThrow();
  });
});

describe("nftRuleset", () => {
  const rules = nftRuleset(net, [A]);

  it("checks guest credentials on the encrypted relay as well as physical WANs", () => {
    expect(rules).toContain('iifname "port2" oifname "au-relay" ether saddr . ip saddr != @allowed drop');
    expect(rules).toContain("aurora-relay-guard");
  });

  it("resets only its own table", () => {
    expect(rules.startsWith("table inet hotelgw_portal {}\ndelete table inet hotelgw_portal;")).toBe(true);
    expect(rules).not.toMatch(/table inet hotelgw[ ;{]/);
    expect(rules).not.toContain("delete table inet hotelgw;");
    expect(rules).not.toContain("flush ruleset");
  });

  it("lists allowed devices as MAC . IP", () => {
    expect(rules).toContain("set allowed {");
    expect(rules).toContain("type ether_addr . ipv4_addr;");
    expect(rules).toContain("aa:bb:cc:dd:ee:01 . 10.10.20.37");
  });

  it("has no elements line when nobody is allowed", () => {
    expect(nftRuleset(net, [])).not.toContain("elements");
  });

  it("drops guest internet traffic from devices not signed in", () => {
    expect(rules).toContain("type filter hook forward priority -10; policy accept;");
    expect(rules).toContain('iifname "port2" oifname "port1" ether saddr . ip saddr != @allowed drop');
  });

  it("sends web requests from devices not signed in to the responder", () => {
    expect(rules).toContain("type nat hook prerouting priority -110;");
    expect(rules).toContain('iifname "port2" tcp dport 80 ether saddr . ip saddr != @allowed dnat ip to 10.10.20.1:8080');
  });
});

describe("dnsmasqConf", () => {
  it("serves DHCP and DNS on the guest port only", () => {
    const conf = dnsmasqConf(net);
    for (const line of [
      "interface=port2",
      "bind-dynamic",
      "except-interface=lo",
      "dhcp-range=10.10.20.10,10.10.20.250,255.255.255.0,4h",
      "dhcp-option=option:router,10.10.20.1",
      "dhcp-option=option:dns-server,10.10.20.1",
      'dhcp-option=114,"http://10.10.20.1:5173/?view=portal"',
      "dhcp-leasefile=/var/lib/portal-service/dnsmasq.leases",
    ]) {
      expect(conf.split("\n")).toContain(line);
    }
  });
});

describe("tc commands", () => {
  it("sets up download shaping on the guest port and upload shaping on an IFB", () => {
    const cmds = tcSetupCommands(net);
    expect(cmds[0]).toEqual(["ip", "link", "add", "ifb-guest", "type", "ifb"]);
    const joined = cmds.map((c) => c.join(" "));
    expect(joined).toContain("tc qdisc add dev port2 root handle 1: htb default 1");
    expect(joined).toContain("tc class add dev port2 parent 1: classid 1:1 htb rate 10gbit quantum 65536");
    expect(joined).toContain("tc qdisc add dev ifb-guest root handle 1: htb default 1");
    expect(joined).toContain("tc qdisc add dev port2 handle ffff: ingress");
    expect(joined.some((c) => c.includes("redirect dev ifb-guest"))).toBe(true);
  });

  it("sends hotel TV (appliance port 4000) to the unshaped class before any device filter", () => {
    const joined = tcSetupCommands(net).map((c) => c.join(" "));
    const filter = `tc filter add dev port2 parent 1: protocol ip prio 1 u32 match ip src ${net.gatewayIp}/32 match ip sport 4000 0xffff flowid 1:1`;
    expect(joined).toContain(filter);
    expect(joined.indexOf(filter)).toBeGreaterThan(joined.indexOf("tc class add dev port2 parent 1: classid 1:1 htb rate 10gbit"));
    expect(isBestEffort(filter.split(" "))).toBe(false);
  });

  it("keeps prio 1 for that filter: the gateway address is never a device", () => {
    expect(() => tcAddDevice(net, { ...A, ip: net.gatewayIp })).toThrow();
  });

  it("gives a device its own class, leaf and filter in both directions", () => {
    const joined = tcAddDevice(net, A).map((c) => c.join(" "));
    expect(joined).toContain("tc class add dev port2 parent 1: classid 1:25 htb rate 10000kbit ceil 10000kbit");
    expect(joined).toContain("tc qdisc add dev port2 parent 1:25 fq_codel");
    expect(joined).toContain("tc filter add dev port2 parent 1: protocol ip prio 2 handle 2:25:1 u32 ht 2:25: match ip dst 10.10.20.37/32 flowid 1:25");
    expect(joined).toContain("tc class add dev ifb-guest parent 1: classid 1:25 htb rate 5000kbit ceil 5000kbit");
    expect(joined).toContain("tc filter add dev ifb-guest parent 1: protocol ip prio 2 handle 2:25:1 u32 ht 2:25: match ip src 10.10.20.37/32 flowid 1:25");
  });

  it("looks a device up by the last part of its address instead of trying every device", () => {
    const joined = tcSetupCommands(net).map((c) => c.join(" "));
    expect(joined).toContain("tc filter add dev port2 parent 1: protocol ip prio 2 handle 2: u32 divisor 256");
    expect(joined).toContain("tc filter add dev port2 parent 1: protocol ip prio 2 u32 match u32 0 0 hashkey mask 0x000000ff at 16 link 2:");
    expect(joined).toContain("tc filter add dev ifb-guest parent 1: protocol ip prio 2 u32 match u32 0 0 hashkey mask 0x000000ff at 12 link 2:");
    // Same last part, another /24 of a large network: same bucket, its own entry.
    const big = { ...net, subnet: "10.10.0.0/16", gatewayIp: "10.10.0.1" };
    expect(tcAddDevice(big, A)[2].join(" ")).toContain("handle 2:25:15 u32 ht 2:25: match ip dst 10.10.20.37/32 flowid 1:1425");
  });

  it("changes a device's rate in place", () => {
    const joined = tcChangeDevice(net, { ...A, downKbps: 2000 }).map((c) => c.join(" "));
    expect(joined).toEqual([
      "tc class change dev port2 parent 1: classid 1:25 htb rate 2000kbit ceil 2000kbit",
      "tc class change dev ifb-guest parent 1: classid 1:25 htb rate 5000kbit ceil 5000kbit",
    ]);
  });

  it("removes a device's filters and classes", () => {
    const joined = tcDelDevice(net, A.ip).map((c) => c.join(" "));
    expect(joined).toEqual([
      "tc filter del dev port2 parent 1: protocol ip prio 2 handle 2:25:1 u32",
      "tc class del dev port2 classid 1:25",
      "tc filter del dev ifb-guest parent 1: protocol ip prio 2 handle 2:25:1 u32",
      "tc class del dev ifb-guest classid 1:25",
    ]);
  });
});

it("derives the captive portal and DHCP pool from the active guest port",()=>{
 const net=guestNetFrom([{role:"WAN",interfaceName:"port6"},{role:"HOTSPOT",interfaceName:"port4",subnet:"10.22.0.0/22"}]);
 expect(net).toMatchObject({gatewayIp:"10.22.0.1",poolStart:"10.22.0.10",poolEnd:"10.22.3.250",portalUrl:"http://10.22.0.1:5173/?view=portal"});
});
