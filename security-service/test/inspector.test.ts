import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { Inspector } from "../src/inspector.js";
import type { PortEntry } from "../src/networks.js";
import { buildApp } from "../src/app.js";

const threat = (sid: number) => `alert tcp $HOME_NET any -> $EXTERNAL_NET any (msg:"ET MALWARE T${sid}"; sid:${sid}; rev:1; metadata:confidence High, signature_severity Major;)`;
const feed = (n: number) => Array.from({ length: n }, (_, i) => threat(2_000_001 + i)).join("\n");
const blockNetflix = { networks: { port2: { mode: "block", apps: ["netflix"], sites: [] } } };

let dir: string, calls: string[], fail: RegExp | null, ports: PortEntry[], now: number, rules: string, downloads: number, up: boolean, inspector: Inspector;
const make = () => new Inspector({
  run: async (cmd, args) => {
    const line = [cmd, ...args].join(" ");
    calls.push(line);
    const code = fail?.test(line) || (line.includes("is-active") && !up) ? 1 : 0;
    if (!code && /systemctl (restart|stop)/.test(line)) up = cmd === "systemctl" && args[0] === "restart";
    const stdout = cmd === "ip" ? '[{"dst":"10.10.20.50","lladdr":"02:00:00:00:00:50"}]' : cmd === "tar" ? rules : "";
    return { code, stdout: Buffer.from(stdout), stderr: code ? "E: bad rule" : "", timedOut: false, missing: false };
  },
}, async () => ports, { stateDir: dir, now: () => now, download: async () => { downloads++; return Buffer.from("archive"); }, cpus: 4 });
const ran = (what: string) => calls.filter((c) => c.includes(what)).length;
const firewall = () => readFileSync(path.join(dir, "security.nft"), "utf8");
const stats = (reload = "first") => JSON.stringify({ event_type: "stats", stats: { decoder: { pkts: 10, bytes: 1000 }, ips: { blocked: 1 }, detect: { engines: [{ last_reload: reload, rules_loaded: 5, rules_failed: 0 }] } } });
const alert = (over: object = {}, inner: object = {}) => JSON.stringify({ event_type: "alert", src_ip: "10.10.20.50", dest_ip: "203.0.113.7", dest_port: 443, proto: "TCP", ...over,
  alert: { action: "blocked", signature_id: 2_000_001, signature: "ET MALWARE T", category: "A Network Trojan was detected", metadata: { signature_severity: ["Major"], confidence: ["High"] }, ...inner } });

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "sec-")); calls = []; fail = null; now = 1_800_000_000_000; rules = feed(6000); downloads = 0; up = false;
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
  test("rules the engine rejects never replace the working ones", async () => {
    await inspector.setPolicy(blockNetflix); await inspector.idle();
    const live = path.join(dir, "engine/apps.rules"), before = readFileSync(live, "utf8");
    fail = /suricata -T/; calls = [];
    await inspector.setPolicy({ networks: { port2: { mode: "block", apps: ["tiktok"], sites: [] } } }); await inspector.idle();
    expect(readFileSync(live, "utf8")).toBe(before);
    expect(ran("security-engine")).toBe(0);
    expect(inspector.status().error).toMatch(/kept/);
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
    expect(ran("nft -f")).toBe(1);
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
    up = false; inspector.engineGone(); calls = [];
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
  test("cuts a device off by its hardware address for a set time, and can be undone", async () => {
    await inspector.isolate({ ip: "10.10.20.50" }, 60);
    expect(firewall()).toContain("02:00:00:00:00:50 timeout 3600s");
    now += 1_800_000; await inspector.tick();
    expect(inspector.status().isolated).toEqual([expect.objectContaining({ mac: "02:00:00:00:00:50", by: "staff" })]);
    await inspector.release("02:00:00:00:00:50");
    expect(firewall()).not.toContain("02:00:00:00:00:50");
  });
  test("happens on its own only when chosen, for serious outgoing threats, three times an hour at most", async () => {
    await inspector.onEvent(alert());
    expect(inspector.status().isolated).toEqual([]);
    await inspector.setPolicy({ threats: "block", autoIsolate: true }); await inspector.idle();
    await inspector.onEvent(alert({ src_ip: "203.0.113.7", dest_ip: "10.10.20.50" }));
    expect(inspector.status().isolated).toEqual([]);
    await inspector.onEvent(alert());
    expect(inspector.status().isolated).toEqual([expect.objectContaining({ by: "automatic" })]);
    for (let i = 0; i < 4; i++) { await inspector.release("02:00:00:00:00:50").catch(() => undefined); now += 11 * 60_000 / 4; await inspector.onEvent(alert({}, { signature_id: 2_000_010 + i })); }
    expect(inspector.status().isolated).toEqual([]);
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
