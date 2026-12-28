import { PrismaClient } from "@prisma/client";
import { PrismaUserStore } from "../src/users.js";
import { randomUUID, createHash, generateKeyPairSync, sign as rsaSign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import { mfaKey, stepAt, totp } from "../src/mfa.js";
import { providersFromEnv, publicOrigin, type Provider } from "../src/oidc.js";
import { hashPassword } from "../src/passwords.js";
import { registerSsoRoutes } from "../src/sso-routes.js";
import { registerUserRoutes } from "../src/user-routes.js";
import { credentialVersion } from "../src/auth.js";
import { bearer, buildTestApp } from "./helpers.js";

const testUrl=process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!testUrl)("links exactly one identity in PostgreSQL and treats quoted names as data",async()=>{
  expect(new URL(testUrl!).hostname).toBe("127.0.0.1");
  expect(new URL(testUrl!).pathname).toBe("/fleet_scope_test");
  const db=new PrismaClient({datasourceUrl:testUrl});
  const store=new PrismaUserStore(db);
  const username=randomUUID(), email="o'brien."+username+"@hotel.example";
  try{
    const user=await store.create({username,email,displayName:"O'Brien",passwordHash:"unused",role:"VIEWER"});
    expect((await store.findByEmail(email))?.displayName).toBe("O'Brien");
    expect(await store.findByEmail(email.replace("'",""))).toBeNull();
    const attempts=await Promise.all(["google","jumpcloud"].map(p=>store.linkSso(user.id,email,p,username)));
    expect(attempts.filter(Boolean)).toHaveLength(1);
    expect((await store.findById(user.id))?.ssoProvider).toBe(attempts.find(Boolean)?.ssoProvider);
  }finally{
    await db.user.deleteMany({where:{username}});
    await db.$disconnect();
  }
});

const HUB = "https://hub.example";
const MS_ISS = "https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0";
const G_ISS = "https://accounts.google.com";
const providers: Provider[] = [
  { id: "microsoft", invitations:new Map([["boss-object","boss@hotel.example"]]), label: "Microsoft", discovery: "https://ms.test/.well-known/openid-configuration", clientId: "ms-client", clientSecret: "ms-secret" },
  { id: "google", label: "Google", discovery: "https://g.test/.well-known/openid-configuration", clientId: "g-client", clientSecret: "g-secret", domains: ["hotel.example"] },
];
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
const enc = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
function idToken(claims: object, o: { header?: object; key?: KeyObject } = {}) {
  const head = enc(o.header ?? { alg: "RS256", kid: "k1" });
  const body = enc(claims);
  return `${head}.${body}.${rsaSign("RSA-SHA256", Buffer.from(`${head}.${body}`), o.key ?? privateKey).toString("base64url")}`;
}

async function hub(extra: Provider[] = []) {
  let mint: (nonce: string) => string = () => "";
  let nonce = "";
  const tokenRequests: URLSearchParams[] = [];
  const fetchFn = async (url: string, init?: RequestInit) => {
    const host = new URL(url).host;
    const iss = extra.find(p => new URL(p.discovery).host === host)?.issuer ?? (host === "ms.test" ? MS_ISS : G_ISS);
    if (url.endsWith("openid-configuration")) {
      return Response.json({ issuer: iss, authorization_endpoint: `https://${host}/authorize`, token_endpoint: `https://${host}/token`, jwks_uri: `https://${host}/keys` });
    }
    if (url.endsWith("/keys")) return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1", use: "sig" }] });
    tokenRequests.push(new URLSearchParams(String(init?.body)));
    return Response.json({ id_token: mint(nonce) });
  };
  const key = mfaKey("test-mfa-key-of-at-least-32-chars!");
  const ctx = await buildTestApp((app) => {
    registerUserRoutes(app, { fleet: true, mfaKey: key, sso: true });
    registerSsoRoutes(app, { providers: [...providers,...extra], mfaKey: key, publicUrl: HUB, fetchFn });
  });
  const boss = await ctx.store.create({
    username: "boss", displayName: "Boss", role: "ADMINISTRATOR",
    passwordHash: await hashPassword("hub-admin-password"), email: "boss@hotel.example",
  });
  const now = () => Math.floor(Date.now() / 1000);
  const msClaims = (n: string) => ({ iss: MS_ISS, tid:MS_ISS.split("/")[3], oid:"boss-object", aud: "ms-client", sub: "ms-sub-1", preferred_username: "Boss@Hotel.example", nonce: n, iat: now(), exp: now() + 600 });
  const gClaims = (n: string) => ({ iss: G_ISS, aud: "g-client", sub: "g-sub-1", email: "boss@hotel.example", email_verified: true, hd: "hotel.example", nonce: n, iat: now(), exp: now() + 600 });

  /** Runs start → provider → callback and returns the fragment the browser lands on. */
  async function signIn(provider: Provider["id"], token: (nonce: string) => string, o: { cookie?: string } = {}) {
    const start = await ctx.app.inject({ method: "GET", url: `/api/auth/sso/${provider}/start` });
    expect(start.statusCode).toBe(302);
    const at = new URL(String(start.headers.location));
    nonce = at.searchParams.get("nonce")!;
    mint = token;
    const cookie = o.cookie ?? String(start.headers["set-cookie"]).split(";")[0];
    const done = await ctx.app.inject({
      method: "GET",
      url: `/api/auth/sso/callback?code=the-code&state=${encodeURIComponent(at.searchParams.get("state")!)}`,
      headers: { cookie },
    });
    expect(done.statusCode).toBe(302);
    const landed = new URL(String(done.headers.location));
    expect(landed.origin + landed.pathname).toBe(`${HUB}/fleet`);
    return { fragment: landed.hash.slice(1), authorize: at };
  }
  // A hub session must have passed an authenticator code.
  async function adminSession() {
    const u = await ctx.store.create({ username: "admin2", displayName: "Admin", passwordHash: "scrypt$00$00", role: "ADMINISTRATOR" });
    await ctx.store.update(u.id, { mfaSecret: "sealed" });
    return ctx.app.jwt.sign({ sub: u.id, username: u.username, role: u.role, version: credentialVersion(u), mfa: true });
  }
  return { ...ctx, boss, signIn, msClaims, gClaims, tokenRequests, adminSession };
}

describe("Work directory sign-in", () => {
  const directories=providersFromEnv({
    FLEET_OIDC_JUMPCLOUD_CLIENT_ID:"jump", FLEET_OIDC_JUMPCLOUD_CLIENT_SECRET:"jump-key",
    FLEET_OIDC_JUMPCLOUD_DOMAINS:"hotel.example",
    FLEET_OIDC_CUSTOM_CLIENT_ID:"custom", FLEET_OIDC_CUSTOM_CLIENT_SECRET:"custom-key",
    FLEET_OIDC_CUSTOM_DOMAINS:"hotel.example", FLEET_OIDC_CUSTOM_ISSUER:"https://directory.example/staff",
    FLEET_OIDC_CUSTOM_SUBJECTS:JSON.stringify({"boss@hotel.example":"pinned"})
  });
  it.each(directories)("accepts invited $label staff and requires MFA",async provider=>{
    const {signIn,gClaims,boss,store,tokenRequests}=await hub(directories);
    const claims=(n:string)=>({...gClaims(n),iss:provider.issuer,aud:provider.clientId,sub:"pinned",email_verified:provider.id==="jumpcloud"});
    for(const bad of [{email:"boss@other.example"},{iss:"https://other.example"},{azp:"other"},
        provider.id==="jumpcloud"?{email_verified:false}:{sub:"wrong",email_verified:true}]){
      expect((await signIn(provider.id,n=>idToken({...claims(n),...bad}))).fragment).toBe("sso_error=failed");
    }
    expect((await signIn(provider.id,n=>idToken(claims(n)))).fragment).toMatch(/^sso=/);
    expect((await store.findById(boss.id))?.ssoProvider).toBe(provider.id);
    expect(tokenRequests.at(-1)?.get("client_secret")).toBe(provider.clientSecret);
  });

  it("binds each invitation once",async()=>{
    const {store,boss}=await hub();
    const result=await Promise.all(["first","second"].map(sub=>store.linkSso(boss.id,boss.email!,"google",sub)));
    expect(result.filter(Boolean)).toHaveLength(1);
  });
  it("sends PKCE, links the invited account by directory ID and still asks for an authenticator code", async () => {
    const { app, store, boss, signIn, msClaims, tokenRequests } = await hub();
    const { fragment, authorize } = await signIn("microsoft", (n) => idToken(msClaims(n)));
    expect(authorize.searchParams.get("redirect_uri")).toBe(`${HUB}/casting-api/api/auth/sso/callback`);
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    const verifier = tokenRequests[0].get("code_verifier")!;
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(authorize.searchParams.get("code_challenge"));
    expect(tokenRequests[0].get("client_secret")).toBe("ms-secret");

    expect(fragment).toMatch(/^sso=/);
    expect((await store.findById(boss.id))).toMatchObject({ ssoProvider: "microsoft", ssoSubject: "ms-sub-1" });
    const ticket = fragment.slice(4);
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: bearer(ticket) })).statusCode).toBe(401);

    const step = (await app.inject({ method: "POST", url: "/api/auth/mfa/challenge", payload: { ticket } })).json();
    expect(step.mfa).toBe("setup");
    const secret = Buffer.from(JSON.parse(Buffer.from(step.ticket.split(".")[1], "base64url").toString()).setup, "base64url");
    const done = await app.inject({ method: "POST", url: "/api/auth/mfa", payload: { ticket: step.ticket, code: totp(secret, stepAt(Date.now())) } });
    expect(done.statusCode).toBe(200);
    expect(done.json().user).toMatchObject({ username: "boss", ssoLinked: true, mfaEnabled: true });
  });

  it("accepts a permitted Google Workspace account", async () => {
    const { signIn, gClaims } = await hub();
    expect((await signIn("google", (n) => idToken(gClaims(n)))).fragment).toMatch(/^sso=/);
  });

  it("turns away accounts nobody invited, and never takes over an account linked to someone else", async () => {
    const { signIn, msClaims } = await hub();
    expect((await signIn("microsoft", (n) => idToken({ ...msClaims(n), oid:"another-object" }))).fragment).toBe("sso_error=not_invited");
    expect((await signIn("microsoft", (n) => idToken(msClaims(n)))).fragment).toMatch(/^sso=/);
    expect((await signIn("microsoft", (n) => idToken({ ...msClaims(n), sub: "ms-sub-2" }))).fragment).toBe("sso_error=not_invited");
  });

  it.each([
    ["a signature from another key", (c: object) => idToken(c, { key: stranger })],
    ["an unsigned token", (c: object) => `${enc({ alg: "none", kid: "k1" })}.${enc(c)}.`],
    ["an HMAC token", (c: object) => idToken(c, { header: { alg: "HS256", kid: "k1" } })],
    ["an unknown key", (c: object) => idToken(c, { header: { alg: "RS256", kid: "k9" } })],
  ])("rejects %s", async (_name, make) => {
    const { signIn, msClaims } = await hub();
    expect((await signIn("microsoft", (n) => make(msClaims(n)))).fragment).toBe("sso_error=failed");
  });

  it.each([
    ["another tenant", {tid:"unapproved"}],
    ["another audience", { aud: "someone-else" }],
    ["another issuer", { iss: "https://login.microsoftonline.com/other/v2.0" }],
    ["an expired token", { exp: Math.floor(Date.now() / 1000) - 3600 }],
    ["another nonce", { nonce: "replayed" }],
  ])("rejects %s", async (_name, change) => {
    const { signIn, msClaims } = await hub();
    expect((await signIn("microsoft", (n) => idToken({ ...msClaims(n), ...change }))).fragment).toBe("sso_error=failed");
  });

  it("rejects Google accounts outside the Workspace domain or with unverified email", async () => {
    const { signIn, gClaims } = await hub();
    expect((await signIn("google", (n) => idToken({ ...gClaims(n), hd: "gmail.com" }))).fragment).toBe("sso_error=failed");
    expect((await signIn("google", (n) => idToken({ ...gClaims(n), hd: undefined }))).fragment).toBe("sso_error=failed");
    expect((await signIn("google", (n) => idToken({ ...gClaims(n), email_verified: false }))).fragment).toBe("sso_error=failed");
  });

  it("only finishes in the browser that started", async () => {
    const { signIn, msClaims } = await hub();
    expect((await signIn("microsoft", (n) => idToken(msClaims(n)), { cookie: "fleet_sso=someone-elses" })).fragment).toBe("sso_error=expired");
    expect((await signIn("microsoft", (n) => idToken(msClaims(n)), { cookie: "" })).fragment).toBe("sso_error=expired");
  });

  it("refuses disabled accounts", async () => {
    const { signIn, msClaims, store, boss } = await hub();
    await store.update(boss.id, { active: false });
    expect((await signIn("microsoft", (n) => idToken(msClaims(n)))).fragment).toBe("sso_error=disabled");
  });
});

describe("accounts without password sign-in", () => {
  it("are created with an email and no password, and refuse the password form", async () => {
    const { app, adminSession } = await hub();
    const token = await adminSession();
    const create = (payload: object) => app.inject({ method: "POST", url: "/api/users", headers: bearer(token), payload });
    const base = { username: "desk", displayName: "Desk", role: "VIEWER", fleetAccess: { mode: "all" } };
    expect((await create({ ...base, passwordLogin: false })).statusCode).toBe(400);
    expect((await create({ ...base, passwordLogin: false, email: "boss@hotel.example" })).statusCode).toBe(409);
    const made = await create({ ...base, passwordLogin: false, email: "Desk@Hotel.example" });
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({ email: "desk@hotel.example", passwordLogin: false, ssoLinked: false });
  });

  it("answer a correct password with a pointer to work directory", async () => {
    const { app, store, boss } = await hub();
    await store.update(boss.id, { passwordLogin: false });
    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "boss", password: "hub-admin-password" } });
    expect(res.statusCode).toBe(403);
    expect(res.json().message).toBe("Sign in through your work identity provider.");
  });

  it("can't be set up on a hub without work directory configured, or on a hotel console", async () => {
    const key = mfaKey("test-mfa-key-of-at-least-32-chars!");
    for (const opts of [{ fleet: true, mfaKey: key }, {}]) {
      const { app, tokenFor } = await buildTestApp((a) => registerUserRoutes(a, opts));
      const { token, user } = await tokenFor("ADMINISTRATOR");
      const session = opts.mfaKey ? app.jwt.sign({ sub: user.id, username: user.username, role: user.role, version: credentialVersion(user), mfa: true }) : token;
      if (opts.mfaKey) await app.users.update(user.id, { mfaSecret: "sealed" });
      const res = await app.inject({
        method: "POST", url: "/api/users", headers: bearer(session),
        payload: { username: "x", displayName: "X", role: "ADMINISTRATOR", email: "x@hotel.example", passwordLogin: false },
      });
      expect(res.statusCode).toBe(400);
    }
  });

  it("unlinks the provider when an administrator changes the email", async () => {
    const { app, store, boss, adminSession } = await hub();
    await store.update(boss.id, { ssoProvider: "microsoft", ssoSubject: "ms-sub-1" });
    const token = await adminSession();
    const res = await app.inject({ method: "PATCH", url: `/api/users/${boss.id}`, headers: bearer(token), payload: { email: "new@hotel.example" } });
    expect(res.statusCode).toBe(403); // A single operator cannot relink an administrator.
    const target = await store.create({ username: "reader", displayName: "Viewer", role: "VIEWER", passwordHash: "unused" });
    await store.update(target.id, { ssoProvider: "microsoft", ssoSubject: "ms-sub-2" });
    const updated = await app.inject({ method: "PATCH", url: "/api/users/" + target.id, headers: bearer(token), payload: { email: "new@hotel.example" } });
    expect(updated.json()).toMatchObject({ email: "new@hotel.example", ssoLinked: false });
  });
});

describe("provider settings", () => {
  it("normalizes directory invitations and supports regional JumpCloud",()=>{
    const [ms,jump]=providersFromEnv({FLEET_OIDC_MICROSOFT_TENANT:"hotel.example",FLEET_OIDC_MICROSOFT_CLIENT_ID:"app",
      FLEET_OIDC_MICROSOFT_CLIENT_SECRET:"private",FLEET_OIDC_MICROSOFT_OBJECT_IDS:JSON.stringify({"Boss@hotel.example":"boss-object"}),
      FLEET_OIDC_JUMPCLOUD_CLIENT_ID:"app",FLEET_OIDC_JUMPCLOUD_CLIENT_SECRET:"private",
      FLEET_OIDC_JUMPCLOUD_DOMAINS:"hotel.example",FLEET_OIDC_JUMPCLOUD_REGION:"EU"});
    expect(ms.invitations?.get("boss-object")).toBe("boss@hotel.example");
    expect(jump.issuer).toBe("https://oauth.id.eu.jumpcloud.com/");
  });
  it("needs a single tenant, Google domains and an HTTPS origin", () => {
    expect(() => providersFromEnv({ FLEET_OIDC_MICROSOFT_TENANT: "common", FLEET_OIDC_MICROSOFT_CLIENT_ID: "a", FLEET_OIDC_MICROSOFT_CLIENT_SECRET: "b" })).toThrow();
    expect(() => providersFromEnv({ FLEET_OIDC_GOOGLE_CLIENT_ID: "a", FLEET_OIDC_GOOGLE_CLIENT_SECRET: "b" })).toThrow();
    expect(providersFromEnv({ FLEET_OIDC_MICROSOFT_TENANT: "contoso.onmicrosoft.com", FLEET_OIDC_MICROSOFT_CLIENT_ID: "a" })).toEqual([]);
    expect(publicOrigin("https://hub.example")).toBe("https://hub.example");
    expect(publicOrigin("http://localhost:3080")).toBe("http://localhost:3080");
    expect(() => publicOrigin("http://hub.example")).toThrow();
    expect(() => publicOrigin("https://hub.example/fleet")).toThrow();
    expect(() => publicOrigin(undefined)).toThrow();
  });
});
