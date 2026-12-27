import { describe, expect, it } from "vitest";
import { buildApp, buildResponder } from "../src/app.js";
import type { AllowEntry } from "../src/types.js";

function fakeEnforcer() {
  return {
    applied: false,
    last: null as AllowEntry[] | null,
    async apply(entries: AllowEntry[]) {
      this.last = entries;
      this.applied = true;
    },
    async counters() {
      return [{ mac: "aa:bb:cc:dd:ee:01", ip: "10.10.20.37", down: 10, up: 2 }];
    },
    async lookup(ip: string) {
      return ip === "10.10.20.37" ? "aa:bb:cc:dd:ee:01" : null;
    },
    async ipOf(mac: string) {
      return mac === "aa:bb:cc:dd:ee:01" ? "10.10.20.37" : null;
    },
  };
}

const good = { mac: "AA:BB:CC:DD:EE:01", ip: "10.10.20.37", downKbps: 10000, upKbps: 5000 };

describe("portal-service API", () => {
  it("distinguishes unavailable DHCP data from an empty lease snapshot",async()=>{
    const enforcer=fakeEnforcer();
    const old=buildApp({enforcer});
    expect((await old.inject("/guest-leases")).statusCode).toBe(503);
    await old.close();
    const app=buildApp({enforcer:{...enforcer,guestLeases:async()=>[]}});
    const answer=await app.inject("/guest-leases");
    expect(answer.json()).toEqual({leases:[]});
    expect(answer.headers["cache-control"]).toBe("no-store");
    await app.close();
  });
  it("reports not applied until the first allowlist arrives", async () => {
    const enforcer = fakeEnforcer();
    const app = buildApp({ enforcer });
    expect((await app.inject({ url: "/health" })).json()).toEqual({ ok: true, applied: false });

    const res = await app.inject({ method: "PUT", url: "/allowlist", payload: { entries: [good] } });
    expect(res.statusCode).toBe(204);
    expect(enforcer.last).toEqual([{ ...good, mac: "aa:bb:cc:dd:ee:01" }]);
    expect((await app.inject({ url: "/health" })).json()).toEqual({ ok: true, applied: true });
  });

  it.each([
    ["a bad MAC", { ...good, mac: "zz:bb:cc:dd:ee:01" }],
    ["an IP outside the guest subnet", { ...good, ip: "10.10.40.5" }],
    ["a rate under 100 kbit/s", { ...good, downKbps: 50 }],
  ])("refuses %s", async (_label, entry) => {
    const app = buildApp({ enforcer: fakeEnforcer() });
    const res = await app.inject({ method: "PUT", url: "/allowlist", payload: { entries: [entry] } });
    expect(res.statusCode).toBe(400);
  });

  it("refuses two entries for one IP", async () => {
    const app = buildApp({ enforcer: fakeEnforcer() });
    const res = await app.inject({ method: "PUT", url: "/allowlist", payload: { entries: [good, { ...good, mac: "aa:bb:cc:dd:ee:02" }] } });
    expect(res.statusCode).toBe(400);
  });

  it("answers 502 when applying fails", async () => {
    const enforcer = { ...fakeEnforcer(), apply: async () => { throw new Error("nft failed"); } };
    const res = await buildApp({ enforcer }).inject({ method: "PUT", url: "/allowlist", payload: { entries: [] } });
    expect(res.statusCode).toBe(502);
    expect(res.json().message).toContain("nft failed");
  });

  it("returns counters and looks up devices", async () => {
    const app = buildApp({ enforcer: fakeEnforcer() });
    expect((await app.inject({ url: "/counters" })).json().devices).toHaveLength(1);
    expect((await app.inject({ url: "/lookup?ip=10.10.20.37" })).json()).toEqual({ mac: "aa:bb:cc:dd:ee:01" });
    expect((await app.inject({ url: "/lookup?mac=AA:BB:CC:DD:EE:01" })).json()).toEqual({ ip: "10.10.20.37" });
    expect((await app.inject({ url: "/lookup?mac=aa:bb:cc:dd:ee:02" })).statusCode).toBe(404);
    const missing = await app.inject({ url: "/lookup?ip=10.10.20.99" });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().message).toBe("Unknown device");
  });
});

describe("responder", () => {
  const responder = buildResponder(() => "http://10.10.20.1:5173/?view=portal");

  it.each(["/hotspot-detect.html", "/generate_204", "/connecttest.txt", "/"])("redirects %s to the portal", async (url) => {
    const res = await responder.inject({ url, headers: { host: "captive.apple.com" } });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("http://10.10.20.1:5173/?view=portal");
  });

  it("serves the RFC 8908 captive portal API", async () => {
    const res = await responder.inject({ url: "/api/captive" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("application/captive+json");
    expect(res.json()).toEqual({ captive: true, "user-portal-url": "http://10.10.20.1:5173/?view=portal" });
  });
});

it("can stop the redirect listener while a guest has left an incomplete HTTP request", async () => {
  const { createConnection } = await import("node:net");
  const { once } = await import("node:events");
  const responder = buildResponder(() => "http://10.10.20.1/");
  const url = new URL(await responder.listen({ host: "127.0.0.1", port: 0 }));
  const accepted = once(responder.server, "connection");
  const client = createConnection(Number(url.port), url.hostname);
  try {
    await accepted;
    client.write("GET / HTTP/1.1\\r\\nHost: captive");
    await responder.close();
  } finally {
    client.destroy();
  }
}, 3000);
