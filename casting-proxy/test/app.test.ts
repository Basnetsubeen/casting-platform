import test from "node:test";
import { createServer } from "node:http";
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
    assert.deepEqual(init?.headers, { Authorization: "Bearer proof", "x-proxy-secret": "test", "x-cast-client-ip": "127.0.0.1" });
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

test("revalidates once after a transit socket reset and respects checkout during recovery", async t => {
  for (const expired of [false, true]) {
    const calls: string[] = [];
    const { app } = createProxy({ backendUrl: "http://backend", sharedSecret: "test", request: async (url, init) => {
      calls.push(String(url));
      assert.equal((init?.headers as Record<string,string>).Authorization, "Bearer proof");
      if (calls.length === 1) throw new TypeError("fetch failed", { cause: { code: "UND_ERR_SOCKET" } });
      return expired ? new Response(null, { status: 410 }) : Response.json(valid);
    } });
    t.after(() => app.close());
    const result = await app.inject(lookup);
    assert.equal(result.statusCode, expired ? 401 : 200);
    assert.equal(calls.length, 2);
    assert.equal(calls[1], calls[0] + "&retry=1");
    if (expired) assert.ok(!result.body.includes(mapping.chromecastIp));
  }
});

test("never amplifies an explicit retry or retries denied requests", async t => {
  let calls = 0;
  const { app } = createProxy({ backendUrl: "http://backend", sharedSecret: "test", request: async () => {
    if (++calls === 1) return new Response(null, { status: 403 });
    throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
  } });
  t.after(() => app.close());
  assert.equal((await app.inject(lookup)).statusCode, 401);
  assert.equal((await app.inject({ ...lookup, url: lookup.url + "?retry=1" })).statusCode, 503);
  assert.equal(calls, 2);
  assert.equal((await app.inject(lookup)).statusCode, 503);
  assert.equal(calls, 4);
});

test("a stalled authorization cannot bypass the second identity check", async t => {
  let calls = 0;
  const { app } = createProxy({
    backendUrl: "http://backend", sharedSecret: "test", request: async (url, init) => {
      if (++calls === 1) {
        await new Promise<void>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
        });
      }
      assert.equal(new URL(String(url)).searchParams.get("retry"), "1");
      return new Response(null, {status: 403});
    },
  });
  t.after(() => app.close());
  const guard = setTimeout(() => {}, 5000);
  t.after(() => clearTimeout(guard));
  const result = await app.inject(lookup);
  assert.equal(result.statusCode, 401);
  assert.equal(calls, 2);
  assert.ok(!result.body.includes(mapping.chromecastIp));
});

test("a second stalled path gets one bounded recheck and honours a checkout", async t => {
  let calls = 0;
  const server = createServer((req, res) => {
    calls++;
    if (calls === 1) { req.socket.destroy(); return; }
    if (calls === 2) { res.writeHead(200); res.write("{"); return; }
    res.writeHead(410);
    res.end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const { app } = createProxy({ backendUrl: "http://127.0.0.1:" + address.port, sharedSecret: "test" });
  t.after(() => app.close());
  const result = await app.inject(lookup);
  assert.equal(result.statusCode, 401);
  assert.equal(calls, 3);
  assert.ok(!result.body.includes(mapping.chromecastIp));
});

test("a fresh connection after a path reset cannot follow a redirect or replay an expired authorization", async t => {
  let retryStatus = 200;
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(req.url!);
    if (!req.url?.endsWith("&retry=1")) { req.socket.destroy(); return; }
    res.writeHead(retryStatus, { Location: "/not-authorized", "Content-Type": "application/json" });
    res.end(JSON.stringify(valid));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const { app } = createProxy({ backendUrl: "http://127.0.0.1:" + address.port, sharedSecret: "test" });
  t.after(() => app.close());
  for (const [status, expected] of [[200, 200], [302, 503], [410, 401]]) {
    retryStatus = status;
    const result = await app.inject(lookup);
    assert.equal(result.statusCode, expected);
    if (status !== 200) assert.ok(!result.body.includes(mapping.chromecastIp));
  }
  assert.equal(seen.length, 6);
  assert.ok(seen.every(path => path.startsWith("/api/sessions/" + session + "/authorize-proxy?")));
});

test("rechecks authorisation after an old socket resets and the new path is briefly unreachable", async t => {
  let calls = 0;
  const { app } = createProxy({ backendUrl: "http://backend", sharedSecret:"test", request:async url=>{
    if (++calls === 1) throw new TypeError("fetch failed", {cause:{code:"UND_ERR_SOCKET"}});
    assert.equal(new URL(String(url)).searchParams.get("retry"), "1");
    if (calls === 2) throw Object.assign(Error("route down"), {code:"EHOSTUNREACH"});
    return new Response(null, {status:410});
  }});
  t.after(()=>app.close());
  const result = await app.inject(lookup);
  assert.equal(result.statusCode,401);
  assert.equal(calls,3);
  assert.ok(!result.body.includes(mapping.chromecastIp));
});
