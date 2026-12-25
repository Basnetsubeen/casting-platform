import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { describeChanges } from "../src/describe.js";
import { firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones } from "../src/types.js";

const fresh = () => firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones);
const paired = () => { const c = fresh(); c.ports[3].role = "PAIR"; return c; };

describe("port for the spare device", () => {
  it("is one port with no settings of its own", () => {
    expect(checkPlan(paired())).toEqual([]);
    const two = paired();
    two.ports[5].role = "PAIR";
    expect(checkPlan(two)).toContain("Only one port can go to a spare device");
    const custom = paired();
    custom.ports[3].subnet = "10.1.1.0/24";
    expect(checkPlan(custom).join()).toContain("port4 · Incompatible settings for PAIR");
    expect(describeChanges(fresh(), paired())).toEqual(["Port 4 becomes the cable to the spare device"]);
  });

  it("carries nothing but the encrypted link, and only the spare's own services inside it", () => {
    const own = generateNftablesRuleset(paired(), zones).split("\n").filter((l) => /"port4"|wg-pair/.test(l)).map((l) => l.trim());
    expect(own).toEqual([
      'iifname != "wg-pair" ip daddr 169.254.213.0/30 drop comment "Spare device: only over its own cable"',
      'iifname "port4" ip saddr 169.254.212.0/30 udp dport 51830 accept comment "Spare device"',
      'iifname "wg-pair" ip saddr 169.254.213.0/30 udp dport 5481 accept comment "Spare device"',
      'iifname "wg-pair" ip saddr 169.254.213.0/30 tcp dport { 5432, 5480 } accept comment "Spare device"',
    ]);
    // Staff may use every other address of the gateway, so the refusal has to come before that.
    const all = generateNftablesRuleset(paired(), zones);
    expect(all.indexOf("only over its own cable")).toBeLessThan(all.indexOf('iifname "port5" accept;'));
    expect(generateNftablesRuleset(fresh(), zones)).not.toContain("wg-pair");
    const file = generateNetworkdFiles(paired(), zones).find((f) => f.filename === "10-port4.network")!.content;
    expect(file).not.toMatch(/Address=|DHCP/);
  });
});

describe("spare device commands", () => {
  let dir: string, host: Server, seen: { method?: string; url?: string; body: string }[], answer: { status: number; body: unknown };
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pair-"));
    seen = [];
    host = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => { body += d; }).on("end", () => {
        seen.push({ method: req.method, url: req.url, body });
        res.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
      });
    });
    await new Promise<void>((done) => host.listen(join(dir, "pair.sock"), done));
  });
  afterEach(async () => { await new Promise((done) => host.close(done)); await rm(dir, { recursive: true, force: true }); });
  const app = (simulation = false, pairSocket = join(dir, "pair.sock")) => buildApp({
    paths: { networkdDir: join(dir, "network"), nftablesConfPath: join(dir, "nft"), portsConfigPath: join(dir, "ports.json") },
    runner: { run: async () => ({ stdout: "", stderr: "" }) }, gateway: { simulation, guestPath: join(dir, "guest.json"), pairSocket },
  });
  const status = { paired: true, role: "active", problem: "The spare can't be heard.", side: "a", port: "port4", history: [], ready: true };

  it("shows both devices, and says so when the service can't be asked", async () => {
    answer = { status: 200, body: status };
    expect((await app().inject("/pair")).json()).toEqual({ pair: status });
    expect((await app(false, join(dir, "none")).inject("/pair")).json()).toEqual({ pair: null });
  });

  it.each([
    [{ action: "create", port: "port4" }, "/create", { port: "port4" }],
    [{ action: "join", key: "4AAAA-BBBBB" }, "/join", { key: "4AAAA-BBBBB" }],
    [{ action: "switch" }, "/switch", {}],
    [{ action: "remove", off: true }, "/remove", { off: true }],
  ])("passes on %j", async (sent, url, body) => {
    answer = { status: 200, body: { ok: true } };
    const res = await app().inject({ method: "POST", url: "/pair", payload: sent });
    expect(res.json()).toEqual({ ok: true });
    expect(seen).toEqual([{ method: "POST", url, body: JSON.stringify(body) }]);
  });

  it("refuses anything else, and repeats the reason the device gives", async () => {
    answer = { status: 409, body: { message: "The spare is not ready to take over yet." } };
    const res = await app().inject({ method: "POST", url: "/pair", payload: { action: "switch" } });
    expect([res.statusCode, res.json().message]).toEqual([409, "The spare is not ready to take over yet."]);
    for (const payload of [{ action: "create", port: "eth0" }, { action: "switch", path: "/remove" }, { action: "status" }, { action: "join", key: "x".repeat(200) }])
      expect((await app().inject({ method: "POST", url: "/pair", payload })).statusCode).toBe(400);
    expect((await app(true).inject({ method: "POST", url: "/pair", payload: { action: "switch" } })).statusCode).toBe(409);
    expect(seen).toHaveLength(1);
  });

  it("keeps the port while a spare depends on it", async () => {
    answer = { status: 200, body: status };
    const { Gateway } = await import("../src/gateway.js");
    const g = new Gateway({ networkdDir: join(dir, "network"), nftablesConfPath: join(dir, "nft"), portsConfigPath: join(dir, "ports.json") },
      zones, { run: async () => ({ stdout: "", stderr: "" }) }, { simulation: true, guestPath: join(dir, "guest.json"), pairSocket: join(dir, "pair.sock") });
    const base = (await g.state()).base;
    const without = await g.run({ action: "preview", actor: "t", base, plan: fresh() });
    expect(without).toMatchObject({ status: 409, body: { message: expect.stringContaining("Remove the spare device first") } });
    expect((await g.run({ action: "preview", actor: "t", base, plan: paired() })).status).toBe(200);
  });
});
