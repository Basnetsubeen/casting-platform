import { describe, expect, test } from "vitest";
import { networksOf } from "../src/networks.js";
import { nftRuleset } from "../src/nft.js";
import { appRules } from "../src/apps.js";
import { fileRules } from "../src/files.js";
import { signaturesOf, threatRules } from "../src/threats.js";
import { Traffic, trafficState } from "../src/traffic.js";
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
      { id: "vlan30", role: "VLAN_TRUNK", subnet: "10.30.0.0/24", otherDhcp: true },
      { id: "port5", role: "CORPORATE", subnet: "10.10.40.0/24", otherDhcp: true },
    ]);
  });
  test("older plans without tags use the VLAN number", () => {
    expect(networksOf([{ role: "VLAN_TRUNK", interfaceName: "port3", vlanIds: [31] }]).networks)
      .toEqual([{ id: "vlan31", role: "VLAN_TRUNK", subnet: "10.10.31.0/24", otherDhcp: true }]);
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
  const input = { networks, wans, queues: 2, isolated: [] as { mac: string; seconds: number | null }[] };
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
  test("follows what a firewall policy asks for its own connections", () => {
    const text = nftRuleset({ ...input, policy: policy({ threats: "watch", networks: { port2: { mode: "allow", apps: ["netflix"], sites: [] } } }) }), chain = text.slice(text.indexOf("chain inspect {"));
    // Trusted first, or an allow list would still stop it. Asked for last, after everything already finished with.
    expect(chain.indexOf("ct mark and 0x10000000 != 0 accept")).toBeLessThan(chain.indexOf("drop"));
    expect(chain.indexOf("ct mark and 0x08000000 != 0 queue flags bypass to 0-1")).toBeGreaterThan(chain.indexOf("ct mark and 0x80000000 != 0 accept"));
    expect(engineConfig(networks, policy({ threats: "watch" }))).toContain('EXTERNAL_NET: "!$HOME_NET"');
    expect(engineConfig(networks, policy({ threats: "watch" }), undefined, undefined, true)).toContain('EXTERNAL_NET: "any"');
  });
  test("stops traffic when the engine is down only if the hotel chose that", () => {
    expect(nftRuleset({ ...input, policy: policy({ threats: "block", onFailure: "stop" }) })).not.toContain("bypass");
  });
  test("an allow-only network can reach web ports, name lookups and time only", () => {
    const text = nftRuleset({ ...input, policy: policy({ networks: { port2: { mode: "allow", apps: ["netflix"], sites: [] } } }) });
    expect(text).toContain('iifname "port2" oifname { "port1" } tcp dport != { 53, 80, 443 } drop');
    expect(text).toContain('iifname "port2" oifname { "port1" } udp dport != { 53, 123, 443 } drop');
    expect(text).toContain('iifname "port2" oifname { "port1" } meta l4proto != { tcp, udp, icmp, icmpv6 } drop');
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

const same = { ignored: [], categories: {}, signatures: {} };
describe("threat rules", () => {
  test("a category or a single signature can be treated differently, and the signature wins", () => {
    const phish = rule(2000021, "Major", "Medium").replace("MALWARE", "PHISHING"), quiet = rule(2000022, "Informational", "Low"), bad = rule(2000020, "Major", "High");
    const source = [bad, phish, quiet].join("\n"), of = (changes: object) => threatRules(source, "block", { ...same, ...changes }).text.split("\n").filter((l) => /sid/.test(l)).map((l) => l.split(" ")[0] + /sid:(\d+)/.exec(l)![1].slice(-2));
    expect(of({})).toEqual(["drop20", "alert21"]);
    expect(of({ categories: { phishing: "block", malware: "off" } })).toEqual(["drop21"]);
    expect(of({ categories: { malware: "off" }, signatures: { 2000020: "watch", 2000022: "block" } })).toEqual(["alert20", "alert21", "drop22"]);
    expect(of({ signatures: { 2000020: "block" }, ignored: [2000020] })).toEqual(["alert21"]);
  });
  test("the list staff search shows every usable signature with its group and CVE", () => {
    const source = [rule(2000023, "Major", "High", "reference:cve,2021-44228; ").replace("ET MALWARE T2000023", 'ET EXPLOIT Log4j \\"jndi\\"'), rule(2000024, "Informational", "Low"), "#" + rule(2000025, "Major", "High")].join("\n");
    expect(signaturesOf(source)).toMatchObject([{ sid: 2000023, title: 'ET EXPLOIT Log4j "jndi"', category: "exploits", cve: "CVE-2021-44228" }, { sid: 2000024, category: "malware", cve: null }]);
  });
  test("watch mode never drops; block mode drops only high confidence", () => {
    const source = [rule(2000001, "Major", "High"), rule(2000002, "Critical", "Medium"), rule(2000003, "Informational", "High"), "#" + rule(2000004, "Major", "High")].join("\n");
    expect(threatRules(source, "watch", same).text).not.toContain("drop ");
    const { text, count } = threatRules(source, "block", same);
    expect(count).toBe(2);
    expect(text).toContain('drop tcp $HOME_NET any -> $EXTERNAL_NET any (msg:"ET MALWARE T2000001"');
    expect(text).toContain('alert tcp $HOME_NET any -> $EXTERNAL_NET any (msg:"ET MALWARE T2000002"');
  });
  test("leaves out other licences, ignored rules and rules that write files or run scripts", () => {
    const source = [rule(2800001, "Major", "High"), rule(2000005, "Major", "High"),
      rule(2000006, "Major", "High", "filestore; "), rule(2000007, "Major", "High", "lua:x.lua; "), rule(2000008, "Major", "High", "dataset:set,a,type string; ")].join("\n");
    expect(threatRules(source, "block", { ...same, ignored: [2000005] }).count).toBe(0);
  });
  test("keeps a quiet first step that another rule needs", () => {
    const source = [rule(2000010, "Informational", "High", "flowbits:set,ET.step; "), rule(2000011, "Major", "High", "flowbits:isset,ET.step; "),
      rule(2000012, "Informational", "High", "flowbits:set,ET.other; ")].join("\n");
    const { text, count } = threatRules(source, "block", same);
    expect(count).toBe(1);
    expect(text).toMatch(/alert tcp .*sid:2000010;.*noalert;\)/);
    expect(text).not.toContain("2000012");
  });
});

describe("file control", () => {
  const files = policy({ files: { port5: ["programs", "scripts"], gone: ["programs"] } });
  test("stops chosen types on that network only, on the way in", () => {
    const text = fileRules(files, networks), lines = text.trim().split("\n");
    expect(lines.every((l) => l.includes("-> 10.10.40.0/24 any") && l.includes("to_client"))).toBe(true);
    expect(text).toContain('content:"MZ"; startswith; content:"PE|00 00|"; within:1024;');
    const names = new RegExp(/file\.name; pcre:"\/(.*?)\/i"/.exec(text)![1], "i");
    expect(["setup.EXE", "/a/tool.msi?x=1"].every((n) => names.test(n))).toBe(true);
    expect(["exercise.html", "report.exe.pdf", "example.com/"].some((n) => names.test(n))).toBe(false);
    const sids = [...text.matchAll(/sid:(\d+)/g)].map((m) => m[1]);
    expect(new Set(sids).size).toBe(sids.length);
  });
});

describe("traffic", () => {
  const line = (proto: string, src: string, dst: string, sport: number, dport: number, up: number, down: number) =>
    `ipv4     2 ${proto}      6 431999 ESTABLISHED src=${src} dst=${dst} sport=${sport} dport=${dport} packets=5 bytes=${up} src=${dst} dst=198.51.100.1 sport=${dport} dport=${sport} packets=9 bytes=${down} [ASSURED] mark=0 use=1`;
  test("counts growth once, by app, and lists only the hotel's own devices", async () => {
    let table: string[] = [], now = 1_800_000_000_000;
    const traffic = new Traffic({ run: async () => ({ code: 0, stdout: Buffer.from(table.join("\n")), stderr: "", timedOut: false, missing: false }) }, () => now);
    const state = trafficState.parse(undefined);
    const look = async (...rows: string[]) => { table = rows; await traffic.sample(state, networks); now += 30_000; };
    await look(line("tcp", "10.10.40.7", "203.0.113.5", 5000, 443, 1000, 9_000_000));
    traffic.name("10.10.40.7", 5001, "203.0.113.6", 443, "TCP", "youtube");
    await look(line("tcp", "10.10.40.7", "203.0.113.5", 5000, 443, 2000, 9_750_000), line("tcp", "10.10.40.7", "203.0.113.6", 5001, 443, 0, 3_000_000), line("udp", "10.10.20.9", "203.0.113.6", 6000, 443, 0, 7_500_000),
      line("tcp", "10.10.40.1", "203.0.113.5", 7000, 443, 0, 5_000_000), line("tcp", "10.10.40.7", "10.30.0.4", 7001, 443, 0, 5_000_000), "icmp nonsense");
    const seen = traffic.view(state);
    expect(seen.apps).toEqual([{ network: "port2", app: "web", down: 7_500_000, up: 0 }, { network: "port5", app: "youtube", down: 3_000_000, up: 0 }, { network: "port5", app: "web", down: 750_000, up: 1000 }]);
    expect(seen.networks).toContainEqual({ id: "port5", devices: 1, connections: 2, down: 1, up: 0 });
    expect(seen.devices).toEqual([{ ip: "10.10.40.7", network: "port5", down: 1, up: 0, connections: 2, apps: ["web", "youtube"] }]);
    expect(JSON.stringify([seen, state])).not.toContain("10.10.20.9");
  });
  test("a connection that ends between two looks is still counted, and only once", async () => {
    let table: string[] = [], now = 1_800_000_000_000;
    const traffic = new Traffic({ run: async () => ({ code: 0, stdout: Buffer.from(table.join("\n")), stderr: "", timedOut: false, missing: false }) }, () => now), state = trafficState.parse(undefined);
    const long = (down: number) => line("tcp", "10.10.40.7", "203.0.113.5", 5000, 443, 0, down);
    await traffic.sample(state, networks); now += 30_000;
    table = [long(1000)]; await traffic.sample(state, networks); now += 30_000;
    traffic.ended(" [DESTROY] " + long(1500), state, networks);
    traffic.ended(" [DESTROY] " + line("tcp", "10.10.20.9", "203.0.113.5", 5001, 443, 10, 3_750_000), state, networks);
    table = []; await traffic.sample(state, networks);
    const seen = traffic.view(state);
    expect(seen.apps).toEqual([{ network: "port2", app: "web", down: 3_750_000, up: 10 }, { network: "port5", app: "web", down: 1500, up: 0 }]);
    expect(seen.networks[0]).toMatchObject({ id: "port2", down: 1 });
  });
  test("keeps each hour by app, country and device, and never a guest's device", async () => {
    let table: string[] = [], now = Math.floor(1_800_000_000_000 / 3_600_000) * 3_600_000;
    const hour = now, traffic = new Traffic({ run: async () => ({ code: 0, stdout: Buffer.from(table.join("\n")), stderr: "", timedOut: false, missing: false }) }, () => now, (ip) => (ip === "203.0.113.5" ? "NL" : "")), state = trafficState.parse(undefined);
    const look = async (...rows: string[]) => { table = rows; await traffic.sample(state, networks); now += 30_000; };
    await look();
    await look(line("tcp", "10.10.40.7", "203.0.113.5", 5000, 443, 10, 1000), line("tcp", "10.10.20.9", "203.0.113.5", 5001, 443, 5, 500), line("tcp", "10.10.20.8", "203.0.113.5", 5002, 443, 5, 500));
    await look(line("tcp", "10.10.40.7", "203.0.113.5", 5000, 443, 20, 3000));
    now += 3_600_000; await look(line("tcp", "10.10.40.7", "203.0.113.6", 5003, 443, 0, 7));
    // [hour, network, app, country, device, down, up, new connections]
    expect(traffic.hours(state)).toEqual([[hour, "port5", "web", "NL", "10.10.40.7", 3000, 20, 1], [hour, "port2", "web", "NL", "", 1000, 10, 2], [hour + 3_600_000, "port5", "web", "", "10.10.40.7", 7, 0, 1]]);
    expect(traffic.hours(state, hour + 3_600_000)).toHaveLength(1);
    now += 9 * 3_600_000; await look();
    expect(traffic.hours(state)).toEqual([]);
  });
  test("a broken reading says so and keeps the last totals", async () => {
    const traffic = new Traffic({ run: async () => ({ code: 1, stdout: Buffer.from(""), stderr: "", timedOut: false, missing: true }) }, Date.now);
    await traffic.sample(trafficState.parse(undefined), networks);
    expect(traffic.view(trafficState.parse(undefined))).toMatchObject({ measured: null, error: expect.stringMatching(/could not/) });
  });
  test("naming apps never blocks anything", () => {
    const rules = appRules(policy({ traffic: true }), networks).trim().split("\n");
    expect(rules.filter((l) => l.includes("App seen")).length).toBeGreaterThan(100);
    expect(rules.some((l) => l.startsWith("drop"))).toBe(false);
  });
});

describe("engine settings", () => {
  test("full depth reads every byte it can and hands nothing readable back early", () => {
    const text = engineConfig(networks, policy({ depth: "full" }));
    expect(text).toContain("depth: 0"); expect(text).toContain("bypass: no");
    expect(appRules(policy({ depth: "full", threats: "block" }), networks)).not.toMatch(/alert (udp|tcp) .*Offload/);
  });
  test("cover the hotel's networks and send only alerts and counters", () => {
    const text = engineConfig(networks, DEFAULT_POLICY);
    expect(text).toContain('HOME_NET: "[10.10.20.0/24,10.30.0.0/24,10.10.40.0/24]"');
    expect(text).toContain("fail-open: yes");
    expect(text).toMatch(/action-order:\n  - pass\n  - alert\n  - drop/);
    for (const log of ["- http", "- dns", "- tls", "- flow", "payload: yes", "- fileinfo"]) expect(text).not.toContain(log);
    expect(engineConfig(networks, policy({ onFailure: "stop" }))).toContain("fail-open: no");
  });
});
