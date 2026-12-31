import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Inspector } from "../src/inspector.js";
import type { PortEntry } from "../src/networks.js";
import { buildApp } from "../src/app.js";

const threat = (sid: number) => `alert tcp $HOME_NET any -> $EXTERNAL_NET any (msg:"ET MALWARE T${sid}"; sid:${sid}; rev:1; metadata:confidence High, signature_severity Major;)`;
const feed = (n: number) => Array.from({ length: n }, (_, i) => threat(2_000_001 + i)).join("\n");
const blockNetflix = { networks: { port2: { mode: "block", apps: ["netflix"], sites: [] } } };

let lists: Record<string, string> = {}, hits = "", counters = "", google: string[] = [], registry: string[] = [];
let dir: string, calls: string[], fail: RegExp | null, ports: PortEntry[], now: number, rules: string, downloads: number, up: Set<string>, inspector: Inspector;
const OWN = "02:00:00:00:00:01";
const make = () => new Inspector({
  run: async (cmd, args) => {
    const line = [cmd, ...args].join(" ");
    calls.push(line);
    const code = fail?.test(line) || (line.includes("is-active") && !args.slice(2).every((u) => up.has(u))) ? 1 : 0;
    if (!code && cmd === "systemctl") for (const unit of args.slice(1)) /^(re)?start$/.test(args[0]) ? up.add(unit) : args[0] === "stop" && up.delete(unit);
    const wanted = cmd === "nft" && line.includes(" list set ") ? lists[args.at(-1)!] : undefined;
    const stdout = wanted ?? (hits && line.includes("decoy_hits") && line.includes("list") ? hits : counters && line.includes("reset counters") ? counters : cmd === "ip" ? '[{"dev":"port5","dst":"10.10.20.50","lladdr":"02:00:00:00:00:50"}]' : cmd === "tar" ? rules : "");
    return { code, stdout: Buffer.from(stdout), stderr: code ? "E: bad rule" : "", timedOut: false, missing: false };
  },
}, async () => ports, { stateDir: dir, now: () => now, download: async () => { downloads++; return Buffer.from("archive"); }, own: () => [OWN], cpus: 4,
  leastBlocks: 2, registry: async () => (async function* () { if (!registry.length) throw Error("offline"); yield* registry; })(), resolve: async () => google });
const ran = (what: string) => calls.filter((c) => c.includes(what)).length;
const firewall = () => readFileSync(path.join(dir, "security.nft"), "utf8");
const stats = (reload = "first") => JSON.stringify({ event_type: "stats", stats: { decoder: { pkts: 10, bytes: 1000 }, ips: { blocked: 1 }, detect: { engines: [{ last_reload: reload, rules_loaded: 5, rules_failed: 0 }] } } });
const alert = (over: object = {}, inner: object = {}) => JSON.stringify({ event_type: "alert", src_ip: "10.10.20.50", dest_ip: "203.0.113.7", dest_port: 443, proto: "TCP", ...over,
  alert: { action: "blocked", signature_id: 2_000_001, signature: "ET MALWARE T", category: "A Network Trojan was detected", metadata: { signature_severity: ["Major"], confidence: ["High"] }, ...inner } });

beforeEach(async () => {
  hits = counters = ""; google = ["216.239.38.120"]; registry = ["2|nro|header", "ripencc|XA|ipv4|203.0.113.0|128|20200101|allocated|x", "ripencc|XA|ipv4|203.0.113.128|128|20200101|assigned|x", "apnic|XB|ipv4|198.51.100.0|256|20200101|assigned|x", "iana|ZZ|ipv4|0.0.0.0|256|20200101|reserved|x"];
  dir = mkdtempSync(path.join(tmpdir(), "sec-")); calls = []; fail = null; now = 1_800_000_000_000; rules = feed(6000); downloads = 0; up = new Set();
  ports = [{ role: "WAN", interfaceName: "port1" }, { role: "HOTSPOT", interfaceName: "port2", subnet: "10.10.20.0/24" }];
  inspector = make();
  await inspector.start();
});

describe("applying a policy", () => {
  test("does nothing to traffic until staff turn something on", () => {
    expect(inspector.status().state).toBe("off");
    expect(firewall()).not.toContain("queue");
    expect(ran("start security-engine")).toBe(0);
  });
  test("tests the rules, starts the engine, then sends it traffic", async () => {
    await inspector.setPolicy(blockNetflix); await inspector.idle();
    const order = ["suricata -T", "restart security-engine", "nft -f"].map((c) => calls.findLastIndex((l) => l.includes(c)));
    expect(order.every((n) => n >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(firewall()).toContain("queue flags bypass to 0-1");
  });
  test("a change of apps reloads without dropping the engine", async () => {
    await inspector.setPolicy(blockNetflix); await inspector.idle(); calls = [];
    await inspector.setPolicy({ networks: { port2: { mode: "block", apps: ["tiktok"], sites: [] } } }); await inspector.idle();
    expect([ran("restart security-engine"), ran("reload security-engine")]).toEqual([0, 1]);
  });
  test("a change isn't done until the engine says it uses the new rules", async () => {
    await inspector.setPolicy(blockNetflix); await inspector.idle(); await inspector.onEvent(stats());
    await inspector.setPolicy({ networks: { port2: { mode: "block", apps: ["tiktok"], sites: [] } } }); await inspector.idle();
    await inspector.onEvent(stats());
    expect(inspector.status().applying).toBe(true);
    await inspector.onEvent(stats("second"));
    expect(inspector.status()).toMatchObject({ applying: false, error: null });
    await inspector.setPolicy(blockNetflix); await inspector.idle();
    now += 120_000; await inspector.onEvent(stats("second"));
    expect(inspector.status()).toMatchObject({ applying: false, error: expect.stringMatching(/new rules/) });
  });
  test("retries a missing rule reload once and waits for a fresh clean engine report", async () => {
    await inspector.setPolicy(blockNetflix); await inspector.idle(); await inspector.onEvent(stats());
    await inspector.setPolicy({ networks: { port2: { mode: "block", apps: ["tiktok"], sites: [] } } });
    await inspector.idle();
    calls = [];
    for (let i=0;i<3;i++) {
      now += 100_000;
      await inspector.onEvent(stats());
      await inspector.tick();
      expect(inspector.status().reloadUnconfirmed).toBe(true);
    }
    expect([ran("restart security-engine"), ran("reload security-engine")]).toEqual([0,1]);
    await inspector.onEvent(stats("next").replace('"rules_failed":0', '"rules_failed":1'));
    expect(inspector.status().reloadUnconfirmed).toBe(true);
    await inspector.onEvent(stats("next"));
    expect(inspector.status()).toMatchObject({reloadUnconfirmed:false, error:null});
  });
  test("rules the engine rejects never replace the working ones", async () => {
    await inspector.setPolicy(blockNetflix); await inspector.idle();
    const live = path.join(dir, "engine/apps.rules"), before = readFileSync(live, "utf8");
    fail = /suricata -T/; calls = [];
    await inspector.setPolicy({ networks: { port2: { mode: "block", apps: ["tiktok"], sites: [] } } }); await inspector.idle();
    expect(readFileSync(live, "utf8")).toBe(before);
    expect(ran("security-engine")).toBe(0);
    expect(inspector.status().error).toMatch(/kept/);
  });
  test("head office's rules apply without touching the hotel's own, and come off again", async () => {
    await inspector.setPolicy(blockNetflix); await inspector.idle();
    await inspector.setStandard({ guests: { apps: ["tiktok"] } }); await inspector.idle();
    const live = () => readFileSync(path.join(dir, "engine/apps.rules"), "utf8");
    expect(live()).toContain("tiktok\\.com"); expect(live()).toContain("netflix\\.com");
    expect(inspector.status()).toMatchObject({ policy: { networks: { port2: { apps: ["netflix"] } } }, standard: { guests: { apps: ["tiktok"] } } });
    // Kept across a restart, and sending the same thing again does nothing.
    inspector = make(); await inspector.start(); calls = [];
    await inspector.setStandard({ guests: { apps: ["tiktok"] } }); await inspector.idle();
    expect(ran("security-engine")).toBe(0);
    await inspector.setStandard({}); await inspector.idle();
    expect(live()).not.toContain("tiktok\\.com");
    expect(live()).toContain("netflix\\.com");
  });
  test("turning everything off frees traffic before stopping the engine", async () => {
    await inspector.setPolicy(blockNetflix); await inspector.idle(); calls = [];
    await inspector.setPolicy({}); await inspector.idle();
    expect(calls.findIndex((c) => c.startsWith("nft -f"))).toBeLessThan(calls.findIndex((c) => c.includes("stop security-engine")));
    expect(inspector.status().state).toBe("off");
  });
  test("survives a restart, and follows the gateway's own port changes", async () => {
    await inspector.setPolicy(blockNetflix); await inspector.idle();
    inspector = make(); await inspector.start(); await inspector.idle();
    expect(inspector.status().policy.networks.port2.apps).toEqual(["netflix"]);
    ports[1].subnet = "10.99.0.0/24";
    await inspector.tick();
    expect(readFileSync(path.join(dir, "engine/apps.rules"), "utf8")).toContain("10.99.0.0/24");
  });
  test("puts its firewall table back if something removed it", async () => {
    calls = []; fail = /nft list table/;
    await inspector.tick();
    expect(calls.filter((c) => /nft -f .*security\.nft/.test(c))).toHaveLength(1);
  });
});

describe("health", () => {
  test("only the engine's own reports count as running", async () => {
    await inspector.setPolicy(blockNetflix); await inspector.idle();
    expect(inspector.status().state).toBe("starting");
    await inspector.onEvent(stats());
    expect(inspector.status().state).toBe("running");
    now += 60_000;
    expect(inspector.status().state).toBe("down");
  });
  test("restarting this service leaves a healthy engine alone", async () => {
    await inspector.setPolicy(blockNetflix); await inspector.idle(); await inspector.onEvent(stats());
    const before = ran("restart security-engine");
    const next = make();
    await next.start();
    expect(ran("restart security-engine")).toBe(before);
    expect(next.status().state).toBe("starting");
    await next.onEvent(stats());
    expect(next.status().state).toBe("running");
  });
  test("an engine systemd gave up on is tried again, ten minutes apart", async () => {
    await inspector.setPolicy(blockNetflix); await inspector.idle(); await inspector.onEvent(stats());
    up = new Set(); inspector.engineGone(); calls = [];
    await inspector.tick();
    expect(ran("restart security-engine")).toBe(0);
    fail = /restart security-engine/;
    for (let minute = 0; minute < 24; minute++) { now += 60_000; await inspector.tick(); }
    expect(ran("restart security-engine")).toBe(3);
  });
  test("staff can switch it off and on as often as they like", async () => {
    await inspector.setPolicy(blockNetflix); await inspector.idle();
    const order = ["reset-failed security-engine", "restart security-engine"].map((c) => calls.findIndex((l) => l.includes(c)));
    expect(order[0]).toBeGreaterThanOrEqual(0);
    expect(order[1]).toBeGreaterThan(order[0]);
  });
  test("a crash shows at once", async () => {
    await inspector.setPolicy(blockNetflix); await inspector.idle(); await inspector.onEvent(stats());
    inspector.engineGone();
    expect(inspector.status().state).toBe("starting");
    now += 120_000;
    expect(inspector.status().state).toBe("down");
  });
  test("an engine that never reports becomes down, not starting forever", async () => {
    await inspector.setPolicy(blockNetflix); await inspector.idle();
    now += 120_000;
    expect(inspector.status().state).toBe("down");
  });
});

describe("threat rules", () => {
  test("are fetched when first needed, then daily", async () => {
    await inspector.setPolicy({ threats: "watch" }); await inspector.idle();
    expect(inspector.status().rules.count).toBe(6000);
    await inspector.tick();
    expect(downloads).toBe(1);
    now += 25 * 3_600_000; await inspector.tick();
    expect(downloads).toBe(2);
  });
  test("cancels a count-based reload if a complete report arrives before the next tick", async () => {
    await inspector.setPolicy({ threats: "watch" }); await inspector.idle();
    await inspector.onEvent(stats()); await inspector.onEvent(stats());
    expect(inspector.status().ruleShortfall).toBe(6000);
    await inspector.onEvent(stats().replace('"rules_loaded":5', '"rules_loaded":6000'));
    await inspector.tick();
    expect(ran("reload security-engine")).toBe(0);
    expect(inspector.status()).toMatchObject({ ruleShortfall: null, reloadUnconfirmed: false });
  });
  test("detects partial coverage on a running engine and only retries once per incident", async () => {
    await inspector.setPolicy({ threats: "watch" }); await inspector.idle();
    calls = [];
    await inspector.onEvent(stats());
    expect(inspector.status().ruleShortfall).toBeNull();
    await inspector.onEvent(stats());
    await inspector.tick();
    expect(inspector.status()).toMatchObject({ ruleShortfall: 6000, reloadUnconfirmed: true });
    for (const version of ["second", "third", "fourth"]) {
      now += 100_000;
      await inspector.onEvent(stats(version)); await inspector.tick();
    }
    expect(ran("reload security-engine")).toBe(1);
    expect(ran("restart security-engine")).toBe(0);
    expect(inspector.status().ruleShortfall).toBe(6000);
    await inspector.onEvent(stats("healthy").replace('"rules_loaded":5', '"rules_loaded":6050'));
    expect(inspector.status()).toMatchObject({ ruleShortfall: null, reloadUnconfirmed: false });
    now -= 90_000;
    expect(inspector.status()).toMatchObject({state:"down", traffic:null});
  });
  test("a damaged or shrunken download keeps yesterday's rules", async () => {
    await inspector.setPolicy({ threats: "watch" }); await inspector.idle();
    rules = feed(10); await inspector.updateRules();
    expect(inspector.status().rules).toMatchObject({ count: 6000, error: expect.stringMatching(/kept/) });
  });
});

describe("events", () => {
  test("a threat names the device and the rule, and repeats are counted once", async () => {
    await inspector.onEvent(alert()); await inspector.onEvent(alert());
    expect(inspector.events().threats).toEqual([expect.objectContaining({ sid: 2_000_001, count: 2, blocked: true, network: "port2",
      device: { ip: "10.10.20.50", mac: "02:00:00:00:00:50" }, remote: "203.0.113.7" })]);
  });
  test("a blocked app is only a total, never tied to a device", async () => {
    await inspector.onEvent(alert({}, { signature_id: 9_000_001, metadata: { app: ["netflix"], net: ["port2"] } }));
    expect(inspector.events().apps).toEqual([{ network: "port2", app: "netflix", count: 1 }]);
    expect(JSON.stringify(inspector.events())).not.toContain("10.10.20.50");
    expect(inspector.events().threats).toEqual([]);
  });
  test("broken or hostile lines are ignored", async () => {
    for (const line of ["", "{", "[]", '{"event_type":"alert"}', alert({ src_ip: "x; reboot" })]) await inspector.onEvent(line);
    expect(inspector.events().threats).toEqual([]);
  });
  test("are forgotten after seven days", async () => {
    await inspector.onEvent(alert()); now += 8 * 86_400_000;
    expect(inspector.events().threats).toEqual([]);
  });
});

describe("isolation", () => {
  const signal = (sid:number, tactic:string, action="allowed") => alert({}, {
    signature_id:sid, signature:"Independent alert", action,
    metadata:{confidence:["High"], signature_severity:["Critical"], mitre_tactic_name:[tactic]}
  });
  test("contains a confirmed sequence only with automatic isolation and blocking enabled", async () => {
    await inspector.setPolicy({autoIsolate:true, threats:"watch"}); await inspector.idle();
    await inspector.onEvent(signal(2000010,"command_and_control"));
    now += 1000; await inspector.onEvent(signal(2000011,"exfiltration"));
    expect(inspector.status().isolated).toEqual([]);
    now += 12 * 60_000;
    await inspector.setPolicy({autoIsolate:true, threats:"block"}); await inspector.idle();
    await inspector.onEvent(signal(2000011,"exfiltration"));
    expect(inspector.status().isolated).toEqual([]);
    now += 1000; await inspector.onEvent(signal(2000010,"command_and_control"));
    now += 1000; await inspector.onEvent(signal(2000011,"exfiltration","blocked"));
    expect(inspector.status().isolated).toEqual([]);
    now += 1000; await inspector.onEvent(signal(2000011,"exfiltration"));
    expect(inspector.status().isolated).toMatchObject([{signal:"incident",network:"port2"}]);
    expect(inspector.status().decided[0]).toMatchObject({decision:"contain",by:"Aurora"});
    expect(firewall()).toContain("02:00:00:00:00:50");
  });
  test("retries a failed containment on the next monitor cycle and records automatic release", async () => {
    await inspector.setPolicy({autoIsolate:true, threats:"block", respond:{guests:"hour"}}); await inspector.idle();
    fail = /nft -f .*security\.nft/;
    await expect(inspector.onEvent(alert())).rejects.toThrow();
    expect(inspector.status().containmentPending).toBe(true);
    calls = [];
    await inspector.onEvent(alert());
    expect(ran("nft -f")).toBe(0);
    fail = null; now += 30000; await inspector.tick();
    expect(inspector.status().containmentPending).toBe(false);
    expect(ran("nft -f")).toBeGreaterThan(0);
    now += 3600000; await inspector.tick();
    expect(inspector.status().decided.map(d=>d.decision)).toEqual(["expired","contain"]);
  });
  test("restarting the inspector cannot reset the same-cause isolation limit", async () => {
    await inspector.setPolicy({autoIsolate:true, threats:"block"}); await inspector.idle();
    for (let i=0;i<3;i++) {
      await inspector.onEvent(alert());
      await inspector.release("02:00:00:00:00:50");
      now += 1000;
    }
    const restarted = make(); await restarted.start();
    await restarted.onEvent(alert());
    expect(restarted.status()).toMatchObject({isolated:[],paused:{reason:"ET MALWARE T"}});
  });
  test("cuts a device off by its hardware address for a set time, and can be undone", async () => {
    await inspector.isolate({ ip: "10.10.20.50" }, 60);
    expect(firewall()).toContain("02:00:00:00:00:50 timeout 3600s");
    now += 1_800_000; await inspector.tick();
    expect(inspector.status().isolated).toEqual([expect.objectContaining({ mac: "02:00:00:00:00:50", by: "staff" })]);
    await inspector.release("02:00:00:00:00:50");
    expect(firewall()).not.toContain("02:00:00:00:00:50");
  });
  test("happens on its own only when chosen, for serious outgoing threats, and one signature only three times a day", async () => {
    await inspector.onEvent(alert());
    expect(inspector.status().isolated).toEqual([]);
    await inspector.setPolicy({ threats: "block", autoIsolate: true }); await inspector.idle();
    await inspector.onEvent(alert({ src_ip: "203.0.113.7", dest_ip: "10.10.20.50" }));
    expect(inspector.status().isolated).toEqual([]);
    await inspector.onEvent(alert());
    expect(inspector.status().isolated).toEqual([expect.objectContaining({ by: "automatic" })]);
    now += 90 * 24 * 3_600_000; await inspector.tick();
    expect(inspector.status().isolated).toHaveLength(1);
    for (let i = 0; i < 4; i++) { await inspector.release("02:00:00:00:00:50").catch(() => undefined); now += 60_000; await inspector.onEvent(alert()); }
    expect(inspector.status()).toMatchObject({ isolated: [], paused: { reason: "ET MALWARE T" } });
  });
});

describe("defending by itself", () => {
  const MAC = "02:00:00:00:00:50";
  const set = (name: string, ...rows: unknown[][]) => JSON.stringify({ nftables: [{ set: { name, elem: rows.map((concat) => ({ elem: { val: { concat } } })) } }] });
  test("a device that gives out addresses or claims to be the gateway is cut off, even from a foreign address", async () => {
    await inspector.setPolicy({ autoIsolate: true }); await inspector.idle();
    lists = { givers: set("givers", ["port2", MAC, "192.168.1.1"]), claims: set("claims", ["port2", "02:00:00:00:00:51"]) };
    await inspector.tick(); lists = {};
    expect(inspector.status().isolated).toMatchObject([{ mac: MAC, signal: "impostor", until: null, network: "port2" }, { mac: "02:00:00:00:00:51", signal: "impostor" }]);
    expect(inspector.incidents()[0]).toMatchObject({ stages: ["Credential access"], techniques: ["T1557"] });
    expect(firewall()).toContain(MAC);
  });
  test("a looped cable never makes this device cut itself off", async () => {
    await inspector.setPolicy({ autoIsolate: true }); await inspector.idle();
    lists = { givers: set("givers", ["port2", OWN, "10.10.20.1"]), claims: set("claims", ["port2", OWN]) };
    await inspector.tick(); lists = {};
    expect(inspector.status().isolated).toEqual([]); expect(inspector.incidents()).toEqual([]);
  });
  test("the hotel's own system can report an attacker, and only a new attack holds it again", async () => {
    await inspector.setPolicy({ autoIsolate: true }); await inspector.idle();
    expect(await inspector.told("10.10.20.50", "probe")).toEqual({ held: true });
    expect(firewall()).toContain(MAC);
    await inspector.decide(MAC, "release", "sam", "It was our tester");
    expect(inspector.status()).toMatchObject({ isolated: [], decided: [{ by: "sam", decision: "release" }, { by:"Aurora", decision:"contain" }] });
    await inspector.tick();
    expect(inspector.status().isolated).toEqual([]);
    await inspector.told("10.10.20.50", "staff");
    await inspector.decide(MAC, "trust", "sam", "");
    expect(await inspector.told("10.10.20.50", "probe")).toEqual({ held: false });
    await expect(inspector.told("8.8.8.8", "probe")).rejects.toThrow(/hotel network/);
  });
  test("closing a network keeps everyone who is on it, and holds the rest at the door", async () => {
    ports.push({ role: "CORPORATE", interfaceName: "port5", subnet: "10.10.20.0/24" }); ports[1].subnet = "10.10.30.0/24"; await inspector.tick();
    await expect(inspector.setPolicy({ approve: ["port2"] })).rejects.toThrow(/Guest/);
    fail = /neigh show/;
    await expect(inspector.setPolicy({ approve: ["port5"] })).rejects.toThrow(/nothing was changed/);
    fail = null; await inspector.setPolicy({ approve: ["port5"] }); await inspector.idle();
    expect(firewall()).toMatch(/set admitted \{\s+type ifname \. ether_addr; flags timeout;\s+elements = \{ "port5" \. 02:00:00:00:00:50 \}/);
    lists = { newcomers: set("newcomers", ["port5", "02:00:00:00:00:77"]) }; await inspector.tick(); lists = {};
    expect(inspector.status().waiting).toMatchObject([{ mac: "02:00:00:00:00:77", network: "port5" }]);
    await inspector.answer("02:00:00:00:00:77", inspector.status().waiting[0].id, "admit", "sam", "");
    expect(firewall()).toContain('02:00:00:00:00:50, "port5" . 02:00:00:00:00:77' );
    inspector = make(); await inspector.start();
    expect(firewall()).toContain("02:00:00:00:00:77");
  });
  test("upgrading MAC-only grants keeps approval enabled without guessing the network", async () => {
    ports.push({ role: "CORPORATE", interfaceName: "port5", subnet: "10.10.40.0/24" });
    await inspector.tick();
    await inspector.setPolicy({ approve: ["port5"] });
    await inspector.idle();
    await inspector.persist();
    const file = path.join(dir, "state.json");
    const mac = "02:00:00:00:00:50";
    const saved = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...saved, admitted: [mac], waiting: [{ mac, network: "port5", at: now }] }));
    inspector = make();
    await inspector.start();
    expect(inspector.approvals("", 0).total).toBe(0);
    expect(inspector.status().waiting).toHaveLength(0);
    expect(firewall()).toContain("iifname . ether saddr != @admitted drop");
    expect(firewall()).not.toContain(mac);
  });
  test("the same MAC on two networks needs two decisions, the timer survives restart and revocation retries", async () => {
    const mac = "02:00:00:00:00:77";
    ports.push({ role:"CORPORATE",interfaceName:"port5",subnet:"10.10.40.0/24" },
      {role:"VLAN_TRUNK",interfaceName:"port3",vlanIds:[30]});
    await inspector.tick();
    await inspector.setPolicy({approve:["port5","vlan30"]}); await inspector.idle();
    for (const network of ["port5","vlan30"]) {
      lists = {newcomers:set("newcomers",[network,mac])};
      await inspector.tick();
    }
    lists = {};
    const [a,b] = inspector.status().waiting;
    const app = buildApp(inspector);
    const send = (payload:object) => app.inject({method:"POST",url:"/waiting/"+mac,payload});
    expect((await send({admit:true,by:"tech"})).statusCode).toBe(400);
    const action = {decision:"temporary",by:"tech",id:b.id};
    expect((await send(action)).statusCode).toBe(200);
    expect((await send(action)).statusCode).toBe(404);
    expect(firewall()).toContain('"vlan30" . ' + mac + " timeout 3600s");
    expect(firewall()).not.toContain('"port5" . ' + mac);
    now += 100_000;
    inspector = make(); await inspector.start();
    expect(firewall()).toContain("timeout 3500s");
    const grant = inspector.approvals("vlan30",0).items[0];
    expect(grant).toMatchObject({network:"vlan30",by:"tech"});
    fail = /nft -f .*security.nft/;
    await expect(inspector.revoke(grant.id,"admin")).rejects.toThrow();
    expect(inspector.approvals("",0).pending).toBe(true);
    now += 31_000; fail = null; await inspector.tick();
    expect(inspector.approvals("",0)).toMatchObject({pending:false,total:0});
    expect(firewall()).not.toContain(mac);
    expect(inspector.status().decided[0]).toMatchObject({decision:"revoke",by:"admin"});
    ports[2].subnet = "10.10.90.0/24";
    await expect(inspector.answer(mac,a.id,"admit","tech","")).rejects.toThrow(/changed/);
    await inspector.tick();
    expect(inspector.status().waiting).toEqual([]);
    await app.close();
  });
  test("an attacker from the internet is shut out, a website that answers badly is not", async () => {
    await inspector.setPolicy({ threats: "block", visitors: "block" }); await inspector.idle();
    await inspector.onEvent(alert({ src_ip: "203.0.113.7", dest_ip: "10.10.20.50", direction: "to_client" }));
    await inspector.onEvent(alert({ src_ip: "203.0.113.8", dest_ip: "10.10.20.50", direction: "to_server", proto: "UDP" }));
    expect(inspector.status().banned).toEqual([]);
    await inspector.onEvent(alert({ src_ip: "203.0.113.9", dest_ip: "10.10.20.50", direction: "to_server" }));
    expect(inspector.status().banned).toMatchObject([{ ip: "203.0.113.9", times: 1 }]);
    expect(ran("banned { 203.0.113.9 timeout 3600s }")).toBe(1);
    await inspector.unban("203.0.113.9");
    expect(firewall()).not.toContain("203.0.113.9");
  });
  test("an automation can leave the decision to staff", async () => {
    await inspector.isolate({ ip: "10.10.20.50" }, null, "Night watch");
    expect(inspector.status().isolated).toMatchObject([{ by: "automatic", until: null, reason: "Automation: Night watch" }]);
    expect(inspector.status().isolated[0].kept).toBeUndefined();
  });
});

describe("API", () => {
  test("refuses a bad policy without touching the current one, and reports status", async () => {
    const app = buildApp(inspector);
    expect((await app.inject({ method: "PUT", url: "/policy", payload: { threats: "everything" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/policy", payload: blockNetflix })).json().policy.networks.port2.apps).toEqual(["netflix"]);
    expect((await app.inject({ method: "PUT", url: "/policy", payload: { networks: { port9: { mode: "block", apps: ["netflix"], sites: [] } } } })).statusCode).toBe(400);
    expect((await app.inject("/status")).json()).toMatchObject({ networks: [{ id: "port2" }], catalog: expect.any(Array) });
    expect((await app.inject({ method: "POST", url: "/isolate", payload: { ip: "8.8.8.8", minutes: 60 } })).statusCode).toBe(404);
    expect((await app.inject("/health")).json()).toEqual({ ok: true });
    await inspector.idle();
  });
});

describe("SSL inspection", () => {
  const on = (networks = ["port5"], more = {}) => ({ threats: "block", tls: { networks, ...more } });
  const opened = (over = {}) => JSON.stringify({ client: "10.10.40.7", port: 40001, to: 443, address: "203.0.113.7", host: "files.example", action: "inspected", reason: null, inner: "127.65.40.7:50001", ...over });
  beforeEach(async () => { ports.push({ role: "CORPORATE", interfaceName: "port5", subnet: "10.10.40.0/24" }); await inspector.tick(); calls = []; });

  test("is refused for guests, and stops by itself when a network becomes a guest network", async () => {
    await expect(inspector.setPolicy(on(["port2"]))).rejects.toThrow(/Guest/);
    await inspector.setPolicy(on()); await inspector.idle();
    expect(firewall()).toMatch(/iifname "port5" ip saddr 10\.10\.40\.0\/24 tcp dport .* tproxy/);
    expect(firewall()).not.toMatch(/iifname "port2".*tproxy/);
    ports[2].role = "HOTSPOT"; await inspector.tick();
    expect(firewall()).not.toContain("tproxy");
    expect(up.has("security-tls.socket")).toBe(false);
  });
  test("is ready before the firewall sends it anything, and leaves after", async () => {
    const at = (what: string) => calls.findLastIndex((c) => c.includes(what));
    await inspector.setPolicy(on()); await inspector.idle();
    expect(at("start security-tls.socket")).toBeLessThan(at("nft -f"));
    calls = []; await inspector.setPolicy({ threats: "block" }); await inspector.idle();
    expect(at("stop security-tls.socket")).toBeGreaterThan(at("nft -f"));
  });
  test("never opens the hotel's own addresses or an isolated device's traffic, and refuses QUIC", async () => {
    await inspector.setPolicy(on()); await inspector.idle();
    const text = firewall(), rule = text.indexOf("tproxy");
    for (const first of ["ether saddr @isolated accept", "ip daddr { 0.0.0.0/8, 10.0.0.0/8", "fib daddr type local accept"]) { expect(text).toContain(first); expect(text.indexOf(first)).toBeLessThan(rule); }
    expect(text).toContain('iifname { "port5" } oifname { "port1" } udp dport 443 reject');
  });
  test("a changed list doesn't cut open connections; a new certificate must", async () => {
    await inspector.setPolicy(on()); await inspector.idle();
    const said: string[] = []; inspector.opener.connected((l) => said.push(l)); calls = [];
    await inspector.setPolicy(on(["port5"], { sites: ["crm.example"] })); await inspector.idle();
    expect([said.length, ran("start security-tls")]).toEqual([2, 0]);
    expect(JSON.parse(said[1]).settings).toMatchObject({ sites: ["crm.example"], networks: [{ subnet: "10.10.40.0/24", index: 1 }] });
    const before = (await inspector.opener.certificate())!.fingerprint;
    await inspector.newCertificate();
    expect((await inspector.opener.certificate())!.fingerprint).not.toBe(before);
    expect(ran("restart security-tls")).toBe(1);
  });
  test("the certificate's key never leaves through the API", async () => {
    await inspector.setPolicy(on()); await inspector.idle();
    const app = buildApp(inspector);
    for (const url of ["/status", "/certificate"]) expect((await app.inject(url)).body).not.toMatch(/PRIVATE/);
    expect((await app.inject("/certificate")).json().pem).toMatch(/BEGIN CERTIFICATE/);
    const asked = await app.inject({ method: "POST", url: "/certificate/request" });
    expect([asked.body.includes("PRIVATE"), asked.json().csr]).toEqual([false, expect.stringMatching(/BEGIN CERTIFICATE REQUEST/)]);
    expect((await app.inject({ method: "PUT", url: "/certificate", payload: { pem: "hello" } })).json()).toMatchObject({ statusCode: 400, message: expect.stringMatching(/no certificate/) });
  });
  test("a threat in an opened connection names the device and the website, and the connection is closed", async () => {
    await inspector.setPolicy(on()); await inspector.idle();
    const closed: string[] = []; inspector.opener.connected((l) => closed.push(l));
    inspector.onOpened(opened());
    const at = { src_ip: "127.65.40.7", src_port: 50001, dest_ip: "127.0.0.2", dest_port: 9444 };
    await inspector.onEvent(alert(at)); await inspector.onEvent(JSON.stringify({ event_type: "drop", ...at }));
    expect(inspector.events().threats[0]).toMatchObject({ network: "port5", outgoing: true, device: { ip: "10.10.40.7" }, remote: "203.0.113.7", host: "files.example", port: 443 });
    expect(JSON.parse(closed.at(-1)!)).toEqual({ stop: "127.65.40.7:50001" });
    // The same, found in what the website sent back.
    await inspector.onEvent(alert({ src_ip: at.dest_ip, src_port: at.dest_port, dest_ip: at.src_ip, dest_port: at.src_port }, { signature_id: 2_000_002 }));
    expect(inspector.events().threats[0]).toMatchObject({ outgoing: false, device: { ip: "10.10.40.7" }, remote: "203.0.113.7", host: "files.example" });
  });
  test("lists only sites that failed, never the sites people opened", async () => {
    await inspector.setPolicy(on()); await inspector.idle();
    for (const r of [{}, { action: "bypassed", reason: "banking", host: "bank.example" }, { action: "refused", host: "pinned.example" }, { action: "refused", host: "pinned.example" }, { client: "10.10.20.9", host: "guest.example", action: "refused" }]) inspector.onOpened(opened(r));
    for (const junk of ["", "{", '{"client":"x"}', "[]"]) inspector.onOpened(junk);
    const { tls } = inspector.status();
    expect(tls.problems).toMatchObject([{ host: "pinned.example", network: "port5", action: "refused", count: 2 }]);
    expect(tls.counts).toEqual({ port5: { inspected: 1, bypassed: 1, refused: 2 } });
    await inspector.persist();
    expect(readFileSync(path.join(dir, "state.json"), "utf8")).not.toMatch(/files\.example|bank\.example|guest\.example/);
  });
});

describe("countries, safe search and decoys", () => {
  const names = () => readFileSync(path.join(dir, "names/hosts/search"), "utf8");
  test("blocks a country both ways without starting the engine, and joins neighbouring blocks", async () => {
    await inspector.setPolicy({ countries: ["XA"] }); await inspector.idle(); await new Promise((r) => setTimeout(r, 50)); await inspector.idle();
    expect(firewall()).toContain("elements = { 203.0.113.0-203.0.113.255 }");
    expect([ran("start security-engine"), inspector.status().state]).toEqual([0, "off"]);
    counters = JSON.stringify({ nftables: [{ counter: { name: "country_in", packets: 4 } }, { counter: { name: "country_out", packets: 2 } }] });
    await inspector.tick();
    expect(inspector.status().countries).toMatchObject({ stopped: { in: 4, out: 2 }, error: null });
  });
  test("says so when the country list can't be fetched, and doesn't pretend to block", async () => {
    registry = [];
    await inspector.setPolicy({ countries: ["XA"] }); await inspector.idle(); await new Promise((r) => setTimeout(r, 20));
    expect(firewall()).not.toContain("countries");
    expect(inspector.status().countries).toMatchObject({ updated: null, error: expect.stringMatching(/aren’t blocked yet/) });
  });
  test("locks search on guest networks only, by exact name, and unlocks it again", async () => {
    await inspector.setPolicy({ safeSearch: { search: true, youtube: "strict" } }); await inspector.idle();
    expect(names()).toContain("216.239.38.120 www.google.com.au\n");
    expect(names()).toContain("216.239.38.120 www.youtube.com\n");
    expect(names()).not.toMatch(/ (google\.com|mail\.google\.com)$/m);
    expect(firewall()).toMatch(/iifname \{ "port2" \} meta l4proto \{ tcp, udp \} th dport 53 redirect/);
    expect(ran("systemctl try-reload-or-restart dnsmasq")).toBeGreaterThan(0);
    await inspector.setPolicy({}); await inspector.idle();
    expect(names().trim()).toBe("");
    expect(firewall()).not.toContain("redirect");
  });
  test("names what it couldn't lock", async () => {
    google = [];
    await inspector.setPolicy({ safeSearch: { search: true } }); await inspector.idle();
    expect(inspector.status().safeSearch).toEqual({ on: true, missing: ["forcesafesearch.google.com", "strict.bing.com", "safe.duckduckgo.com"] });
  });
  const touch = (...ports: number[]) => JSON.stringify({ nftables: [{ metainfo: {} }, { set: { name: "decoy_hits", elem: ports.map((p) => ({ elem: { val: { concat: ["02:00:00:00:00:50", "10.10.20.50", "10.10.20.5", p] }, timeout: 300 } })) } }] });
  test("reports a device that calls the decoy, and isolates only one that scans it", async () => {
    await inspector.setPolicy({ autoIsolate: true, decoys: { port2: "10.10.20.5" } }); await inspector.idle();
    expect(ran("ip addr replace 10.10.20.5/32 dev port2")).toBe(1);
    hits = touch(80); await inspector.tick();
    expect(inspector.events().threats).toMatchObject([{ category: "Decoy", count: 1, device: { ip: "10.10.20.50", mac: "02:00:00:00:00:50" }, remote: "10.10.20.5" }]);
    expect(inspector.status().isolated).toEqual([]);
    hits = touch(22, 80, 443); await inspector.tick();
    expect(inspector.events().threats).toHaveLength(1);
    expect(inspector.status().isolated).toMatchObject([{ mac: "02:00:00:00:00:50", by: "automatic" }]);
    expect(firewall()).toContain("elements = { 02:00:00:00:00:50 }");
    hits = ""; await inspector.setPolicy({}); await inspector.idle();
    expect(ran("ip addr del 10.10.20.5/32 dev port2")).toBe(1);
  });
  test("refuses a decoy that a device could be using", async () => {
    ports = [ports[0], { ...ports[1], pool: { start: "10.10.20.10", end: "10.10.20.200" } }]; await inspector.tick();
    for (const [ip, why] of [["10.10.20.1", /gateway/], ["10.10.30.5", /inside/], ["10.10.20.99", /given out/], ["10.10.20.255", /inside/]] as const)
      await expect(inspector.setPolicy({ decoys: { port2: ip } })).rejects.toThrow(why);
    await expect(inspector.setPolicy({ decoys: { port9: "10.10.20.5" } })).rejects.toThrow(/Unknown network/);
  });
});

describe("lists, lookups and incidents", () => {
  const made = (dir2: string, list: (url: string) => Promise<string>) => new Inspector({ run: async (cmd, args) => { const line = [cmd, ...args].join(" "); calls.push(line); return { code: line.includes("is-active") ? 1 : 0, stdout: Buffer.from(cmd === "ip" ? '[{"dst":"10.10.20.50","lladdr":"02:00:00:00:00:50"}]' : cmd === "tar" ? rules : hits && line.includes(hits.split("|")[0]) && line.includes("list set") ? hits.split("|")[1] : ""), stderr: "", timedOut: false, missing: false }; } },
    async () => ports, { stateDir: dir2, now: () => now, download: async () => Buffer.from("x"), cpus: 4, list });
  const list = { id: "bad", name: "Bad names", url: "https://lists.example/a.txt", action: "block" };
  const lookup = (name: string) => JSON.stringify({ event_type: "alert", src_ip: "10.10.20.50", src_port: 5000, dest_ip: "10.10.20.1", dest_port: 53, proto: "UDP", dns: { queries: [{ rrname: name }] }, alert: { action: "allowed", signature_id: 8_000_950, signature: "Lookup", category: "", metadata: { lookup: ["0"] } } });

  test("a new list is fetched, used, and kept when its server goes away", async () => {
    let answer: string | null = "bad.example\n203.0.114.9\n";
    const one = made(dir, async () => { if (!answer) throw Error("the server answered 500"); return answer; });
    await one.start(); await one.setPolicy({ lists: [list] });
    await expect.poll(() => one.status().applying).toBe(false);
    expect(one.status().lists).toMatchObject([{ id: "bad", names: 1, addresses: 1, error: null }]);
    expect(firewall()).toContain("203.0.114.9");
    expect(readFileSync(path.join(dir, "engine/apps.rules"), "utf8")).toContain("dataset:isset,list-bad-");
    answer = null; now += 7 * 3_600_000; await one.tick(); await one.idle();
    expect(one.status().lists).toMatchObject([{ names: 1, addresses: 1, error: expect.stringContaining("500") }]);
    expect(firewall()).toContain("203.0.114.9");
  });
  test("an address on a list names the device and the list", async () => {
    const one = made(dir, async () => "203.0.114.0/24\n"); await one.start(); await one.setPolicy({ lists: [list] });
    await expect.poll(() => one.status().applying).toBe(false);
    hits = 'listed_hits|{"nftables":[{"set":{"elem":[{"elem":{"val":{"concat":["02:00:00:00:00:50","10.10.20.50","203.0.114.9",443]}}}]}}]}';
    await one.tick();
    expect(one.events().threats).toMatchObject([{ title: "Contacted an address on “Bad names”", blocked: true, device: { ip: "10.10.20.50" }, remote: "203.0.114.9" }]);
  });
  test("hidden data in lookups is reported, its receiver blocked for a day, and staff can undo it", async () => {
    await inspector.setPolicy({ threats: "block" }); await inspector.idle();
    for (let i = 0; i < 90; i++) await inspector.onEvent(lookup(`${Buffer.from("part " + i + " of a stolen file here").toString("hex")}${i}.t.tunnel.example`));
    await inspector.idle();
    expect(inspector.status().held).toMatchObject([{ name: "tunnel.example" }]);
    expect(readFileSync(path.join(dir, "engine/apps.rules"), "utf8")).toContain('msg:"Held name"');
    expect(inspector.incidents()).toMatchObject([{ advice: "infected", stages: ["Exfiltration"] }]);
    await inspector.letGo("tunnel.example"); await inspector.idle();
    expect(readFileSync(path.join(dir, "engine/apps.rules"), "utf8")).not.toContain("Held name");
    await expect(inspector.letGo("tunnel.example")).rejects.toThrow(/isn't blocked/);
  });
  test("ordinary lookups leave no trace", async () => {
    await inspector.setPolicy({ threats: "block" }); await inspector.idle();
    for (const n of ["www.sydney-morning-herald.example", "connectivitycheck.gstatic.com"]) await inspector.onEvent(lookup(n));
    await inspector.persist();
    expect(readFileSync(path.join(dir, "state.json"), "utf8")).not.toMatch(/herald|connectivitycheck/);
  });
  test("an incident is closed with a note and opens again when something new happens", async () => {
    await inspector.setPolicy({ threats: "block" }); await inspector.idle(); await inspector.onEvent(alert());
    const [{ id }] = inspector.incidents(), app = buildApp(inspector);
    now += 1000; const res = await app.inject({ method: "PUT", url: "/incidents/" + id, payload: { closed: true, note: "Rebuilt", by: "sam" } });
    expect(res.json()).toMatchObject([{ id, state: "closed", note: "Rebuilt" }]);
    now += 20 * 60_000; await inspector.onEvent(alert());
    expect(inspector.incidents()).toMatchObject([{ id, state: "open", events: 2 }]);
    expect((await app.inject({ method: "PUT", url: "/incidents/nope", payload: { closed: true, by: "sam" } })).statusCode).toBe(404);
  });
});

describe("after a power cut", () => {
  test.each([["empty", ""], ["cut short", '{"policy":{"net'], ["zeros", "\0\0\0\0"]])("the hotel stays protected when the saved file is damaged: %s", async (_name, harm) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await inspector.setPolicy(blockNetflix); await inspector.idle();
    // Any later save makes the policy part of both copies.
    await inspector.isolate({ ip: "10.10.20.50" }, 60); await inspector.idle();
    writeFileSync(path.join(dir, "state.json"), harm); up.clear(); calls = [];
    const again = make(); await again.start(); await again.idle();
    expect(again.status()).toMatchObject({ state: "starting", policy: { networks: { port2: { mode: "block", apps: ["netflix"] } } } });
    expect(ran("restart security-engine")).toBe(1);
    expect(firewall()).toContain("queue flags bypass to 0-1");
  });
});

describe("habits and own signatures", () => {
  const own = (rule: string) => ({ own: [{ id: 1, name: "Old camera login", action: "block", rule }] });
  test("a signature the engine refuses is never saved", async () => {
    fail = /-S .*try\/own.rules/;
    await expect(inspector.setPolicy(own("alert tcp any any -> any 23 (colour:red;)"))).rejects.toThrow(/Old camera login/);
    expect(inspector.status().policy.own).toEqual([]);
  });
  test("a match is reported under the hotel's own name for it", async () => {
    await inspector.setPolicy(own("alert tcp any any -> any 23 (flow:to_server;)")); await inspector.idle();
    expect(readFileSync(path.join(dir, "engine/own.rules"), "utf8")).toContain("sid:1100001");
    await inspector.onEvent(alert({}, { signature_id: 1_100_001, signature: "Old camera login", category: "" }));
    expect(inspector.events().threats[0]).toMatchObject({ title: "Old camera login", category: "Own signature", blocked: true });
  });
  test("habits need traffic measuring", async () => {
    await expect(inspector.setPolicy({ habits: true })).rejects.toThrow(/traffic measuring/);
  });
  test("a staff device that suddenly sends a lot becomes an incident, a guest's never does", async () => {
    ports = [...ports, { role: "CORPORATE", interfaceName: "port5", subnet: "10.10.40.0/24" }];
    let flows = "", mb = 0;
    const own = new Inspector({ run: async (cmd, args) => ({ code: 0, stdout: Buffer.from(cmd === "conntrack" ? flows : cmd === "ip" ? '[{"dst":"10.10.40.9","lladdr":"00:11:22:33:44:55"},{"dst":"10.10.20.50","lladdr":"00:11:22:33:44:66"}]' : ""), stderr: "", timedOut: false, missing: false }) },
      async () => ports, { stateDir: mkdtempSync(path.join(tmpdir(), "sec-")), now: () => now, download: async () => Buffer.from(""), cpus: 4 });
    await own.start(); await own.setPolicy({ traffic: true, habits: true }); await own.idle();
    const send = async (more: number) => { mb += more; now += 30_000; flows = ["10.10.40.9", "10.10.20.50"].map((ip) => `ipv4     2 tcp      6 100 ESTABLISHED src=${ip} dst=203.0.113.9 sport=5000 dport=443 packets=1 bytes=${mb * 1048576} src=203.0.113.9 dst=198.51.100.2 sport=443 dport=5000 packets=1 bytes=10 [ASSURED] mark=0 use=1`).join("\n"); await own.measure(); };
    await send(1);
    for (let d = 0; d < 8; d++) { await send(10); now += 86_400_000; }
    await send(500);
    expect(own.habitsOf()).toHaveLength(1);
    expect(own.incidents().map((i) => [i.device.ip, i.stages])).toEqual([["10.10.40.9", ["Exfiltration"]]]);
    await own.forgetHabits("00:11:22:33:44:55"); expect(own.habitsOf()).toEqual([]);
  });
});
test("renders fleet policy by zone, retries failed installs and clears on removal", async () => {
  const standard = {firewall:[{name:"Service",addresses:["192.0.2.0/24","203.0.113.5"],rules:[
    {zone:"guest",protocol:"tcp",port:25,action:"drop"},
    {zone:"wan",protocol:"udp",port:5010,action:"count"},
  ]}]};
  fail = /nft -f .*security.nft/;
  await inspector.setStandard(standard);
  await inspector.idle();
  expect(inspector.status().error).toBeTruthy();
  fail = null;
  await inspector.setStandard(standard);
  await inspector.idle();
  expect(inspector.status().error).toBeNull();
  expect(firewall()).toContain('iifname { "port2" } fib daddr type != local ip daddr @fleet_0 meta l4proto tcp th dport 25 counter drop');
  expect(firewall()).toContain('iifname { "port1" } ct state new ip saddr @fleet_0 meta l4proto udp ct original proto-dst 5010 counter comment');
  const before = ran("nft -f");
  // The runner answers with an existing table whose fleet rules are absent.
  await inspector.tick();
  expect(ran("nft -f")).toBeGreaterThan(before);
  await expect(inspector.setStandard({firewall:[{...standard.firewall[0], addresses:["0.0.0.0/0"]}]})).rejects.toThrow();
  await inspector.setStandard({});
  await inspector.idle();
  expect(firewall()).not.toContain("fleet_0");
});
