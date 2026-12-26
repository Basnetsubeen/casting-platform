import assert from "node:assert/strict";
import { openSnmp, SnmpRefused, type Snmp, type SnmpTarget } from "../src/snmp.js";
import { cycle, findPower, powerOn } from "../src/socket-power.js";
import { holds, readVlans, SET, withPort } from "../src/vlans.js";

const at = { address: "127.0.0.1", port: 16162 }, quick = { timeout: 1500, retries: 1 };
const v3 = { ...at, version: "3", user: "monitor", auth: "sha256", authKey: "auth-secret-1", priv: "aes", privKey: "priv-secret-1" } as const;
const read = async (to: SnmpTarget) => { const s = openSnmp(to, quick); try { return { name: String((await s.get(["1.3.6.1.2.1.1.5.0"]))[0]), ports: (await s.walk("1.3.6.1.2.1.31.1.1.1.6")).size }; } finally { s.close(); } };

const good = await read(v3);
assert.equal(good.name, "core"); assert(good.ports > 0, "no 64-bit counters");
assert.deepEqual(await read({ ...at, version: "2c", community: "hotel-read" }), good);
await assert.rejects(read({ ...v3, authKey: "wrong-secret-1" }), SnmpRefused);
await assert.rejects(read({ ...v3, user: "nobody" }), SnmpRefused);
await assert.rejects(read({ ...at, version: "2c", community: "wrong" }), (e) => !(e instanceof SnmpRefused));
await assert.rejects(read({ ...v3, port: 16169 }), (e) => !(e instanceof SnmpRefused));

// Power. The user that may only read is refused, and the refusal is told apart from silence.
const names = ["gi1/0/4", "gi1/0/5"], quickly = async () => undefined, state = "1.3.6.1.2.1.105.1.1.1.6.1.5";
const power = async (user: string, work: (s: Snmp) => Promise<void>) => { const s = openSnmp({ ...v3, user }, quick); try { await work(s); } finally { s.close(); } };
await power("monitor", async (s) => {
  assert.equal(await findPower(s, "gi1/0/5", names), "1.5");
  await assert.rejects(cycle(s, "1.5", 5, false, quickly), /may only read/);
  assert.equal((await s.get([state]))[0], 3);
});
await power("hotel", async (s) => {
  await s.set("1.3.6.1.2.1.105.1.1.1.3.1.5", 2);
  assert.equal((await s.get([state]))[0], 1);
  await assert.rejects(findPower(s, "gi1/0/5", names), /doesn’t get its power/);
  await powerOn(s, "1.5", quickly);
  assert.equal(await cycle(s, "1.5", 5, false, quickly), true);
  assert.equal((await s.get([state]))[0], 3);
  // One socket off and on. The agent's own loopback stands in for it.
  const admin = "1.3.6.1.2.1.2.2.1.7.1";
  await s.set(admin, 2); assert.equal((await s.get([admin]))[0], 2);
  await s.set(admin, 1); assert.equal((await s.get([admin]))[0], 1);
  // A network added to socket 9 and taken away again. The other sockets keep it.
  const bridge = new Map([[1, 101], [9, 109], [24, 124]]), carried = async () => [...(await readVlans(s, bridge))!.get(20)!], list = async () => (await s.get([SET + 20]))[0] as Buffer;
  assert.deepEqual(await carried(), [101, 124]);
  await s.set(SET + 20, withPort(await list(), 9, true)); assert.deepEqual(await carried(), [101, 109, 124]); assert(holds(await list(), 9));
  await s.set(SET + 20, withPort(await list(), 9, false)); assert.deepEqual(await carried(), [101, 124]);
  // Nothing else can be written, not even the name of the switch.
  await assert.rejects(s.set("1.3.6.1.2.1.1.7.0", 1), SnmpRefused);
});
console.log("SNMP against a real snmpd: passed");
