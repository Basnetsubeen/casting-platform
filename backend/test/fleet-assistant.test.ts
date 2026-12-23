import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { PrismaClient } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ask, prepare } from "../src/fleet/assistant.js";
import type { Row } from "../src/fleet/diagnose.js";
import type { Gateway } from "../src/fleet/gateway.js";
import { registerFleet } from "../src/fleet/routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const now = Date.now();
const down: Gateway = { at: now - 5000, light: "offline", internet: "down", latencyMs: null, hours: [], ports: [{ id: "port1", role: "WAN", light: "ok", speed: 1000, devices: 0, mbpsIn: 0, mbpsOut: 0 }],
  uplinks: [], problems: [{ id: "internet", level: "offline" }], heat: [], uptimeSeconds: 9000, release: "1.4.0", changedAt: null, pendingChange: false, inspection: null };
const row = (id: string, name: string, gateway: Gateway | null = down): Row => ({ id, name, region: "Harbour Coast", simulated: false, received: new Date(now - 9000), gateway });
const fine: Gateway = { ...down, light: "healthy", internet: "ok", latencyMs: 9, problems: [] };
const rows = [row("syd-01", "Seaview Hotel"), row("per-02", "Desert Inn", fine)];

/** Stands in for the Claude API: records what was sent and gives the answer a test chose. */
let sent: any[], reply: () => { status?: number; body: unknown }, base: string, stop: () => Promise<unknown>;
const message = (text: string, more = {}) => ({ body: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", stop_sequence: null, stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 10, output_tokens: 5 }, ...more } });
const answer = (change = {}) => message(JSON.stringify({ summary: "hotel-1 has lost its internet line.", causes: [{ hotel: "hotel-1", cause: "The provider’s line is down at hotel-1.", confidence: "high", evidence: ["hotel-1.f1"], checks: ["internet-down.1"] }], missing: ["No history for hotel-1."], ...change }));
beforeEach(async () => {
  sent = [];
  const server = createServer(async (req: IncomingMessage, res) => {
    let text = ""; for await (const part of req) text += part;
    sent.push({ url: req.url, headers: req.headers, body: JSON.parse(text), text });
    const { status = 200, body } = reply();
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  stop = () => new Promise((r) => server.close(r));
  process.env.FLEET_ASSISTANT_KEY = "test-key"; process.env.FLEET_ASSISTANT_URL = base;
  reply = () => answer();
});
afterEach(async () => { delete process.env.FLEET_ASSISTANT_KEY; delete process.env.FLEET_ASSISTANT_URL; await stop(); });

describe("fleet assistant", () => {
  it("sends no hotel name, region, ID or address, even when the question has them", async () => {
    await ask(prepare(rows, "Why is Seaview Hotel (syd-01) in Harbour Coast offline? Call 10.1.2.3, aa:bb:cc:dd:ee:ff or sam@example.com", now));
    expect(sent[0].text).not.toMatch(/seaview|syd-01|harbour|desert|per-02|10\.1\.2\.3|aa:bb|sam@/i);
    expect(sent[0].text).toContain("hotel-1");
    expect(sent[0].text).toContain("region-1");
  });

  it("knows a hotel by its short name, and leaves ordinary words alone", () => {
    const asked = (q: string, list = rows) => prepare(list, q, now).facts.question;
    expect(asked("Is seaview down because of the inn's provider?")).toBe("Is hotel-1 down because of the inn's provider?");
    expect(asked("Is the US site paused?", [{ ...rows[0], region: "US" }])).toBe("Is the region-1 site paused?");
    const twins = [row("a-01", "Seaview Hotel"), row("a-02", "Seaview Resort")];
    expect(asked("Is Seaview down? Seaview Resort is fine", twins)).toBe("Is a hotel down? hotel-1 is fine");
  });

  it("asks the newest model in the way it accepts", async () => {
    await ask(prepare(rows, "What is wrong?", now));
    const { url, headers, body } = sent[0];
    expect(url).toMatch(/^\/v1\/messages(\?beta=true)?$/);
    expect(headers.authorization).toBe("Bearer test-key");
    expect(headers["anthropic-beta"]).toContain("server-side-fallback-2026-07-01");
    expect(body).toMatchObject({ model: "claude-opus-5-6", fallbacks: "default", output_config: { effort: "medium", format: { type: "json_schema" } } });
    for (const key of ["temperature", "tool_choice", "tools", "thinking"]) expect(body).not.toHaveProperty(key);
  });

  it("gives the answer with real names, evidence in words and approved checks", async () => {
    expect(await ask(prepare(rows, "What is wrong?", now))).toEqual({
      source: "claude", summary: "Seaview Hotel has lost its internet line.", missing: ["No history for Seaview Hotel."],
      causes: [{ hotel: "syd-01", name: "Seaview Hotel", cause: "The provider’s line is down at Seaview Hotel.", confidence: "high",
        evidence: ["The internet doesn’t answer. Two unrelated internet addresses stopped answering."], checks: ["Restart the provider’s modem."] }],
    });
  });

  it("drops a cause that has no evidence, or that borrows another hotel’s", async () => {
    reply = () => answer({ causes: [{ hotel: "hotel-1", cause: "Hackers", confidence: "high", evidence: ["hotel-9.f4"], checks: [] }, { hotel: "hotel-2", cause: "Also down", confidence: "low", evidence: ["hotel-1.f1"], checks: ["run.this"] }] });
    expect(await ask(prepare(rows, "What is wrong?", now))).toEqual({ source: "unsupported" });
  });

  it("admits it when Claude refuses, runs out of room, answers badly or fails", async () => {
    const outcome = async (r: typeof reply) => { reply = r; return (await ask(prepare(rows, "What is wrong?", now))).source; };
    expect(await outcome(() => message("", { stop_reason: "refusal" }))).toBe("declined");
    expect(await outcome(() => message('{"summary":"cut', { stop_reason: "max_tokens" }))).toBe("unavailable");
    expect(await outcome(() => message("not json"))).toBe("unavailable");
    expect(await outcome(() => ({ status: 401, body: { type: "error", error: { type: "authentication_error", message: "no" } } }))).toBe("key");
    expect(await outcome(() => ({ status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "no" } } }))).toBe("unavailable");
  });

  it("asks about one hotel without losing what its neighbours show", () => {
    const { facts } = prepare([...rows, row("syd-03", "Cove Hotel")], "Why is it down?", now, "syd-01");
    expect(facts.hotels.map((h) => h.id)).toEqual(["hotel-1"]);
    expect(facts.patterns).toEqual([expect.objectContaining({ region: "region-1", hotels: ["hotel-1"], covers: 2 })]);
    expect(prepare([rows[0], row("syd-03", "Cove Hotel"), { ...rows[1], region: "Elsewhere" }], "Why?", now, "per-02").facts.patterns).toEqual([]);
  });

  it("puts the hotels with trouble and the ones named in the question first, and says how many were left out", () => {
    const many = [...Array.from({ length: 60 }, (_, i) => row("h-" + i, "House " + i, fine)), row("zz-1", "Zebra Lodge"), row("yy-1", "Yellow Lodge", fine)];
    const { facts } = prepare(many, "Is Yellow Lodge fine?", now);
    expect(facts.hotels).toHaveLength(30);
    expect(facts.totals).toMatchObject({ hotels: 62, notShown: 32 });
    expect(facts.question).toBe("Is hotel-1 fine?");
    expect(facts.hotels[1].findings).toHaveLength(1);
  });
});

describe("access", () => {
  const stored = rows.map((r) => ({ id: r.id, name: r.name, region: r.region, received: r.received, simulated: false, gateway: r.gateway }));
  const audit: any[] = [];
  const db = { $queryRaw: async () => stored, auditEvent: { create: async (e: any) => audit.push(e.data) } } as unknown as PrismaClient;
  const url = "/api/fleet/hotels/portfolio/gateways";

  it("lists every gateway with its findings to engineers, not to viewers, guests or site staff", async () => {
    const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db));
    try {
      expect((await app.inject({ url })).statusCode).toBe(401);
      for (const role of ["VIEWER", "FRONT_DESK", "SITE_STAFF"] as const) expect((await app.inject({ url, headers: bearer((await tokenFor(role)).token) })).statusCode).toBe(403);
      const res = (await app.inject({ url, headers: bearer((await tokenFor("IT_TECHNICIAN")).token) })).json();
      expect(res).toMatchObject({ total: 2, trouble: 1, unknown: 0, assistant: true, rows: [{ id: "syd-01", state: "offline", findings: [{ key: "internet-down" }] }, { id: "per-02", state: "healthy" }] });
      delete process.env.FLEET_ASSISTANT_KEY;
      const off = bearer((await tokenFor("ADMINISTRATOR")).token);
      expect((await app.inject({ url, headers: off })).json().assistant).toBe(false);
      expect((await app.inject({ method: "POST", url: "/api/fleet/hotels/portfolio/ask", headers: off, payload: { question: "What is wrong?" } })).statusCode).toBe(409);
    } finally { await app.close(); }
  });

  it("answers one question, records who asked but not the question, and limits how often", async () => {
    const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db));
    try {
      const headers = bearer((await tokenFor("IT_TECHNICIAN")).token);
      const post = (payload: object) => app.inject({ method: "POST", url: "/api/fleet/hotels/portfolio/ask", headers, payload });
      expect((await post({ question: "a" })).statusCode).toBe(400);
      expect((await post({ question: "x".repeat(501) })).statusCode).toBe(400);
      expect((await post({ question: "Why?", hotel: "not-mine" })).statusCode).toBe(404);
      audit.length = 0;
      expect((await post({ question: "Secret words here", hotel: "syd-01" })).json()).toMatchObject({ source: "claude" });
      expect(audit).toEqual([expect.objectContaining({ route: "/fleet/gateways/ask", target: "syd-01 · claude" })]);
      expect(JSON.stringify(audit)).not.toContain("Secret");
      const codes = [];
      for (let i = 0; i < 11; i++) codes.push((await post({ question: "Again?" })).statusCode);
      expect(codes.at(-1)).toBe(429);
    } finally { await app.close(); }
  });
});
