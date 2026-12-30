import { describe, expect, test } from "vitest";
import { parseList } from "../src/lists.js";
import { appOf, LIBRARY } from "../src/catalog.js";
import { appRules, listFiles } from "../src/apps.js";
import { DEFAULT_POLICY, policySchema, standardSchema, withStandard } from "../src/policy.js";
import { nftRuleset } from "../src/nft.js";
import type { Network } from "../src/networks.js";

const nets: Network[] = [{ id: "port2", role: "HOTSPOT", subnet: "10.10.20.0/24" }, { id: "port5", role: "CORPORATE", subnet: "10.10.40.0/24" }];
const guests = (change: object) => policySchema.parse({ networks: { port2: { mode: "block", apps: [], sites: [], ...change } } });

describe("web categories", () => {
  test("block every name in the category by the engine's own table, on that network only", () => {
    const rules = appRules(guests({ categories: ["adult"] }), nets).split("\n").filter((l) => l.startsWith("drop"));
    // The whole name, and the part someone registered, for each way a connection shows its name.
    expect(rules).toHaveLength(8);
    expect(rules.every((l) => l.includes("10.10.20.0/24 any") && l.includes("dataset:isset,web-adult,type string,load web-adult.lst") && l.includes("metadata:app in-adult, net port2;"))).toBe(true);
    expect(new Set(rules.map((l) => /sid:(\d+)/.exec(l)![1])).size).toBe(8);
  });
  test("a website on the exceptions still opens", () => {
    const rules = appRules(guests({ categories: ["social"], apps: ["netflix"], except: ["linkedin.com"] }), nets).split("\n").filter((l) => l.startsWith("drop"));
    expect(rules.every((l) => l.includes("pcre:!") && l.includes("linkedin\\.com"))).toBe(true);
  });
  test("the files hold names the way the engine reads them, and only for categories in use", () => {
    const files = listFiles(guests({ categories: ["social"] }), []);
    expect(Object.keys(files)).toEqual(["web-social.lst"]);
    expect(files["web-social.lst"].split("\n").map((l) => Buffer.from(l, "base64").toString())).toContain("facebook.com");
  });
  test("the longer list of apps can be blocked too, and rule numbers never meet", () => {
    const every = policySchema.parse({ networks: Object.fromEntries(nets.map((n) => [n.id, { mode: "block", apps: LIBRARY.map((a) => a.id), sites: ["a.com"], categories: ["adult", "ads", "games"] }])), traffic: true, threats: "block" });
    const sids = appRules(every, nets).match(/sid:\d+/g)!;
    expect(LIBRARY.length).toBeGreaterThan(500);
    expect(new Set(sids).size).toBe(sids.length);
  });
  test("an unknown category is refused from staff and skipped from head office", () => {
    expect(policySchema.safeParse({ networks: { port2: { mode: "block", apps: [], sites: [], categories: ["nope"] } } }).success).toBe(false);
    const p = withStandard(DEFAULT_POLICY, standardSchema.parse({ guests: { categories: ["adult", "later"] } }), nets);
    expect(p.networks.port2).toMatchObject({ mode: "block", categories: ["adult"] });
    expect(p.networks.port5).toBeUndefined();
  });
  test("no category would cut off the services every device needs", () => {
    const files = listFiles(guests({ categories: ["adult", "ads", "vpn", "doh", "torrents", "ddns", "shorteners"] }), []);
    const names = new Set(Object.values(files).flatMap((f) => f.split("\n").map((l) => Buffer.from(l, "base64").toString())));
    for (const n of ["google.com", "gstatic.com", "googleapis.com", "apple.com", "icloud.com", "microsoft.com", "windowsupdate.com", "amazonaws.com", "cloudflare.com", "akamaiedge.net", "cloudfront.net", "netflix.com"]) expect(names.has(n), n).toBe(false);
  });
  test("the app of a name", () => { expect([appOf("www.netflix.com"), appOf("app.slack.com"), appOf("notslack.com")]).toEqual(["netflix", "slack", undefined]); });
});

describe("lists from other providers", () => {
  test("reads plain names, hosts files, web addresses, addresses, ranges and comments", () => {
    const list = parseList("# comment\n0.0.0.0 Bad.Example.com\nhttps://evil.example.net/path?x=1\n||ads.example.org^\n203.0.114.9 ; note\n198.18.5.0/24\n203.0.115.4-203.0.115.9\nnot a name\n\nplain.example\n");
    expect(list.names).toEqual(["bad.example.com", "evil.example.net", "ads.example.org", "plain.example"]);
    expect(list.addresses).toEqual(["203.0.114.9", "198.18.5.0/24", "203.0.115.4-203.0.115.9"]);
    expect(list.skipped).toBe(1);
  });
  test("never blocks hotel networks, huge ranges or the internet check", () => {
    const list = parseList("10.10.20.1\n192.168.0.0/16\n127.0.0.1\n0.0.0.0/0\n8.0.0.0/7\n9.255.255.0-11.0.0.1\n1.1.1.1\ncaptive.apple.com\napple.com\nlocalhost\n");
    expect(list.addresses).toEqual(["1.1.1.1"]); expect(list.names).toEqual([]);
  });
  const lists = [{ id: "l1", name: "Mine", url: "https://lists.example/a.txt", action: "block" as const }, { id: "l2", name: "Other", url: "https://lists.example/b.txt", action: "watch" as const }];
  test("names are checked on every network", () => {
    const rules = appRules({ ...DEFAULT_POLICY, lists }, nets, { l1: { names: ["bad.example"], addresses: [] }, l2: { names: ["odd.example"], addresses: [] } }).split("\n").filter((l) => l.includes("list "));
    expect(rules.filter((l) => l.startsWith("drop")).every((l) => l.includes("list-l1") && l.includes("$HOME_NET"))).toBe(true);
    expect(rules.filter((l) => l.startsWith("alert")).every((l) => l.includes("list-l2"))).toBe(true);
    expect(rules).toHaveLength(16);
  });
  test("addresses are stopped by the firewall itself, and the device is remembered", () => {
    const text = nftRuleset({ networks: nets, wans: ["port1"], queues: 2, policy: { ...DEFAULT_POLICY, lists }, isolated: [], listed: { block: ["203.0.114.9"], watch: ["203.0.115.0/24"] } });
    expect(text).toContain("elements = { 203.0.114.9 }");
    expect(text).toMatch(/iifname { "port2", "port5" } ip daddr @listed_block update @listed_hits { ether saddr \. ip saddr \. ip daddr \. th dport } drop/);
    expect(text).toMatch(/ip daddr @listed_watch update @listed_hits { [^}]+ }\n/);
    expect(text).toContain('iifname { "port1" } ct state new ip saddr @listed_block counter name listed_in drop');
  });
  test("only secure public addresses, and ten lists at most", () => {
    const ok = (url: string) => policySchema.safeParse({ lists: [{ ...lists[0], url }] }).success;
    expect(ok("https://lists.example/a.txt")).toBe(true);
    for (const url of ["http://lists.example/a.txt", "https://user:pw@lists.example/a", "file:///etc/passwd", "https://10.0.0.1/a", "https://localhost/a"]) expect(ok(url), url).toBe(false);
    expect(policySchema.safeParse({ lists: Array.from({ length: 11 }, (_, i) => ({ ...lists[0], id: "x" + i })) }).success).toBe(false);
    expect(policySchema.safeParse({ lists: [lists[0], lists[0]] }).success).toBe(false);
  });
});

describe("flood protection", () => {
  const table = (flood: object) => nftRuleset({ networks: nets, wans: ["port1"], queues: 2, policy: policySchema.parse({ flood }), isolated: [] });
  test("is off until chosen, and then needs no engine", () => {
    expect(table({})).not.toContain("flood");
    const text = table({ mode: "block", device: 200, visitor: 40 });
    expect(text).toMatch(/iifname { "port2", "port5" } meta nfproto ipv4 ct state new update @device_rate { ether saddr limit rate over 200\/second burst 400 packets } update @flood_hits { [^}]+ } drop/);
    expect(text).toMatch(/iifname { "port1" } ct state new update @visitor_rate { ip saddr limit rate over 40\/second burst 80 packets } counter name flood_in drop/);
    expect(text).toContain("counter name odd_packets drop");
    expect(text).not.toContain("queue");
  });
  test("report only stops nothing", () => { expect(table({ mode: "watch" }).split("chain flood")[1].split("}\n  chain")[0]).not.toMatch(/ drop$/m); });
});
