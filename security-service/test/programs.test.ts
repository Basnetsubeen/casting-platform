import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { Inspector } from "../src/inspector.js";
import { parseList } from "../src/lists.js";
import { PROGRAM_SID } from "../src/programs.js";

const A = "a".repeat(64), B = "b".repeat(64), C = "c".repeat(64), HOUR = 3_600_000;
let refuse = false, dir: string, now: number, feed: string, inspector: Inspector;
const engine = (name: string) => readFileSync(path.join(dir, "engine", name), "utf8");
const hashes = () => readdirSync(path.join(dir, "engine")).filter((f) => f.endsWith(".sha256")).map((f) => [f, engine(f)]).filter(([f]) => engine("files.rules").includes(f)).map(([, text]) => text.trim().split("\n").slice(1).sort());
const came = (sha256: string, over: object = {}, file: object = {}) => inspector.onEvent(JSON.stringify({ event_type: "alert", src_ip: "203.0.113.7", src_port: 80, dest_ip: "10.10.40.7", dest_port: 50_000, proto: "TCP", http: { hostname: "get.example" },
  files: [{ filename: "/dl/Setup.exe?x=1", sha256, size: 5000, state: "CLOSED", gaps: false, ...file }], alert: { action: "allowed", signature_id: PROGRAM_SID, signature: "Program", category: "" }, ...over }));
const on = { programs: ["port5"] }, list = (action: string) => ({ ...on, lists: [{ id: "bad", name: "Known malware", url: "https://lists.example/sha256.txt", action }] });
const set = async (policy: object) => { await inspector.setPolicy(policy); await inspector.idle(); await inspector.idle(); };

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "prog-")); now = 1_800_000_000_000; feed = ""; refuse = false;
  const up = new Set<string>();
  inspector = new Inspector({ run: async (cmd, args) => {
    if (cmd === "systemctl" && /^(re)?start$/.test(args[0])) up.add(args[1]);
    const code = (refuse && args[0] === "-T") || (args[0] === "is-active" && !up.has(args[2])) ? 1 : 0;
    return { code, stdout: Buffer.from(cmd === "ip" ? '[{"dev":"port5","dst":"10.10.40.7","lladdr":"02:00:00:00:00:07"}]' : ""), stderr: "", timedOut: false, missing: false };
  } }, async () => [{ role: "WAN", interfaceName: "port1" }, { role: "HOTSPOT", interfaceName: "port2", subnet: "10.10.20.0/24" }, { role: "CORPORATE", interfaceName: "port5", subnet: "10.10.40.0/24" }],
  { stateDir: dir, now: () => now, download: async () => Buffer.from(""), cpus: 4, list: async () => feed });
  await inspector.start();
});

test("is only for the hotel's own networks, and reads whole files", async () => {
  await expect(inspector.setPolicy({ programs: ["port2"] })).rejects.toThrow(/staff and private networks/);
  await set(on);
  const rules = engine("files.rules").trim().split("\n");
  expect(rules.length).toBeGreaterThan(3);
  expect(rules.every((r) => r.startsWith("alert ") && r.includes("-> 10.10.40.0/24 ") && r.includes("filesha256:!"))).toBe(true);
  expect(engine("suricata.yaml")).toMatch(/response-body-limit: 0\n[^]*depth: 0\n/);
});

test("keeps one entry for each program, and counts a download once", async () => {
  await set(on);
  await came(A); await came(A); // The name and the content each have a rule.
  now += 60_000; await came(A);
  await came(B, {}, { filename: "tool.ps1" });
  await came(C, {}, { state: "TRUNCATED" }); await came(C, {}, { gaps: true }); await came("nonsense"); await came(C, { dest_ip: "10.10.20.9" });
  expect(inspector.programs().map(({ sha256, name, size, count, host, device, decision }) => ({ sha256, name, size, count, host, device, decision }))).toEqual([
    { sha256: B, name: "tool.ps1", size: 5000, count: 1, host: "get.example", device: { ip: "10.10.40.7", mac: "02:00:00:00:00:07" }, decision: null },
    { sha256: A, name: "Setup.exe", size: 5000, count: 2, host: "get.example", device: { ip: "10.10.40.7", mac: "02:00:00:00:00:07" }, decision: null }]);
  expect(inspector.events().threats).toEqual([]);
});

test("staff block a program, and allow one that a list blocks", async () => {
  feed = `# hashes\n${B}\n"${C.toUpperCase()}", "exe"\n`;
  await set(list("block"));
  await vi.waitFor(() => expect(hashes()).toEqual([[B, C]]));
  await came(A);
  await inspector.decideProgram(A, "block", "Sam"); await inspector.idle();
  await came(B, { alert: { action: "blocked", signature_id: PROGRAM_SID + 1, signature: "Blocked program", category: "" } });
  await inspector.decideProgram(B, "ok", "Sam"); await inspector.idle();
  expect(hashes()).toEqual([[A, C]]);
  expect(engine("files.rules")).toMatch(/^drop http any any -> 10\.10\.40\.0\/24 .*filesha256:programs-/m);
  expect(inspector.programs().map((p) => [p.sha256[0], p.blocked, p.list, p.decision?.by])).toEqual([["b", false, "Known malware", "Sam"], ["a", true, null, "Sam"]]);
  expect(inspector.events().threats).toMatchObject([{ title: "Blocked program: Setup.exe", blocked: true, host: "get.example" }]);
  await inspector.decideProgram(A, null, "Sam"); await inspector.idle();
  expect(hashes()).toEqual([[C]]);
  await expect(inspector.decideProgram(C, "block", "Sam")).rejects.toThrow(/no longer listed/);
});

test("every stopped download is reported, also two right after each other", async () => {
  await set(on); await came(A); await inspector.decideProgram(A, "block", "Sam"); await inspector.idle();
  const stop = (filename: string) => came(A, { alert: { action: "blocked", signature_id: PROGRAM_SID + 1, signature: "Blocked program", category: "" } }, { filename });
  await stop("/setup.exe"); await stop("/holiday.jpg");
  expect(inspector.events().threats.map((t) => t.title).sort()).toEqual(["Blocked program: holiday.jpg", "Blocked program: setup.exe"]);
  expect(inspector.programs()[0].count).toBe(3);
});

test("says so when a list names a program that is already here", async () => {
  feed = B + "\n";
  await set(list("watch")); await vi.waitFor(() => expect(inspector.status().lists[0].hashes).toBe(1)); await came(A);
  feed = A + "\n" + B + "\n"; now += 7 * HOUR;
  await inspector.tick(); await inspector.tick();
  expect(inspector.events().threats).toMatchObject([{ title: "Downloaded a program on “Known malware”: Setup.exe", severity: "Critical", blocked: false, count: 1, device: { mac: "02:00:00:00:00:07" } }]);
  expect(hashes()).toEqual([[]]);
});

test("tables no rule names any more are deleted, and a refused change keeps the working ones", async () => {
  const tables = (at: string) => readdirSync(path.join(dir, at)).filter((f) => /\.(?:lst|sha256)$/.test(f));
  await set(on); await came(A); await came(B);
  for (const h of [A, B]) { await inspector.decideProgram(h, "block", "Sam"); await inspector.idle(); }
  expect([tables("engine").length, tables("check").length]).toEqual([2, 2]); // The engine may still be loading the one before.
  const working = tables("engine").find((t) => engine("files.rules").includes(t))!;
  refuse = true; await inspector.decideProgram(A, null, "Sam"); await inspector.idle();
  expect(tables("engine")).toContain(working);
  expect(engine("files.rules")).toContain(working);
});

test("the list of programs survives a restart, and answers over the socket", async () => {
  await set(on); await came(A); await inspector.persist();
  const app = buildApp(inspector);
  expect((await app.inject({ url: "/programs" })).json()).toMatchObject([{ sha256: A, name: "Setup.exe" }]);
  expect((await app.inject({ method: "PUT", url: "/programs/" + A, payload: { decision: "ok", by: "Sam" } })).json()).toMatchObject([{ decision: { what: "ok", by: "Sam" } }]);
  expect((await app.inject({ method: "PUT", url: "/programs/x", payload: { decision: "ok", by: "Sam" } })).statusCode).toBe(400);
  expect(JSON.parse(readFileSync(path.join(dir, "state.json"), "utf8")).programs).toHaveLength(1);
});

test("a list of fingerprints is read, and a name list still is", () => {
  expect(parseList(`${A}  setup.exe\n${A}\n${B},x\nbad.example\n`)).toMatchObject({ hashes: [A, B], names: ["bad.example"], skipped: 0 });
});
