import assert from "node:assert/strict";
import { openSnmp, SnmpRefused, type SnmpTarget } from "../src/snmp.js";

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
console.log("SNMP against a real snmpd: passed");
