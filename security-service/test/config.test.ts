import { describe, expect, test } from "vitest";
import { networksOf } from "../src/networks.js";
import { nftRuleset } from "../src/nft.js";
import { appRules } from "../src/apps.js";
import { threatRules } from "../src/threats.js";
import { engineConfig } from "../src/engine-config.js";
import { DEFAULT_POLICY, policySchema, type Policy } from "../src/policy.js";

const ports = [
  { role: "WAN", interfaceName: "port1" },
  { role: "HOTSPOT", interfaceName: "port2", subnet: "10.10.20.0/24" },
  { role: "VLAN_TRUNK", interfaceName: "port3", vlanIds: [30], tags: [{ id: 30, subnet: "10.30.0.0/24" }] },
  { role: "CORPORATE", interfaceName: "port5" },
  { role: "SPARE", interfaceName: "port6" },
];
const { networks, wans } = networksOf(ports);
const policy = (change: Partial<Policy>): Policy => ({ ...DEFAULT_POLICY, ...change });

describe("networks", () => {
  test("come from the gateway's own port plan, with its defaults", () => {
    expect(wans).toEqual(["port1"]);
    expect(networks).toEqual([
      { id: "port2", role: "HOTSPOT", subnet: "10.10.20.0/24" },
      { id: "vlan30", role: "VLAN_TRUNK", subnet: "10.30.0.0/24" },
      { id: "port5", role: "CORPORATE", subnet: "10.10.40.0/24" },
    ]);
  });
  test("older plans without tags use the VLAN number", () => {
    expect(networksOf([{ role: "VLAN_TRUNK", interfaceName: "port3", vlanIds: [31] }]).networks)
      .toEqual([{ id: "vlan31", role: "VLAN_TRUNK", subnet: "10.10.31.0/24" }]);
  });
});

describe("policy", () => {
  test("is off by default, and refuses unknown apps and unsafe names", () => {
    expect(policySchema.parse({})).toEqual(DEFAULT_POLICY);
    const net = (value: unknown) => policySchema.safeParse({ networks: { port2: value } }).success;
    expect(net({ mode: "block", apps: ["netflix"], sites: ["example.com"] })).toBe(true);
    expect(net({ mode: "block", apps: ["nope"], sites: [] })).toBe(false);
    for (const site of ['x.com";sid:1;', "a b.com", "com", "exa$mple.com", "-a.com", "a..com"])
      expect(net({ mode: "block", apps: [], sites: [site] }), site).toBe(false);
    expect(policySchema.safeParse({ networks: { 'port2" drop': { mode: "block", apps: [], sites: [] } } }).success).toBe(false);
  });
  test("refuses an allow list that would cut off everything", () => {
    expect(policySchema.safeParse({ networks: { port2: { mode: "allow", apps: [], sites: [] } } }).success).toBe(false);
  });
});

describe("firewall table", () => {
  const input = { networks, wans, queues: 2, isolated: [] as { mac: string; seconds: number }[] };
  test("sends nothing to the engine while everything is off", () => {
    expect(nftRuleset({ ...input, policy: DEFAULT_POLICY })).not.toContain("queue");
  });
  test("inspects only traffic between a hotel network and the internet, after the main filter", () => {
    const text = nftRuleset({ ...input, policy: policy({ threats: "watch" }) });
    expect(text).toContain("type filter hook forward priority 10; policy accept;");
    expect(text).toContain('iifname { "port2", "vlan30", "port5" } oifname { "port1" } queue flags bypass to 0-1');
    expect(text).toContain('iifname { "port1" } oifname { "port2", "vlan30", "port5" } queue flags bypass to 0-1');
    expect(text).toContain("ct mark and 0x80000000 != 0 accept");
  });
  test("stops traffic when the engine is down only if the hotel chose that", () => {
    expect(nftRuleset({ ...input, policy: policy({ threats: "block", onFailure: "stop" }) })).not.toContain("bypass");
  });
  test("an allow-only network can reach web ports, name lookups and time only", () => {
    const text = nftRuleset({ ...input, policy: policy({ networks: { port2: { mode: "allow", apps: ["netflix"], sites: [] } } }) });
    expect(text).toContain('iifname "port2" oifname { "port1" } tcp dport != { 53, 80, 443 } drop');
    expect(text).toContain('iifname "port2" oifname { "port1" } udp dport != { 53, 123, 443 } drop');
    expect(text).toContain('iifname "port2" oifname { "port1" } meta l4proto != { tcp, udp, icmp } drop');
  });
  test("isolated devices keep only their remaining time", () => {
    const text = nftRuleset({ ...input, policy: DEFAULT_POLICY, isolated: [{ mac: "02:00:00:00:00:01", seconds: 90 }] });
    expect(text).toContain("elements = { 02:00:00:00:00:01 timeout 90s }");
    expect(text).toContain("ether saddr @isolated drop");
  });
});

describe("app rules", () => {
  test("block an app by every name it shows, on that network only", () => {
    const lines = appRules(policy({ networks: { port2: { mode: "block", apps: ["netflix"], sites: [] } } }), networks).trim().split("\n");
    expect(lines.filter((l) => l.startsWith("drop")).map((l) => l.split(" ").slice(0, 3).join(" "))).toEqual(
      ["tls", "quic", "http", "dns"].map((p) => `drop ${p} 10.10.20.0/24`));
    expect(lines[0]).toContain("netflix\\.com");
    expect(lines[0]).toContain("metadata:app netflix, net port2;");
  });
  test("a site covers its subdomains but not look-alikes", () => {
    const line = appRules(policy({ networks: { port2: { mode: "block", apps: [], sites: ["example.com"] } } }), networks).split("\n")[0];
    const re = new RegExp(/pcre:"\/(.*)\/i"/.exec(line)![1], "i");
    for (const yes of ["example.com", "www.Example.com"]) expect(re.test(yes), yes).toBe(true);
    for (const no of ["badexample.com", "example.com.evil.net", "examplexcom"]) expect(re.test(no), no).toBe(false);
  });
  test("allow-only drops every other name, and connections that hide theirs", () => {
    const text = appRules(policy({ networks: { port2: { mode: "allow", apps: ["netflix"], sites: [] } } }), networks);
    expect(text).toMatch(/drop tls 10\.10\.20\.0\/24 .*tls\.sni; pcre:!/);
    expect(text).toMatch(/alert tls any any -> any any .*tls\.sni; bsize:>0; flowbits:set,hotel\.named; noalert;/);
    expect(text).toMatch(/drop tls:client_hello_done 10\.10\.20\.0\/24 any .*flowbits:isnotset,hotel\.named;/);
    expect(text).toContain("captive\\.apple\\.com");
  });
  test("long UDP flows are handed back to the kernel, like encrypted TCP", () => {
    const text = appRules(policy({ threats: "block" }), networks);
    expect(text).toMatch(/^alert quic .*flow\.pkts:either,>20; bypass; noalert;/m);
    expect(text).toMatch(/^alert udp .*flow\.pkts:either,>800; bypass; noalert;/m);
  });
  test("with app rules alone, long TCP flows are handed back too; threat checks read them to the engine's own limit", () => {
    const apps = { networks: { port2: { mode: "block" as const, apps: ["netflix"], sites: [] } } };
    expect(appRules(policy(apps), networks)).toMatch(/^alert tcp .*flow\.pkts:either,>800; bypass;/m);
    expect(appRules(policy({ ...apps, threats: "watch" }), networks)).not.toMatch(/^alert tcp .*bypass/m);
  });
  test("an allow-only network never hands back a QUIC flow that has not shown its name", () => {
    const text = appRules(policy({ networks: { port5: { mode: "allow", apps: ["youtube"], sites: [] } } }), networks);
    expect(text).toMatch(/^alert quic .*flowbits:isset,hotel\.named; flow\.pkts:either,>20; bypass;/m);
  });
  test("an app keeps its rule number whatever else is blocked, so the engine's report limit stays with it", () => {
    const sid = (apps: string[]) => /app tiktok, .*sid:(\d+)/.exec(appRules(policy({ networks: { port2: { mode: "block", apps, sites: [] } } }), networks))![1];
    expect(sid(["tiktok"])).toBe(sid(["netflix", "tiktok"]));
  });
  test("a removed network is ignored, and every rule has its own number", () => {
    const text = appRules(policy({ networks: {
      gone: { mode: "block", apps: ["netflix"], sites: [] },
      port2: { mode: "block", apps: ["netflix", "wireguard"], sites: Array.from({ length: 300 }, (_, i) => `site-${i}.example.com`) },
      port5: { mode: "allow", apps: ["youtube"], sites: ["example.com"] } } }), networks);
    expect(text).not.toContain("net gone");
    const sids = [...text.matchAll(/sid:(\d+);/g)].map((m) => m[1]);
    expect(new Set(sids).size).toBe(sids.length);
    for (const line of text.split("\n")) expect(line.length).toBeLessThan(8000);
  });
});

const rule = (sid: number, severity: string, confidence: string, extra = "") =>
  `alert tcp $HOME_NET any -> $EXTERNAL_NET any (msg:"ET MALWARE T${sid}"; ${extra}classtype:trojan-activity; sid:${sid}; rev:1; metadata:confidence ${confidence}, signature_severity ${severity};)`;

describe("threat rules", () => {
  test("watch mode never drops; block mode drops only high confidence", () => {
    const source = [rule(2000001, "Major", "High"), rule(2000002, "Critical", "Medium"), rule(2000003, "Informational", "High"), "#" + rule(2000004, "Major", "High")].join("\n");
    expect(threatRules(source, "watch", []).text).not.toContain("drop ");
    const { text, count } = threatRules(source, "block", []);
    expect(count).toBe(2);
    expect(text).toContain('drop tcp $HOME_NET any -> $EXTERNAL_NET any (msg:"ET MALWARE T2000001"');
    expect(text).toContain('alert tcp $HOME_NET any -> $EXTERNAL_NET any (msg:"ET MALWARE T2000002"');
  });
  test("leaves out other licences, ignored rules and rules that write files or run scripts", () => {
    const source = [rule(2800001, "Major", "High"), rule(2000005, "Major", "High"),
      rule(2000006, "Major", "High", "filestore; "), rule(2000007, "Major", "High", "lua:x.lua; "), rule(2000008, "Major", "High", "dataset:set,a,type string; ")].join("\n");
    expect(threatRules(source, "block", [2000005]).count).toBe(0);
  });
  test("keeps a quiet first step that another rule needs", () => {
    const source = [rule(2000010, "Informational", "High", "flowbits:set,ET.step; "), rule(2000011, "Major", "High", "flowbits:isset,ET.step; "),
      rule(2000012, "Informational", "High", "flowbits:set,ET.other; ")].join("\n");
    const { text, count } = threatRules(source, "block", []);
    expect(count).toBe(1);
    expect(text).toMatch(/alert tcp .*sid:2000010;.*noalert;\)/);
    expect(text).not.toContain("2000012");
  });
});

describe("engine settings", () => {
  test("cover the hotel's networks and send only alerts and counters", () => {
    const text = engineConfig(networks, DEFAULT_POLICY);
    expect(text).toContain('HOME_NET: "[10.10.20.0/24,10.30.0.0/24,10.10.40.0/24]"');
    expect(text).toContain("fail-open: yes");
    expect(text).toMatch(/action-order:\n  - pass\n  - alert\n  - drop/);
    for (const log of ["- http", "- dns", "- tls", "- flow", "payload: yes", "- fileinfo"]) expect(text).not.toContain(log);
    expect(engineConfig(networks, policy({ onFailure: "stop" }))).toContain("fail-open: no");
  });
});
