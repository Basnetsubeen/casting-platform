import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parseHits } from "../src/tools.js";
import { ensureVpnKey, newKeys, parsePeers } from "../src/vpn.js";

it("makes one key, keeps it private and gives back only the public half", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vpn-"));
  try {
    const path = join(dir, "vpn.key");
    const first = await ensureVpnKey(path);
    expect(await ensureVpnKey(path)).toBe(first);
    expect(first).toMatch(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/);
    expect((await readFile(path, "utf8")).trim()).not.toBe(first);
    expect((await stat(path)).mode & 0o007).toBe(0);
    const route=join(dir,"routing.key");
    const identity=await ensureVpnKey(route,true);
    expect(identity).not.toBe(first);
    expect(await ensureVpnKey(route,true)).toBe(identity);
    expect((await stat(route)).mode & 0o777).toBe(0o600);
  } finally { await rm(dir, { recursive: true }); }
});
it("makes a different key for each person", () => {
  expect(newKeys().privateKey).not.toBe(newKeys().privateKey);
});
it("reads who is connected without the gateway's private key", () => {
  const dump = "PRIVATE\tPUBLIC\t51821\toff\npeerA=\t(none)\t198.51.100.4:5000\t10.99.0.10/32\t1798000000\t1200\t3400\toff\npeerB=\t(none)\t(none)\t10.99.0.11/32\t0\t0\t0\toff\n";
  const seen = parsePeers(dump);
  expect(seen).toEqual([{ publicKey: "peerA=", lastSeen: 1798000000000, rx: 1200, tx: 3400 }, { publicKey: "peerB=", lastSeen: null, rx: 0, tx: 0 }]);
  expect(JSON.stringify(seen)).not.toContain("PRIVATE");
});
it("adds up a policy that covers several lines", () => {
  const rule = (comment: string, packets: number) => ({ rule: { comment, expr: [{ match: {} }, { counter: { packets, bytes: packets * 10 } }, { accept: null }] } });
  expect(parseHits(JSON.stringify({ nftables: [{ metainfo: {} }, rule("policy 0", 3), rule("policy 0", 4), rule("Docker default bridge", 9), rule("policy 2", 1)] })))
    .toEqual({ 0: { packets: 7, bytes: 70 }, 2: { packets: 1, bytes: 10 } });
  const set = (name: string, elem: unknown[]) => ({ set: { name, elem } });
  expect(parseHits(JSON.stringify({ nftables: [set("guest_sources", ["10.0.0.1"]), set("policy_1_uses", [{ concat: ["udp", 53] }, { concat: ["tcp", 554] }]), set("policy_1_other", ["icmp"]), rule("policy 1", 3)] })))
    .toEqual({ 1: { packets: 3, bytes: 30, services: ["tcp/554", "udp/53"], other: ["icmp"] } });
  expect(parseHits(JSON.stringify({ nftables: [rule("policy 0", 0), { set: { name: "policy_0_uses" } }, { set: { name: "policy_0_other" } }] }))).toEqual({ 0: { packets: 0, bytes: 0, services: [], other: [] } });
});
