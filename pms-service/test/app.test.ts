import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp, type PmsConfig } from "../src/app.js";
import { Outbox } from "../src/outbox.js";
import type { Adapter, Emit, LinkState } from "../src/types.js";

const fias = { mode: "listen", host: "", port: 5010, keepAliveSec: 30, charset: "utf-8" } as const;
const ohip = { gatewayUrl: "https://x.example", clientId: "id", clientSecret: "TOPSECRET", appKey: "k", hotelId: "H1", pollSec: 60 };

class Fake implements Adapter {
  state: LinkState = "connecting";
  started = false; stopped = false; resyncs = 0;
  constructor(public cfg: PmsConfig, public emit: Emit) {}
  start() { this.started = true; }
  async stop() { this.stopped = true; }
  status() { return { state: this.state, message: null, lastEventAt: null, lastResyncAt: null }; }
  resync() { this.resyncs++; }
  charges: unknown[] = [];
  async bill() { return { result: "ok" as const, items: [], balanceCents: 0, currency: null, more: false }; }
  told: unknown[] = [];
  roomStatus(s: unknown) { this.told.push(s); return this.state === "connected"; }
  left: unknown[] = [];
  async checkOut(s: unknown) { this.left.push(s); return { result: "accepted" as const }; }
  async charge(c: unknown) { this.charges.push(c); return { result: "posted" as const }; }
}

let dir: string, made: Fake[], outbox: Outbox;
const make = (tester?: any) => buildApp({ outbox, stateDir: dir, tester, makeAdapter: (c, e) => { const f = new Fake(c, e); made.push(f); return f; } });
beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "pms-"));
  made = [];
  outbox = new Outbox(path.join(dir, "outbox.jsonl"));
  await outbox.load();
});

describe("pms app", () => {
  it("passes on bills and check-outs, and never guesses without an interface", async () => {
    const app = make(), stay = { room: "101", reservationId: "R1" }, ask = async (url: string, payload: object) => { const r = await app.inject({ method: "POST", url, payload }); return [r.statusCode, r.json().result]; };
    expect([await ask("/bill", stay), await ask("/check-out", { ...stay, balanceCents: 0 })]).toEqual([[200, "unsent"], [200, "unsent"]]);
    await app.inject({ method: "PUT", url: "/config", payload: { adapter: "fias", fias: { mode: "connect", host: "127.0.0.1", port: 5010, keepAliveSec: 60, charset: "utf-8" } } });
    expect([await ask("/bill", stay), await ask("/check-out", { ...stay, balanceCents: 0 })]).toEqual([[200, "ok"], [200, "accepted"]]);
    expect(made[0].left).toEqual([{ ...stay, balanceCents: 0 }]);
    expect((await ask("/check-out", { ...stay, balanceCents: 1.5 }))[0]).toBe(400);
  });

  it("applies config and reports status", async () => {
    const app = make();
    expect((await app.inject({ method: "GET", url: "/status" })).json()).toMatchObject({ adapter: "none", state: "off", message: null });
    const r = await app.inject({ method: "PUT", url: "/config", payload: { adapter: "fias", fias } });
    expect(r.statusCode).toBe(204);
    expect(made[0].started).toBe(true);
    expect((await app.inject({ method: "GET", url: "/status" })).json()).toMatchObject({ adapter: "fias", state: "connecting" });
    expect(statSync(path.join(dir, "config.json")).mode & 0o777).toBe(0o600);
  });

  it("returns events after a sequence and trims on ack", async () => {
    const app = make();
    await app.inject({ method: "PUT", url: "/config", payload: { adapter: "fias", fias } });
    made[0].emit({ type: "resyncStart" });
    made[0].emit({ type: "resyncEnd", complete: true });
    const all = (await app.inject({ method: "GET", url: "/events" })).json().events;
    expect(all.map((e: any) => e.seq)).toEqual([1, 2]);
    expect((await app.inject({ method: "GET", url: "/events?after=1" })).json().events).toHaveLength(1);
    expect((await app.inject({ method: "GET", url: "/events?after=-1" })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/ack", payload: { seq: 1 } })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/events" })).json().events).toHaveLength(1);
    expect((await app.inject({ method: "POST", url: "/ack", payload: { seq: "x" } })).statusCode).toBe(400);
  });

  it("GET /events reports the high-water sequence, even when every event is acknowledged", async () => {
    const app = make();
    expect((await app.inject({ method: "GET", url: "/events" })).json()).toEqual({ events: [], hw: 0 });
    outbox.push({ type: "resyncStart" });
    outbox.push({ type: "resyncEnd", complete: true });
    await outbox.ack(2);
    expect((await app.inject({ method: "GET", url: "/events?after=2" })).json()).toEqual({ events: [], hw: 2 });
  });

  it("does not restart the adapter for an unchanged config", async () => {
    const app = make();
    await app.inject({ method: "PUT", url: "/config", payload: { adapter: "fias", fias } });
    await app.inject({ method: "PUT", url: "/config", payload: { adapter: "fias", fias: { ...fias } } });
    expect(made).toHaveLength(1);
    expect(made[0].stopped).toBe(false);
    await app.inject({ method: "PUT", url: "/config", payload: { adapter: "fias", fias: { ...fias, port: 5011 } } });
    expect(made).toHaveLength(2);
    expect(made[0].stopped).toBe(true);
  });

  it("rejects an invalid config with 400", async () => {
    const app = make();
    for (const payload of [{ adapter: "bogus" }, { adapter: "fias" }, { adapter: "fias", fias: { ...fias, port: 0 } }]) {
      const r = await app.inject({ method: "PUT", url: "/config", payload });
      expect(r.statusCode).toBe(400);
    }
    expect(made).toHaveLength(0);
  });

  it("refuses resync with no adapter", async () => {
    const app = make();
    const r = await app.inject({ method: "POST", url: "/resync" });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ message: "No PMS interface is running" });
    await app.inject({ method: "PUT", url: "/config", payload: { adapter: "fias", fias } });
    expect((await app.inject({ method: "POST", url: "/resync" })).statusCode).toBe(202);
    expect(made[0].resyncs).toBe(1);
  });

  it("serialises overlapping config changes", async () => {
    const app = make();
    const other = { ...fias, port: 5011 };
    const rs = await Promise.all([
      app.inject({ method: "PUT", url: "/config", payload: { adapter: "fias", fias } }),
      app.inject({ method: "PUT", url: "/config", payload: { adapter: "fias", fias: other } }),
    ]);
    expect(rs.map((r) => r.statusCode)).toEqual([204, 204]);
    const live = made.filter((m) => m.started && !m.stopped);
    expect(live).toHaveLength(1);
    expect(JSON.parse(readFileSync(path.join(dir, "config.json"), "utf8"))).toEqual({ adapter: "fias", fias: live[0].cfg.adapter === "fias" ? live[0].cfg.fias : null });
  });

  it("survives a throwing adapter at startup and on PUT", async () => {
    await make().inject({ method: "PUT", url: "/config", payload: { adapter: "fias", fias } });
    const saved = readFileSync(path.join(dir, "config.json"), "utf8");
    const boom = () => { throw new Error("boom"); };
    const app = buildApp({ outbox, stateDir: dir, makeAdapter: boom });
    expect((await app.inject({ method: "GET", url: "/status" })).json().adapter).toBe("none");
    const r = await app.inject({ method: "PUT", url: "/config", payload: { adapter: "fias", fias: { ...fias, port: 5012 } } });
    expect(r.statusCode).toBe(500);
    expect(r.json()).toEqual({ message: "Could not start the PMS interface" });
    expect(JSON.parse(readFileSync(path.join(dir, "config.json"), "utf8"))).toEqual({ adapter: "none" });
    expect(saved).toContain("fias");
    made = [];
    expect((await make().inject({ method: "GET", url: "/status" })).json().adapter).toBe("none");
    expect(made).toHaveLength(0);
  });

  it("resumes the saved config on start", async () => {
    await make().inject({ method: "PUT", url: "/config", payload: { adapter: "ohip", ohip } });
    made = [];
    const app = make();
    expect(made).toHaveLength(1);
    expect(made[0].started).toBe(true);
    expect((await app.inject({ method: "GET", url: "/status" })).json().adapter).toBe("ohip");
    writeFileSync(path.join(dir, "config.json"), "{garbage");
    made = [];
    make();
    expect(made).toHaveLength(0);
  });

  it("tests without starting the real adapter, and reuses a running listener", async () => {
    const tester = vi.fn(async () => ({ ok: true, message: "fine" }));
    const app = make(tester);
    expect((await app.inject({ method: "POST", url: "/test", payload: { adapter: "none" } })).statusCode).toBe(400);
    const r = await app.inject({ method: "POST", url: "/test", payload: { adapter: "ohip", ohip } });
    expect(r.json()).toEqual({ ok: true, message: "fine" });
    expect(made).toHaveLength(0);
    await app.inject({ method: "PUT", url: "/config", payload: { adapter: "fias", fias } });
    tester.mockClear();
    let t = await app.inject({ method: "POST", url: "/test", payload: { adapter: "fias", fias } });
    expect(t.json()).toEqual({ ok: false, message: "Waiting for IFC on port 5010" });
    made[0].state = "connected";
    t = await app.inject({ method: "POST", url: "/test", payload: { adapter: "fias", fias } });
    expect(t.json()).toEqual({ ok: true, message: "IFC is connected" });
    expect(tester).not.toHaveBeenCalled();
  });

  it("never returns or logs the OHIP secret", async () => {
    const spy = vi.spyOn(console, "log"), err = vi.spyOn(console, "error"), warn = vi.spyOn(console, "warn");
    const app = make();
    const outs = [
      await app.inject({ method: "PUT", url: "/config", payload: { adapter: "ohip", ohip } }),
      await app.inject({ method: "PUT", url: "/config", payload: { adapter: "ohip", ohip: { ...ohip, pollSec: -1 } } }),
      await app.inject({ method: "PUT", url: "/config", headers: { "content-type": "application/json" }, payload: `{"clientSecret":"TOPSECRET"` }),
      await app.inject({ method: "GET", url: "/status" }),
    ];
    for (const o of outs) expect(o.body).not.toContain("TOPSECRET");
    for (const s of [spy, err, warn]) expect(JSON.stringify(s.mock.calls)).not.toContain("TOPSECRET");
    expect(readFileSync(path.join(dir, "config.json"), "utf8")).toContain("TOPSECRET"); // persisted by design, mode 0600
  });
});
