import test from "node:test";
import assert from "node:assert/strict";
import { createProxy } from "../src/app.js";

const mapping = { roomNumber: "204", chromecastIp: "192.0.2.2" };
const session = "abcdefghijklmnop";
const valid = { ...mapping, authorized: true, expiresAt: new Date(Date.now() + 60000).toISOString() };
const lookup = { url: "/api/proxy/discovery/" + session,
  headers: { "x-guest-device-id": "a&phone", authorization: "Bearer proof" } };

test("cold proxy revalidates every lookup, including after checkout", async t => {
  let calls = 0;
  const { app, address } = createProxy({ backendUrl: "http://backend:4000", sharedSecret: "test", request: async (url, init) => {
    assert.equal(String(url), "http://backend:4000/api/sessions/" + session + "/authorize-proxy?guestDeviceId=a%26phone");
    assert.deepEqual(init?.headers, { Authorization: "Bearer proof" });
    assert.equal(init?.redirect, "error");
    assert.ok(init?.signal);
    return ++calls === 1 ? Response.json(valid) : new Response(null, { status: 403 });
  } });
  t.after(() => app.close());
  assert.equal((await app.inject({ url: lookup.url })).statusCode, 401);
  const first = await app.inject(lookup);
  assert.deepEqual(first.json(), mapping);
  assert.equal(first.headers["cache-control"], "no-store");
  assert.equal(await address("chromecast-204.local"), undefined);
  assert.equal((await app.inject(lookup)).statusCode, 401);
  assert.equal(calls, 2);
});

test("registration alone never authorizes discovery and errors never reuse a previous answer", async t => {
  const replies = [Response.json(valid), Response.json({ ...valid, authorized: false }),
    Response.json({ ...valid, chromecastIp: "invalid" }), Response.json({ ...valid, expiresAt: new Date(0) }),
    new Response(null, { status: 404 }), new Response(null, { status: 500 })];
  const { app } = createProxy({ backendUrl: "http://backend", sharedSecret: "test",
    request: async () => { const r = replies.shift(); if (!r) throw Error("timeout"); return r; } });
  t.after(() => app.close());
  const registration = { method: "POST" as const, url: "/api/proxy/register", payload: { ...mapping, guestSessionId: session } };
  assert.equal((await app.inject(registration)).statusCode, 401);
  assert.equal((await app.inject({ ...registration, headers: { "x-proxy-secret": "test" } })).statusCode, 200);
  for (const status of [200,503,503,401,401,503,503]) assert.equal((await app.inject(lookup)).statusCode, status);
});

test("isolated responder requires current authorization and forgets revoked proof", async t => {
  let calls = 0;
  const { app, address } = createProxy({ backendUrl: "http://backend", sharedSecret: "test", isolatedRoom: "204",
    request: async () => ++calls < 3 ? Response.json(valid) : new Response(null, { status: 401 }) });
  t.after(() => app.close());
  const name = "chromecast-204.local";
  assert.equal(await address(name), undefined);
  await app.inject(lookup);
  assert.equal(await address("chromecast-205.local"), undefined);
  assert.equal(await address(name), mapping.chromecastIp);
  assert.equal(await address(name), undefined);
  assert.equal(await address(name), undefined);
  assert.equal(calls, 3);
});

test("only pages served by this machine can read the proxy", async t => {
  const { app } = createProxy({ backendUrl: "http://backend:4000", sharedSecret: "test" });
  t.after(() => app.close());
  const allowed = async (origin: string) =>
    (await app.inject({ url: "/health", headers: { origin, host: "10.0.0.5:4100" } })).headers["access-control-allow-origin"];
  assert.equal(await allowed("http://10.0.0.5:5173"), "http://10.0.0.5:5173");
  assert.equal(await allowed("https://evil.example"), undefined);
  assert.equal(await allowed("null"), undefined);
});
