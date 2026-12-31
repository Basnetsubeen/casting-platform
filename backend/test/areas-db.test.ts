import { PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import { DEFAULT_PORTAL_SETTINGS } from "../src/wifi.js";
import { PrismaWifiStore } from "../src/wifi-store.js";

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL;

it.skipIf(!url)("keeps areas, pages, promotions and charges in PostgreSQL", async () => {
  expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
  const db = new PrismaClient({ datasourceUrl: url }), store = new PrismaWifiStore(db), tag = Date.now().toString(36).toUpperCase();
  const made: { area?: string; page?: string; promo?: string; plan?: string; code?: string } = {};
  try {
    const plan = await store.createPlan({ name: "Fast " + tag, downKbps: 5000, upKbps: 5000, maxDevices: 2, durationMinutes: 60, priceCents: 1500, description: "Quick" });
    made.plan = plan.id;
    expect(plan).toMatchObject({ priceCents: 1500, description: "Quick" });
    const page = await store.createPortal({ name: "Club " + tag, design: { headline: "Club", translations: { fr: { headline: "Salon" } } } });
    made.page = page.id;
    const area = await store.createArea({ name: "Club " + tag, kind: "PUBLIC", bindings: [{ network: "vlan20", subnet: "10.20.0.0/24" }], portalId: page.id, methods: ["room", "code"], freePlanId: null, roomPlanIds: [plan.id], vip: [{ level: "GOLD", planId: plan.id }], rememberDays: 3, landingUrl: null, password: { every: "day", planId: plan.id }, secret: "s" });
    made.area = area.id;
    expect((await store.updateArea(area.id, { password: null, rememberDays: 0 })).password).toBeNull();
    expect((await store.areas()).find((a) => a.id === area.id)).toMatchObject({ bindings: [{ network: "vlan20", subnet: "10.20.0.0/24" }], vip: [{ level: "GOLD", planId: plan.id }], methods: ["room", "code"] });
    expect((await store.portals()).find((p) => p.id === page.id)?.design).toEqual({ headline: "Club", translations: { fr: { headline: "Salon" } } });

    const snapshot = await store.areas();
    await expect(store.commitBindings(snapshot, [
      { id: area.id, bindings: [] },
      { id: "missing-" + tag, bindings: area.bindings },
    ])).rejects.toThrow();
    expect((await store.areas()).find(a => a.id === area.id)?.bindings).toEqual(area.bindings);
    await store.updateArea(area.id, { rememberDays: 1 });
    expect(await store.commitBindings(snapshot, [{ id: area.id, bindings: [] }])).toBe(false);
    expect(await store.commitBindings(await store.areas(), [{ id: area.id, bindings: [] }])).toBe(true);
    expect((await store.areas()).find(a => a.id === area.id)?.bindings).toEqual([]);

    // Ten guests want the last three uses at the same moment.
    const promo = await store.createPromo({ code: "P" + tag, percentOff: 20, validUntil: new Date(Date.now() + 86_400_000), maxUses: 3, areaIds: [area.id] });
    made.promo = promo.id;
    expect((await Promise.all(Array.from({ length: 10 }, () => store.takePromo(promo.id)))).filter(Boolean)).toHaveLength(3);

    const [code] = await store.createCodes(["C" + tag], { kind: "GUEST", planId: plan.id, createdBy: "t", areaIds: [area.id] });
    made.code = code.id;
    expect(code.areaIds).toEqual([area.id]);
    const charge = await store.createCharge({ codeId: code.id, planId: plan.id, planName: plan.name, areaId: area.id, areaName: area.name, roomNumber: "101", reservationId: "R1", amountCents: 1200, currency: DEFAULT_PORTAL_SETTINGS.currency, promo: promo.code, state: "WAITING" });
    // Two senders race for one charge, and only one may send it.
    const won = await Promise.all([1, 2, 3].map(() => store.moveCharge(charge.id, ["WAITING"], { state: "SENDING", attempts: 1 })));
    expect(won.filter(Boolean)).toHaveLength(1);
    expect(await store.moveCharge(charge.id, ["WAITING"], { state: "POSTED" })).toBeNull();
    expect((await store.charges({ state: "SENDING" })).map((c) => c.id)).toContain(charge.id);

    const at = new Date(), mac = "02:00:00:00:00:77";
    for (const startedAt of [at, new Date(at.getTime() + 1000)]) await store.startSession({ mac, ip: "10.20.0.9", method: "TERMS", planId: plan.id, codeId: null, areaId: area.id, downKbps: 1, upKbps: 1, startedAt, expiresAt: startedAt });
    expect((await store.lastSession(mac, area.id))?.startedAt.getTime()).toBe(at.getTime() + 1000);
    expect(await store.lastSession(mac, "elsewhere")).toBeNull();
  } finally {
    if (made.area) await db.wifiSession.deleteMany({ where: { areaId: made.area } });
    if (made.code) { await db.wifiCharge.deleteMany({ where: { codeId: made.code } }); await db.wifiCode.delete({ where: { id: made.code } }); }
    if (made.promo) await store.deletePromo(made.promo);
    if (made.area) await store.deleteArea(made.area);
    if (made.page) await store.deletePortal(made.page);
    if (made.plan) await db.wifiPlan.delete({ where: { id: made.plan } });
    await db.$disconnect();
  }
});
