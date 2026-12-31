import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient, type ExpressBill } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { bearer, buildTestApp } from "./helpers.js";
import { registerExpress } from "../src/guest-services/express.js";
import { testCheckout, verifySession } from "../src/guest-services/stripe.js";
import { registerTvRoom } from "../src/guest-services/room-state.js";
import { hashToken } from "../src/guest-services/token.js";

function session(b: ExpressBill) {
  const id = "cs_test_" + b.id.replaceAll("-", "");
  return { id, mode: "payment", livemode: false, amount_total: b.amountCents, currency: "aud", status: "open",
    payment_status: "unpaid", client_reference_id: b.id, payment_intent: null,
    expires_at: Math.floor(b.createdAt.getTime() / 1000) + 2400, url: "https://checkout.stripe.com/c/pay/" + id + "#demo" };
}

it("pins the server amount, idempotency key, scheme and test account", async () => {
  const bill = { id: "bill", amountCents: 12500, currency: "AUD", createdAt: new Date() } as ExpressBill;
  const fake = vi.fn(async (_: string, init: RequestInit) => {
    expect(init.headers).toMatchObject({ "Idempotency-Key": "express-bill" });
    expect((init.body as URLSearchParams).get("line_items[0][price_data][unit_amount]")).toBe("12500");
    return Response.json(session(bill));
  });
  const success = "https://hotel.example/thanks";
  expect(testCheckout("sk_live_fake", success)).toBeNull();
  expect(testCheckout("sk_test_fake", "http://insecure.example")).toBeNull();
  const stripe = testCheckout("sk_test_fake", success, fake as typeof fetch)!;
  expect(verifySession(bill, await stripe(bill, false)).id).toBe("cs_test_bill");
  // Stripe's own test server refuses a cancellation without a form header.
  const cancel = vi.fn(async (_: string, _init: RequestInit) => Response.json(session(bill)));
  await testCheckout("sk_test_fake", success, cancel as typeof fetch)!({ ...bill, sessionId: "cs_test_bill" }, true);
  expect(new Request("http://localhost", cancel.mock.calls[0]![1]).headers.get("content-type")).toContain("application/x-www-form-urlencoded");
  for (const bad of [{ url: "https://checkout.stripe.com.example.org" }, { livemode: true }, { amount_total: 1 },
    { currency: "usd" }, { client_reference_id: "other" }, { status: "expired", payment_status: "paid", expires_at: 1 }])
    expect(() => verifySession(bill, { ...session(bill), ...bad })).toThrow();
});

// Requires a migrated disposable PostgreSQL database. No request goes to Stripe.
it.runIf(process.env.EXPRESS_TEST_DATABASE_URL)("serializes competing desk actions, survives a restart and isolates stays", async () => {
  const db = new PrismaClient({ datasourceUrl: process.env.EXPRESS_TEST_DATABASE_URL });
  const secret = randomBytes(32).toString("hex");
  const room = await db.room.create({ data: { roomNumber: randomUUID(), pairingCode: "4321", pairingCodeUntil: new Date(),
    guestDisplayName: "Test", chromecastIp: "192.0.2.20", tvs: { create: { label: "TV", tokenHash: hashToken(secret) } } } });
  let status = "open", expired = 0;
  const setup = async () => {
    let worker!: ReturnType<typeof registerExpress>;
    const context = await buildTestApp(app => {
      const code = async () => "AUD";
      worker = registerExpress(app, db, code, async (bill, expire) => {
        if (expire) expired++;
        if (status === "offline") throw new Error("Offline");
        return { ...session(bill), status: expire ? "expired" : status === "open" ? "open" : "complete",
          ...(status === "paid" && { payment_status: "paid", payment_intent: "pi_" + bill.id }) };
      });
      registerTvRoom(app, db, code, undefined, worker.forTv);
    });
    const { app, tokenFor } = context;
    const headers = bearer((await tokenFor("FRONT_DESK")).token);
    const path = "/api/wifi/express";
    const post = (payload?: object, suffix = "", auth = headers) => app.inject({ method: "POST", url: path + suffix, headers: auth, payload });
    const tv = async () => (await app.inject({ url: "/api/tv/room", headers: { "x-room-tv": secret } })).json();
    const advance = async () => {
      await db.expressBill.updateMany({ where: { roomId: room.id }, data: { nextCheck: new Date(0) } });
      await worker.reconcile();
    };
    return { app, post, tv, advance, tokenFor, desk: () => app.inject({ url: path, headers }) };
  };
  let ctx = await setup();
  const bill = { stayId: room.stayId, roomId: room.id, folio: "F-12", amountCents: 4790, currency: "AUD" };
  try {
    expect((await ctx.post(bill, "", bearer((await ctx.tokenFor("VIEWER")).token))).statusCode).toBe(403);
    expect((await ctx.post({ ...bill, amountCents: 0 })).statusCode).toBe(400);
    expect((await ctx.post({ ...bill, stayId: "previous" })).statusCode).toBe(409);
    const results = await Promise.all([ctx.post(bill), ctx.post(bill)]);
    expect(results.map(r => r.statusCode).sort()).toEqual([202, 409]);
    const id = results.find(r => r.statusCode === 202)!.json().id;
    expect((await ctx.tv()).express.url).toContain("https://checkout.stripe.com/");
    expect((await ctx.desk()).body).not.toContain("checkout.stripe.com");
    expect((await ctx.post(undefined, "/" + id + "/posted")).statusCode).toBe(409);
    await ctx.app.close();
    ctx = await setup();
    status = "offline"; await ctx.advance();
    expect((await ctx.tv()).express).toBeUndefined();
    status = "processing"; await ctx.advance();
    expect((await ctx.tv()).express.state).toBe("PENDING");
    status = "paid"; await ctx.advance();
    expect((await ctx.tv()).express).toMatchObject({ state: "PAID", url: null });
    expect((await ctx.post(undefined, "/" + id + "/posted")).statusCode).toBe(200);
    expect((await ctx.post(bill)).statusCode).toBe(409);
    status = "open";
    bill.stayId = randomUUID();
    await db.room.update({ where: { id: room.id }, data: { stayId: bill.stayId } });
    expect((await ctx.tv()).express).toBeUndefined();
    expect((await ctx.post(bill)).statusCode).toBe(409);
    const { resetId } = await ctx.tv();
    expect((await ctx.app.inject({ method: "POST", url: "/api/tv/room/reset",
      headers: { "x-room-tv": secret }, payload: { resetId } })).statusCode).toBe(200);
    const retry = await ctx.post(bill);
    expect(retry.statusCode).toBe(202);
    expect((await ctx.post(undefined, "/" + retry.json().id + "/cancel")).statusCode).toBe(200);
    await ctx.advance();
    expect((await ctx.post(bill)).statusCode).toBe(202);
    await db.room.update({ where: { id: room.id }, data: { stayId: randomUUID() } });
    await ctx.advance();
    expect(expired).toBe(2);
    expect((await ctx.tv()).express).toBeUndefined();
  } finally {
    await ctx.app.close();
    await db.expressBill.deleteMany({ where: { roomId: room.id } });
    await db.room.delete({ where: { id: room.id } });
    await db.$disconnect();
  }
}, 20_000);
