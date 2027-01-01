import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import { registerAudit } from "../src/audit.js";
import { mfaKey, stepAt, totp } from "../src/mfa.js";
import { hashPassword } from "../src/passwords.js";
import { registerUserRoutes } from "../src/user-routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const HUB = "https://hub.example.test", FAKE = "https://hub.example.test.evil.test", PASSWORD = "hub-admin-password";
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest(), b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** What a phone and its browser do. `at` is the page the person is really on. */
class Phone {
  id = randomBytes(20); count = 0;
  constructor(private pair: { publicKey: KeyObject; privateKey: KeyObject } = generateKeyPairSync("ec", { namedCurve: "P-256" })) {}
  private auth(at: string, flags: number, rest = Buffer.alloc(0)) { const n = Buffer.alloc(4); n.writeUInt32BE(this.count); return Buffer.concat([sha(new URL(at).hostname), Buffer.from([flags]), n, rest]); }
  make(challenge: string, at = HUB, flags = 0x45) {
    const len = Buffer.alloc(2); len.writeUInt16BE(this.id.length);
    return { id: b64(this.id), key: b64(this.pair.publicKey.export({ format: "der", type: "spki" })), clientData: b64(JSON.stringify({ type: "webauthn.create", challenge, origin: at })), authData: b64(this.auth(at, flags, Buffer.concat([Buffer.alloc(16), len, this.id]))) };
  }
  use(challenge: string, at = HUB, flags = 0x05) {
    const auth = this.auth(at, flags), said = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin: at }));
    return { id: b64(this.id), clientData: b64(said), authData: b64(auth), signature: b64(sign("sha256", Buffer.concat([auth, sha(said)]), this.pair.privateKey)) };
  }
}

async function hub() {
  const ctx = await buildTestApp((app) => { registerAudit(app); registerUserRoutes(app, { fleet: true, mfaKey: mfaKey("test-mfa-key-of-at-least-32-chars!") }); });
  for (const username of ["boss", "ops"]) await ctx.store.create({ username, displayName: username, passwordHash: await hashPassword(PASSWORD), role: "ADMINISTRATOR" });
  const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, token?: string, origin = HUB) => ctx.app.inject({ method, url, payload, headers: { origin, ...(token && bearer(token)) } });
  const login = async (username = "boss", origin = HUB) => (await call("POST", "/api/auth/login", { username, password: PASSWORD }, undefined, origin)).json();
  const enroll = async (username = "boss") => {
    const { ticket } = await login(username), secret = Buffer.from(JSON.parse(Buffer.from(ticket.split(".")[1], "base64url").toString()).setup, "base64url");
    // One step back, so the next code is still unused.
    const res = (await call("POST", "/api/auth/mfa", { ticket, code: totp(secret, stepAt(Date.now()) - 1) })).json();
    return { token: res.token as string, recovery: res.recoveryCodes as string[], code: (step = 0) => totp(secret, stepAt(Date.now()) + step), user: res.user };
  };
  const add = async (who: { token: string; code: (s?: number) => string }, phone = new Phone(), step = 0) => {
    const start = (await call("POST", "/api/auth/passkeys/start", { code: who.code(step) }, who.token)).json();
    return { phone, start, res: await call("POST", "/api/auth/passkeys", { ticket: start.ticket, name: "My phone", made: phone.make(start.challenge) }, who.token) };
  };
  return { ...ctx, call, login, enroll, add };
}

describe("passkeys", () => {
  it("adds one with a fresh code, then signs in with it instead of a code", async () => {
    const h = await hub(), me = await h.enroll(), { phone, res } = await h.add(me);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ only: false, keys: [{ name: "My phone", usedAt: null, origin: HUB }] });
    const asked = await h.login();
    expect(asked).toMatchObject({ mfa: "code", passkey: { ids: [b64(phone.id)] } });
    const done = await h.call("POST", "/api/auth/mfa", { ticket: asked.ticket, passkey: phone.use(asked.passkey.challenge) });
    expect(done.statusCode).toBe(200);
    expect(done.json().user).toMatchObject({ username: "boss", passkeys: 1 });
    expect(done.body).not.toContain(b64(phone.id));
    expect((await h.call("GET", "/api/auth/me", undefined, done.json().token)).statusCode).toBe(200);
    // The same answer never signs in twice.
    expect((await h.call("POST", "/api/auth/mfa", { ticket: asked.ticket, passkey: phone.use(asked.passkey.challenge) })).statusCode).toBe(401);
  });

  it("proves again who someone is, in the middle of a session", async () => {
    const h = await hub(), { phone } = await h.add(await h.enroll()), boss = async () => (await h.store.findByUsername("boss"))!, question = b64(randomBytes(32));
    phone.count = 1;
    expect(await h.app.provesKey!(await boss(), phone.use(question, FAKE), question)).toBe(false);
    expect(await h.app.provesKey!(await boss(), phone.use(b64(randomBytes(32))), question)).toBe(false);
    expect(await h.app.provesKey!(await boss(), phone.use(question), question)).toBe(true);
    // Its count is kept, so a copied answer is noticed here as well.
    expect((await boss()).passkeys[0].counter).toBe(1);
    expect(await h.app.provesKey!(await boss(), phone.use(question), question)).toBe(false);
  });

  it("never brings back a key that was removed while it was signing in", async () => {
    const h = await hub(), me = await h.enroll(), { phone } = await h.add(me), asked = await h.login(), save = h.store.update.bind(h.store);
    h.store.update = async (id, patch, was) => { if (patch.passkeys) { h.store.update = save; await save(id, { passkeys: [] }); } return save(id, patch, was); };
    expect((await h.call("POST", "/api/auth/mfa", { ticket: asked.ticket, passkey: phone.use(asked.passkey.challenge) })).statusCode).toBe(401);
    expect((await h.store.findByUsername("boss"))!.passkeys).toEqual([]);
  });

  it("refuses an answer given on a copy of the sign-in page", async () => {
    const h = await hub(), me = await h.enroll(), { phone } = await h.add(me);
    const asked = await h.login();
    for (const bad of [phone.use(asked.passkey.challenge, FAKE), { ...phone.use(asked.passkey.challenge), clientData: phone.use(asked.passkey.challenge, FAKE).clientData },
      phone.use(b64(randomBytes(32))), phone.use(asked.passkey.challenge, HUB, 0x01)]) expect((await h.call("POST", "/api/auth/mfa", { ticket: asked.ticket, passkey: bad })).statusCode).toBe(401);
    // The copy isn't even offered the key.
    expect((await h.login("boss", FAKE)).passkey).toBeUndefined();
  });

  it("refuses someone else's key, a changed signature and a copied key", async () => {
    const h = await hub(), me = await h.enroll(), other = await h.enroll("ops"), { phone } = await h.add(me), theirs = await h.add(other);
    const answer = async (make: (challenge: string) => object) => { const a = await h.login(); return (await h.call("POST", "/api/auth/mfa", { ticket: a.ticket, passkey: make(a.passkey.challenge) })).statusCode; };
    expect(await answer((c) => theirs.phone.use(c))).toBe(401);
    expect(await answer((c) => ({ ...theirs.phone.use(c), id: b64(phone.id) }))).toBe(401);
    phone.count = 5;
    expect(await answer((c) => phone.use(c))).toBe(200);
    expect(await answer((c) => phone.use(c))).toBe(401);
    phone.count = 6;
    expect(await answer((c) => phone.use(c))).toBe(200);
  });

  it("locks the account after five wrong answers", async () => {
    const h = await hub(), { phone } = await h.add(await h.enroll()), asked = await h.login();
    for (let i = 0; i < 5; i++) expect((await h.call("POST", "/api/auth/mfa", { ticket: asked.ticket, passkey: phone.use("x") })).statusCode).toBe(401);
    expect((await h.call("POST", "/api/auth/mfa", { ticket: asked.ticket, passkey: phone.use(asked.passkey.challenge) })).statusCode).toBe(423);
  });

  it("an open session alone can't add a key", async () => {
    const h = await hub(), me = await h.enroll(), other = await h.enroll("ops"), phone = new Phone();
    expect((await h.call("POST", "/api/auth/passkeys/start", { code: "000000" }, me.token)).statusCode).toBe(400);
    expect((await h.call("POST", "/api/auth/passkeys/start", { code: me.code() })).statusCode).toBe(401);
    const { ticket, challenge } = (await h.call("POST", "/api/auth/passkeys/start", { code: me.code() }, me.token)).json();
    const add = (token: string, made: object, t = ticket) => h.call("POST", "/api/auth/passkeys", { ticket: t, name: "x", made }, token);
    expect((await add(other.token, phone.make(challenge))).statusCode).toBe(400);
    // Its ticket is not a session, and a session is not a ticket.
    expect((await h.call("GET", "/api/auth/me", undefined, ticket)).statusCode).toBe(401);
    expect((await add(me.token, phone.make(challenge), me.token)).statusCode).toBe(400);
    expect((await add(me.token, phone.make(challenge, FAKE))).statusCode).toBe(400);
    expect((await h.store.findByUsername("boss"))!.passkeys).toEqual([]);
  });

  it("takes only strong keys", async () => {
    for (const [pair, status] of [[generateKeyPairSync("rsa", { modulusLength: 2048 }), 201], [generateKeyPairSync("rsa", { modulusLength: 1024 }), 400], [generateKeyPairSync("ec", { namedCurve: "secp256k1" }), 400]] as const) {
      const h = await hub(), { res, phone } = await h.add(await h.enroll(), new Phone(pair));
      expect(res.statusCode).toBe(status);
      if (status !== 201) continue;
      const asked = await h.login();
      expect((await h.call("POST", "/api/auth/mfa", { ticket: asked.ticket, passkey: phone.use(asked.passkey.challenge) })).statusCode).toBe(200);
    }
  });

  it("can stop accepting codes, keeps recovery codes, and needs a code to go back", async () => {
    const h = await hub(), me = await h.enroll(), only = (body: object) => h.call("PUT", "/api/auth/passkeys/only", body, me.token);
    expect((await only({ only: true })).statusCode).toBe(409);
    const { phone } = await h.add(me);
    expect((await only({ only: true })).json().only).toBe(true);
    let asked = await h.login();
    expect(asked.passkeyOnly).toBe(true);
    expect((await h.call("POST", "/api/auth/mfa", { ticket: asked.ticket, code: me.code(1) })).json().message).toBe("This account signs in with a passkey. A recovery code works too.");
    expect((await h.call("POST", "/api/auth/mfa", { ticket: asked.ticket, code: me.recovery[0] })).statusCode).toBe(200);
    expect((await h.call("DELETE", "/api/auth/passkeys/" + b64(phone.id), undefined, me.token)).statusCode).toBe(409);
    expect((await only({ only: false })).statusCode).toBe(400);
    expect((await only({ only: false, code: "000000" })).statusCode).toBe(400);
    expect((await only({ only: false, code: me.code(1) })).json().only).toBe(false);
    expect((await h.call("DELETE", "/api/auth/passkeys/" + b64(phone.id), undefined, me.token)).json().keys).toEqual([]);
    asked = await h.login();
    expect(asked.passkey).toBeUndefined();
  });

  it("an administrator's reset removes passkeys too", async () => {
    const h = await hub(), me = await h.enroll(), other = await h.enroll("ops");
    await h.add(me);
    const reset = () => h.call("POST", `/api/users/${me.user.id}/mfa/reset`, undefined, other.token);
    expect((await reset()).statusCode).toBe(403);
    expect((await h.store.findByUsername("boss"))?.passkeys).toHaveLength(1);
    await h.store.update(me.user.id, { role: "VIEWER" });
    expect((await reset()).statusCode).toBe(204);
    expect(await h.store.findByUsername("boss")).toMatchObject({ passkeys: [], passkeyOnly: false });
    expect((await h.login()).mfa).toBe("setup");
  });
});
