import { createHash, createHmac, randomBytes, X509Certificate } from "node:crypto";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { accessSetup, Access, NOTHING, pmkOf, readAttributes, type AccessSetup } from "../src/radius.js";
import { account, certify, conceal, files, identity, reveal, type Account, type SignIn } from "../src/sign-in.js";

// Made with a separate Python program from room key ROOM1207KEYX on "Hotel Guest".
const ANONCE = "7978f506baa16285f4f3f6cee4f425c0bd5e06883e37ede4a8d8e62c03d660ef";
const FRAME = "0103007502010a0000000000000000000145569da57f4b7bf472d7a864ef4781451cae6383fee9fb0ae40c59aa1ce475b7000000000000000000000000000000000000000000000000000000000000000041966b0cd212726961d660472103ade7001630140100000fac040100000fac040100000fac020000";
const PHONE = "3a:11:22:33:44:f5", AP = "02-00-00-00-0A-01:Hotel Guest", SECRET = "an-access-point-secret";
const setup: AccessSetup = {
  on: true, ssid: "Hotel Guest", unknown: null,
  clients: [{ name: "Floor 12", address: "10.10.40.0/24", secret: "another-secret-for-others", unsigned: false }, { name: "AP 12-01", address: "10.10.40.21/32", secret: SECRET, unsigned: false }, { name: "Old switch", address: "10.10.40.30/32", secret: SECRET, unsigned: true }],
  keys: [{ id: "r1206", key: "ROOM1206KEYX", vlan: null }, { id: "r1207", key: "ROOM1207KEYX", vlan: 120 }],
  devices: [{ mac: "02:00:00:00:00:77", vlan: 30 }, { mac: "02:00:00:00:00:78", vlan: null }], accounts: [],
};
const attr = (type: number, value: Buffer | string) => { const b = Buffer.from(value); return Buffer.concat([Buffer.from([type, b.length + 2]), b]); };
const evs = (id: number, hex: string) => attr(245, Buffer.concat([Buffer.from([26, 0, 0, 0, 0x2c, 0x50, id]), Buffer.from(hex, "hex")]));
function packet(attrs: Buffer[], { secret = SECRET, code = 1, sign = true } = {}) {
  const auth = randomBytes(16), body = Buffer.concat([...attrs, ...(sign ? [attr(80, Buffer.alloc(16))] : [])]), head = Buffer.concat([Buffer.from([code, 7, 0, 0]), auth]);
  head.writeUInt16BE(20 + body.length, 2);
  const all = Buffer.concat([head, body]);
  if (sign) createHmac("md5", secret).update(all).digest().copy(all, all.length - 16);
  return all;
}
/** Reads an answer the way an access point does, and refuses one that isn't signed. */
function open(reply: Buffer | null, asked: Buffer, secret = SECRET) {
  if (!reply) return null;
  const auth = asked.subarray(4, 20), check = Buffer.from(reply);
  auth.copy(check, 4);
  expect(createHash("md5").update(check).update(secret).digest()).toEqual(Buffer.from(reply.subarray(4, 20)));
  const attrs = readAttributes(reply)!;
  expect(attrs[0].type).toBe(80);
  Buffer.alloc(16).copy(check, 22);
  expect(createHmac("md5", secret).update(check).digest()).toEqual(Buffer.from(attrs[0].value));
  const key = attrs.find((a) => a.type === 69)?.value;
  let text: string | undefined;
  if (key) {
    let last = Buffer.concat([auth, key.subarray(1, 3)]), out = Buffer.alloc(0);
    for (let i = 3; i < key.length; i += 16) { const pad = createHash("md5").update(secret).update(last).digest(); last = key.subarray(i, i + 16); out = Buffer.concat([out, Buffer.from(pad.map((b, k) => b ^ last[k]))]); }
    text = out.subarray(1, 1 + out[0]).toString();
  }
  return { ok: reply[0] === 2, code: reply[0], vlan: attrs.find((a) => a.type === 81)?.value.toString(), key: text, vendor: attrs.find((a) => a.type === 26)?.value };
}
let access: Access, dir: string;
const ask = (attrs: Buffer[], from = "10.10.40.21", how = {}) => { const p = packet(attrs, how); return open(access.answer(p, { address: from }), p); };
const phone = [attr(1, "3a11223344f5"), attr(31, "3A-11-22-33-44-F5"), attr(30, AP)];
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "access-")); access = new Access(dir, []); await access.apply(setup); });

it("derives the published IEEE 802.11i example key", async () => {
  expect((await pmkOf("password", "IEEE")).toString("hex")).toBe("f42c6fc52df0ebef9ebb4b90b38a5f902e83fe1b135a70e23aed762e9710a12e");
});
describe("a guest's own Wi-Fi password", () => {
  it("is found from the phone's handshake, and gives that room's key and VLAN", async () => {
    expect(ask([...phone, evs(1, ANONCE), evs(2, FRAME)])).toMatchObject({ ok: true, key: "ROOM1207KEYX", vlan: "120" });
    expect((await access.read()).answers).toMatchObject([{ mac: PHONE, ok: true, why: "key", id: "r1207", from: "AP 12-01" }]);
  });
  it("works in Ruckus’s format, with the key it expects", () => {
    const tlv = Buffer.concat([attr(3, Buffer.from(ANONCE, "hex")), attr(4, Buffer.from(FRAME, "hex"))]);
    const r = ask([...phone, attr(26, Buffer.concat([Buffer.from([0, 0, 0x61, 0xdd, 153, tlv.length + 2]), tlv]))]);
    expect(r!.ok).toBe(true);
    expect(r!.vendor!.toString("hex")).toBe("000061dd8e2300" + "efae672a80aece251f57d97f6b97e3ea32a8b981d0145f51f85813a8462005d3");
  });
  it("is refused when it is wrong, changed on the way, or no longer valid", async () => {
    const changed = FRAME.slice(0, 40) + "ff" + FRAME.slice(42);
    expect(ask([...phone, evs(1, ANONCE), evs(2, changed)])!.ok).toBe(false);
    expect(ask([...phone, evs(1, ANONCE), evs(2, FRAME)])!.ok).toBe(true);
    await access.apply({ ...setup, keys: setup.keys.slice(0, 1) });
    expect(ask([...phone, evs(1, ANONCE), evs(2, FRAME)])!.ok).toBe(false);
    expect(ask(phone)!.ok).toBe(false);
    expect((await access.read()).answers.map((a) => a.why)).toEqual(["wrong-key", "key", "wrong-key", "no-key"]);
  });
  it("is remembered for access points that only send the address, also after a restart", async () => {
    expect(ask(phone)!.ok).toBe(false);
    ask([...phone, evs(1, ANONCE), evs(2, FRAME)]);
    expect(ask(phone)).toMatchObject({ ok: true, key: "ROOM1207KEYX" });
    // Saved before the restart. A slow disk needs more than a moment, and two services never share the folder.
    await vi.waitFor(async () => expect(JSON.parse(await readFile(join(dir, "access.json"), "utf8")).known).toHaveLength(1), 4000);
    access = new Access(dir, []);
    await access.start();
    expect(ask(phone)).toMatchObject({ ok: true, key: "ROOM1207KEYX" });
    expect((await stat(join(dir, "access.json"))).mode & 0o777).toBe(0o600);
  });
  it("can’t be used to keep the gateway busy", () => {
    const wrong = [...phone, evs(1, ANONCE.replace("79", "78")), evs(2, FRAME)];
    const answers = Array.from({ length: 80 }, () => ask(wrong));
    expect(answers.filter((a) => a === null).length).toBeGreaterThan(20);
  });
});
describe("a device with a Wi-Fi password of its own", () => {
  const PRINTER = "02:00:00:00:00:41", own = { id: "0a1b2c3d4e5f", name: "printer-1", password: "Kd83hfKqPz72mnXa", vlan: 30, mac: PRINTER };
  // WPA3 asks before the device shows anything, so only the address is known.
  const wpa3 = (mac: string) => [attr(1, mac.replaceAll(":", "")), attr(31, mac), attr(30, AP)];
  const quiet = { apply: async () => {}, ask: async () => null, close: async () => {}, up: true, error: null };
  beforeEach(async () => { access = new Access(dir, [], quiet, async () => null as never); await access.apply({ ...setup, accounts: [own] }); });
  it("gets it at its first WPA3 join, and nobody else does", async () => {
    expect(ask(wpa3(PRINTER))).toMatchObject({ ok: true, key: own.password, vlan: "30" });
    expect(ask(wpa3("02:00:00:00:00:42"))!.ok).toBe(false);
    expect((await access.read()).answers).toMatchObject([{ why: "own-key", account: own.id, mac: PRINTER }, { why: "no-key" }]);
    expect((await access.read()).answers[0]).not.toHaveProperty("id");
  });
  it("keeps it when it is also a TV or an allowed device", async () => {
    await access.apply({ ...setup, accounts: [own], devices: [{ mac: PRINTER, vlan: 77 }] });
    expect(ask(wpa3(PRINTER))).toMatchObject({ key: own.password, vlan: "30" });
    // A wired port has no password to give.
    expect(ask([attr(1, "020000000041"), attr(31, PRINTER)])).toMatchObject({ ok: true, key: undefined, vlan: "77" });
  });
  it("can’t be used from another device, even with the right password", async () => {
    await access.apply({ ...setup, keys: [], accounts: [{ ...own, password: "ROOM1207KEYXROOM" }] });
    expect(ask([...phone, evs(1, ANONCE), evs(2, FRAME)])!.ok).toBe(false);
  });
  it("loses it when it is taken off the list, or the address is changed", async () => {
    await access.apply({ ...setup, accounts: [{ ...own, mac: "02:00:00:00:00:43" }] });
    expect([ask(wpa3(PRINTER))!.ok, ask(wpa3("02:00:00:00:00:43"))!.ok]).toEqual([false, true]);
    await access.apply(setup);
    expect(ask(wpa3("02:00:00:00:00:43"))!.ok).toBe(false);
  });
});
describe("devices without a sign-in", () => {
  const wired = (mac: string) => [attr(1, mac.replaceAll(":", "")), attr(31, mac)];
  it("puts a listed device on its VLAN, and follows the rule for the rest", async () => {
    expect(ask(wired("02:00:00:00:00:77"))).toMatchObject({ ok: true, vlan: "30" });
    expect(ask(wired("02:00:00:00:00:78"))).toMatchObject({ ok: true, vlan: undefined });
    expect(ask(wired("02:00:00:00:00:99"))!.ok).toBe(false);
    await access.apply({ ...setup, unknown: 99 });
    expect(ask(wired("02:00:00:00:00:99"))).toMatchObject({ ok: true, vlan: "99" });
  });
  it("refuses people’s sign-ins, which it can’t check", () => expect(ask([...wired("02:00:00:00:00:77"), attr(79, "x")])!.ok).toBe(false));
});
describe("who may ask", () => {
  it("stays silent to strangers, wrong secrets and unsigned questions, and says why", async () => {
    expect(ask(phone, "10.10.99.9")).toBeNull();
    expect(access.answer(packet(phone, { secret: "wrong-secret-wrong" }), { address: "10.10.40.21" })).toBeNull();
    expect(ask(phone, "10.10.40.21", { sign: false })).toBeNull();
    expect((await access.read()).answers.map((a) => a.why)).toEqual(["not-listed", "bad-secret", "unsigned"]);
    expect(ask([attr(1, "020000000077")], "10.10.40.30", { sign: false })!.ok).toBe(true);
  });
  it("answers a check that the server is up, and accounting", () => {
    expect(ask([], "10.10.40.21", { code: 12 })!.ok).toBe(true);
    const p = Buffer.concat([Buffer.from([4, 9, 0, 26]), Buffer.alloc(16), attr(40, Buffer.from([0, 0, 0, 1]))]);
    p.writeUInt16BE(p.length, 2);
    createHash("md5").update(p).update(SECRET).digest().copy(p, 4);
    const reply = access.answer(p, { address: "10.10.40.21" })!;
    expect([reply[0], reply.length]).toEqual([5, 20]);
    const check = Buffer.from(reply);
    p.copy(check, 4, 4, 20);
    expect(createHash("md5").update(check).update(SECRET).digest()).toEqual(Buffer.from(reply.subarray(4, 20)));
  });
  it("survives broken packets", () => {
    for (let i = 0; i < 3000; i++) { const p = packet([...phone, evs(2, FRAME)]); for (let k = 0; k < 3; k++) p[Math.floor(Math.random() * p.length)] = Math.floor(Math.random() * 256); access.answer(p.subarray(0, i % 5 ? p.length : Math.floor(Math.random() * p.length)), { address: "10.10.40.21" }); }
  });
  it("answers nobody when it is off", async () => { await access.apply(NOTHING); expect(ask(phone)).toBeNull(); expect(JSON.parse(await readFile(join(dir, "access.json"), "utf8")).setup.on).toBe(false); });
});
it("tells the backend at once when a device is let in", async () => {
  const waiting = access.read(0, 5000), began = Date.now();
  ask([...phone, evs(1, ANONCE), evs(2, FRAME)]);
  expect((await waiting).answers[0]).toMatchObject({ mac: PHONE, id: "r1207" });
  expect(Date.now() - began).toBeLessThan(1000);
});

describe("signing in with a name", () => {
  const who = { id: "0a1b2c3d4e5f", name: "till-1", password: "Kd83hfKqPz72mnXa", vlan: 30 }, proof = { ca: "", caKey: "", cert: "", key: "" };
  const step = [attr(1, "someone"), attr(31, "3A-11-22-33-44-F5"), attr(79, "x")];
  type Said = Awaited<ReturnType<SignIn["ask"]>>;
  let said: Said, asked: number, server: Access;
  const signIn = { apply: async () => {}, close: async () => {}, up: true, error: null, ask: async () => { asked++; return said; } };
  const send = (p: Buffer, port = 5000) => new Promise<ReturnType<typeof open>>((ok) => { const now = server.answer(p, { address: "10.10.40.21", port }, (r) => ok(open(r, p))); if (now) ok(open(now, p)); });
  beforeEach(async () => {
    asked = 0; said = { code: 2, pass: [], keys: [], account: who.id };
    server = new Access(await mkdtemp(join(tmpdir(), "access-")), [0, 0], signIn, async () => proof);
    await server.apply({ ...setup, accounts: [who] });
  });
  it("puts who signed in on their network, and only then", async () => {
    said = { code: 11, pass: [{ type: 24, value: Buffer.from("state") }], keys: [], account: null };
    expect(await send(packet(step))).toMatchObject({ code: 11, vlan: undefined });
    said = { code: 2, pass: [], keys: [], account: who.id };
    expect(await send(packet(step))).toMatchObject({ ok: true, vlan: "30" });
    said = { code: 3, pass: [], keys: [], account: null };
    expect((await send(packet(step)))!.ok).toBe(false);
    expect(server.answer(packet(step, { sign: false }), { address: "10.10.40.30" })).toBeNull();
  });
  it("lets nobody in who is not on the list, whatever the sign-in says", async () => {
    said = { code: 2, pass: [], keys: [], account: "ffffffffffff" };
    expect(await send(packet(step))).toMatchObject({ ok: false, vlan: undefined });
  });
  it("answers a question asked twice once", async () => {
    const p = packet(step);
    expect((await Promise.all([send(p), send(p)])).map((r) => r!.ok)).toEqual([true, true]);
    expect(asked).toBe(1);
  });
  it("hides Wi-Fi keys so that only the access point can read them", () => {
    const key = randomBytes(32), auth = randomBytes(16), hidden = conceal(key, Buffer.from(SECRET), auth);
    expect(reveal(hidden, Buffer.from(SECRET), auth)).toEqual(key);
    expect(reveal(hidden, Buffer.from("another-secret"), auth)).not.toEqual(key);
    expect(reveal(hidden.subarray(0, 9), Buffer.from(SECRET), auth)).toBeNull();
  });
  it("makes a certificate for one device, and accepts only the newest one of each device that is listed", async () => {
    const own = await identity(null), a = await certify(own, "till-1"), b = await certify(own, "till-1");
    expect(a.serial).toMatch(/^4[0-9a-f]{29}$/);
    // A phone somebody added themselves gets a shorter one.
    expect((await certify(own, "anna-1", 30)).until).toBeLessThan(Date.now() + 31 * 86_400_000);
    expect(b.serial).not.toBe(a.serial);
    expect(Buffer.from(a.file, "base64")[0]).toBe(0x30);
    expect(Buffer.from(a.apple, "base64")[0]).toBe(0x30);
    expect(a.apple.length).toBeLessThan(a.file.length - 500);
    expect(a.password).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(Math.round((a.until - Date.now()) / 86_400_000)).toBe(730);
    const f = files("/run/x", 18120, "s", [{ ...who, cert: b.serial }, { ...who, id: "0a1b2c3d4e60", name: "desk" }], own);
    expect(f.devices).toBe(`"${b.serial}" Auth-Type := Accept\n\tClass := 0x${who.id}\n\n`);
    // Its password is worth nothing any more.
    expect(f.accounts).not.toContain("till-1");
    expect(f.accounts).toContain('"desk"');
    expect(account.safeParse({ ...who, cert: '4" x' }).success).toBe(false);
    expect(new X509Certificate(own.ca).subject).toContain("Hotel device sign-in");
  }, 30_000);
  it("says a device used its certificate", async () => {
    server = new Access(await mkdtemp(join(tmpdir(), "access-")), [0, 0], signIn, async () => null as never);
    await server.apply({ ...setup, accounts: [{ ...who, cert: "4".repeat(30) }] });
    expect((await send(packet(step)))!.ok).toBe(true);
    expect((await server.read()).answers.at(-1)).toMatchObject({ why: "certificate", account: who.id });
  });
  describe("guests with Passpoint", () => {
    const code = { id: "clx1room1207", key: "HK7PWXQ2MN4R", vlan: 20 };
    let listed: Account[], domains: (string | undefined)[];
    const start = async (over: object) => {
      listed = []; domains = [];
      server = new Access(await mkdtemp(join(tmpdir(), "access-")), [0, 0], { ...signIn, apply: async (a: Account[]) => { listed = a; } }, async (_old, _now, domain) => { domains.push(domain); return null as never; });
      await server.apply({ ...setup, keys: [code], accounts: [], passpoint: "wifi.hotel.example", ...over });
      await new Promise((r) => setTimeout(r, 10));
    };
    it("signs a guest in with their own code, on the guests’ network, and tells the backend whose it was", async () => {
      await start({});
      expect(listed).toEqual([{ id: expect.stringMatching(/^[0-9a-f]{12}$/), name: "clx1room1207@wifi.hotel.example", password: code.key, vlan: 20, guest: code.id }]);
      expect(domains).toEqual(["wifi.hotel.example"]);
      said = { code: 2, pass: [], keys: [], account: listed[0].id };
      expect(await send(packet(step))).toMatchObject({ ok: true, vlan: "20" });
      const last = (await server.read()).answers.at(-1)!;
      expect(last).toMatchObject({ ok: true, why: "passpoint", id: code.id, vlan: 20 });
      expect(last.account).toBeUndefined();
    });
    it("never lets a guest onto a network nobody chose, such as the staff Wi-Fi’s own", async () => {
      await start({ keys: [{ ...code, vlan: null }] });
      expect(listed).toEqual([]);
    });
    it("leaves out codes that could change FreeRADIUS’s settings", async () => {
      await start({ keys: [{ ...code, key: 'a" Auth-Type := Accept' }, { ...code, id: 'b"\n' }, { ...code, id: "fine" }] });
      expect(listed.map((a) => a.guest)).toEqual(["fine"]);
      expect(accessSetup.safeParse({ ...setup, passpoint: 'x" y.z' }).success).toBe(false);
    });
    it("lets nobody in this way when it is off", async () => { await start({ passpoint: undefined }); expect(listed).toEqual([]); });
    it("makes the certificate carry the domain, because Android checks it, and keeps the authority", async () => {
      const own = await identity(null), next = await identity(own, Date.now(), "wifi.hotel.example");
      expect(new X509Certificate(next.cert).checkHost("wifi.hotel.example")).toBeTruthy();
      expect(new X509Certificate(next.cert).checkHost("signin.hotel.internal")).toBeTruthy();
      expect(next.ca).toBe(own.ca);
      expect(await identity(next, Date.now(), "wifi.hotel.example")).toBe(next);
      // Turning it off changes nothing for devices that already trust it.
      expect(await identity(next)).toBe(next);
    }, 30_000);
  });
  it("never writes a name or password that could change FreeRADIUS’s settings", () => {
    for (const bad of [{ ...who, name: 'a" Auth-Type := Accept' }, { ...who, name: "a\nb" }, { ...who, password: 'x"'.repeat(10) }, { ...who, id: "1" }]) expect(account.safeParse(bad).success).toBe(false);
    expect(account.safeParse(who).success).toBe(true);
  });
});
