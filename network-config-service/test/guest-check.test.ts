import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { readGuestCheck } from "../src/guest-check.js";
import { DEFAULT_ZONE_CONFIG as zones } from "../src/types.js";

const now = 1_800_000_000_000;
const network = { id: "port2", signIn: true, state: "failed", say: "No page.", since: now - 5000, history: [[now - 9000, 1], [now - 5000, 0]], checks: [{ id: "page", ok: false, say: "No page." }, { id: "space", ok: null, say: "Unknown.", used: 1, total: 9 }] };
const status = (more: object = {}) => ({ at: now, running: false, next: now + 60_000, last: { at: now - 5000, why: "hour", read: true, networks: [network] }, ...more });

let dir = "";
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "guest-check-")); });
afterEach(() => rm(dir, { recursive: true }));
const app = (simulation = false, guestCheckDir = dir) => buildApp({ paths: { networkdDir: dir, nftablesConfPath: join(dir, "nft"), portsConfigPath: join(dir, "ports.json") }, zones, runner: { run: async () => ({ stdout: "", stderr: "" }) },
  gateway: { simulation, guestPath: join(dir, "guest.json"), guestCheckDir } });

it("believes the pretend guest only while it is alive", () => {
  const read = (more: object, at = now) => readGuestCheck(JSON.stringify(status(more)), at);
  expect(read({})?.last?.networks[0].checks[0].ok).toBe(false);
  expect(read({ last: null })?.last).toBeNull();
  expect(read({}, now + 121_000)).toBeNull();
  // One test of every network can take minutes, and nothing is written meanwhile.
  expect(read({ running: true }, now + 121_000)?.running).toBe(true);
  expect(read({ running: true }, now + 31 * 60_000)).toBeNull();
  expect(readGuestCheck("{", now)).toBeNull();
  expect(read({ last: { ...status().last, networks: [{ ...network, state: "great" }] } })).toBeNull();
});

it("names each network, and asks for a test without waiting for it", async () => {
  await writeFile(join(dir, "ports.json"), JSON.stringify({ version: 2, ports: [{ portId: "port2", interfaceName: "port2", role: "HOTSPOT", mode: "ACCESS", vlanIds: [], name: "Lobby", subnet: "10.10.20.0/24" }] }));
  await writeFile(join(dir, "status.json"), JSON.stringify({ ...status(), at: Date.now(), last: { ...status().last, at: Date.now() } }));
  const got = await app().inject("/guest-check");
  expect(got.json().report.last.networks[0]).toMatchObject({ id: "port2", name: "Lobby", state: "failed" });
  await writeFile(join(dir, "status.json"), JSON.stringify({ ...status(), at: Date.now(), last: { ...status().last, networks: [] } }));
  expect((await app().inject("/guest-check")).json().report.last.networks[0]).toMatchObject({ name: "Lobby", state: "skipped" });
  expect((await app().inject({ method: "POST", url: "/guest-check", payload: {} })).statusCode).toBe(200);
  expect(await readdir(dir)).toContain("ask");
  // An older image doesn't search, and that is not the same as finding nobody.
  expect(got.json().report.servers).toBeNull();
  const found = { network: "port2", mac: "a4:2b:b0:11:22:33", address: "192.168.0.1", guest: true, own: false, first: 1, last: 2 };
  await writeFile(join(dir, "status.json"), JSON.stringify({ ...status({ last: null }), at: Date.now(), servers: { at: 5, searched: ["port2"], found: [found] } }));
  expect((await app().inject("/guest-check")).json().report).toMatchObject({ last: null, servers: { searched: ["port2"], found: [{ ...found, name: "Lobby" }] } });
});

it("says so when it can’t test", async () => {
  expect((await app(false, join(dir, "none")).inject("/guest-check")).json()).toEqual({ report: null });
  expect((await app(false, join(dir, "none")).inject({ method: "POST", url: "/guest-check", payload: {} })).statusCode).toBe(502);
  expect((await app(true).inject({ method: "POST", url: "/guest-check", payload: {} })).statusCode).toBe(409);
});

it("keeps retry evidence per VLAN and expires a stale result despite a fresh heartbeat", () => {
  const ok = { ...network, state: "ok", since: null, checks: [{ id: "internet", ok: true, say: "Verified" }] };
  const found = readGuestCheck(JSON.stringify(status({ last: { ...status().last, why: "retry", networks: [
    { ...ok, checkedAt: now - 76 * 60_000, recoveredAt: now - 77 * 60_000 },
    { ...ok, id: "vlan30", checkedAt: now - 50, recoveredAt: now - 50 },
    { ...network, id: "vlan50", retryAt: now + 60_000 },
    { ...ok, id: "vlan40", checks: [{ id: "names", ok: null, say: "Unknown" }] },
  ] } })), now)?.last?.networks;
  expect(found?.map(n => n.state)).toEqual(["skipped", "ok", "failed", "skipped"]);
  expect(found?.[0].checks).toEqual([]);
  expect(found?.[0].recoveredAt).toBeUndefined();
  expect(found?.[1].recoveredAt).toBe(now - 50);
  expect(found?.[2].retryAt).toBe(now + 60_000);
});
