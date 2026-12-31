import { createHmac } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registerDeviceTasks, TaskRunner } from "../src/device-tasks.js";
import { registerGuestMessages } from "../src/guest-services/messages.js";
import { NotPrinted, registerKitchen } from "../src/guest-services/kitchen.js";
import { registerTill, tillHas } from "../src/guest-services/till.js";
import { registerOrders } from "../src/guest-services/orders.js";
import { registerTvRoom } from "../src/guest-services/room-state.js";
import { hashToken } from "../src/guest-services/token.js";
import { Answered } from "../src/public-post.js";
import { registerScreens } from "../src/screens.js";
import { bearer, buildTestApp } from "./helpers.js";

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL;

describe.skipIf(!url)("orders, messages, screens and waiting TV actions on PostgreSQL", () => {
  let db: PrismaClient, t: Awaited<ReturnType<typeof buildTestApp>>, desk: Record<string, string>, editor: Record<string, string>, viewer: Record<string, string>;
  let posts = true, room: { id: string; stayId: string }, token: string, menu: string, club: string, pie: string;
  let devices: { id: string; name: string; state: { status: string } }[] = [], sent: string[] = [], answer: { status: number; body: unknown } = { status: 200, body: { ok: true, message: "Restarted" } };
  const tag = "X" + Date.now().toString(36);
  const call = async (method: string, path: string) => {
    if (method === "GET" && path === "devices") return { status: 200, body: devices };
    if (method === "GET") return { status: 200, body: path.includes("tv9") ? [] : [{ key: "adb:reboot", label: "Restart" }] };
    sent.push(path);
    return answer;
  };
  let runner: TaskRunner, kitchen: ReturnType<typeof registerKitchen>, till: ReturnType<typeof registerTill>, clock = 0;
  let rung: { body: Record<string, unknown>; headers: Record<string, string> }[] = [], deaf: Error | null = null;
  let paper: string[] = [], jam: NotPrinted | null = null;
  const req = (method: string, path: string, payload?: object, headers = desk) => t.app.inject({ method: method as "GET", url: path, headers, payload });
  const tv = (command: object, stay = room.stayId) => req("POST", "/api/tv/room/actions", { stay, command }, { "x-room-tv": token });
  const state = async () => (await req("GET", "/api/tv/room", undefined, { "x-room-tv": token })).json();

  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    db = new PrismaClient({ datasourceUrl: url });
    t = await buildTestApp((app) => {
      app.decorate("media", { items: async () => [{ id: "pic", type: "IMAGE", isActive: true, uploaded: true }, { id: "song", type: "AUDIO", isActive: true, uploaded: true }] } as never);
      till = registerTill(app, db, async (_to, body, over) => { if (deaf) throw deaf; rung.push({ body: body as never, headers: over!.headers as never }); }, () => Date.now() + clock);
      registerOrders(app, db, async () => ({ currency: "AUD", posts }), (o) => till.bills(o));
      kitchen = registerKitchen(app, db, async (_to, data) => { if (jam) throw jam; paper.push(data.toString("latin1")); }, () => Date.now() + clock);
      registerTvRoom(app, db, async () => ({ currency: "AUD", posts }));
      registerGuestMessages(app, db);
      registerScreens(app, db);
      runner = registerDeviceTasks(app, db, call);
    });
    desk = bearer((await t.tokenFor("FRONT_DESK")).token); editor = bearer((await t.tokenFor("CONTENT_EDITOR")).token); viewer = bearer((await t.tokenFor("VIEWER")).token);
    token = "ab".repeat(32);
    room = await db.room.create({ data: { roomNumber: tag, chromecastIp: "", pairingCode: "0000", pairingCodeUntil: new Date(), guestDisplayName: "Ada", reservationId: "R1", tvs: { create: { label: "TV", tokenHash: hashToken(token) } } } });
    const m = await db.hotelMenu.create({ data: { name: tag, ordering: true, readyMinutes: 40, items: { create: [{ name: "Club", priceCents: 1850 }, { name: "Pie", priceCents: 900 }, { name: "Look only" }] } }, include: { items: true } });
    menu = m.id; club = m.items.find((i) => i.name === "Club")!.id; pie = m.items.find((i) => i.name === "Pie")!.id;
  });
  afterAll(async () => {
    await db.roomOrder.deleteMany({ where: { room: { roomNumber: tag } } });
    await db.wifiCharge.deleteMany({ where: { roomNumber: tag } });
    await db.hotelMenu.deleteMany({ where: { name: tag } });
    await db.room.deleteMany({ where: { roomNumber: tag } });
    await db.guestGroup.deleteMany({ where: { name: { startsWith: tag } } });
    await db.messageTemplate.deleteMany({ where: { name: { startsWith: tag } } });
    await db.lobbyScreen.deleteMany({ where: { name: { startsWith: tag } } });
    await db.screenShow.deleteMany({ where: { name: { startsWith: tag } } });
    await db.deviceTask.deleteMany({});
    await t.app.close(); await db.$disconnect();
  });
  beforeEach(async () => { posts = true; sent = []; await db.roomOrder.deleteMany({ where: { roomId: room.id } }); await db.wifiCharge.deleteMany({ where: { roomNumber: tag } }); });

  it("prints each order once in the kitchen it is for, and tells staff when it can't", async () => {
    const drinks = await db.hotelMenu.create({ data: { name: tag, ordering: true, items: { create: { name: "Tea", priceCents: 500 } } }, include: { items: true } });
    const order = async (id: string, totalCents: number) => { expect((await tv({ type: "order", lines: [{ id, qty: 1 }], totalCents })).statusCode).toBe(200); return (await state()).orders[0].id as string; };
    await order(pie, 900);
    const p = { name: "Hot kitchen", host: "10.10.40.30", port: 9100, menus: [menu], columns: 42 };
    expect((await req("PUT", "/api/ops/kitchen-printers", { printers: [p] })).statusCode).toBe(403);
    expect((await req("PUT", "/api/ops/kitchen-printers", { printers: [{ ...p, host: "8.8.8.8" }] }, editor)).statusCode).toBe(400);
    expect((await req("PUT", "/api/ops/kitchen-printers", { printers: [p] }, editor)).statusCode).toBe(204);
    await kitchen.round();
    expect(paper).toEqual([]); // Ordered before there was a printer.
    const one = await order(club, 1850); await order(drinks.items[0].id, 500);
    await kitchen.round(); await kitchen.round();
    expect(paper.length).toBe(1); expect(paper[0]).toContain("1 x Club"); expect(paper[0]).toContain("ROOM " + tag);
    // The guest takes it back: the kitchen hears that too, once.
    await tv({ type: "cancel-order", id: one });
    await kitchen.round(); await kitchen.round();
    expect(paper.length).toBe(2); expect(paper[1]).toContain("CANCELLED");
    // It goes quiet halfway: nothing is lost, and the next try says it may be a copy.
    jam = new NotPrinted("The printer stopped answering while it printed.", true);
    const two = await order(club, 1850);
    await kitchen.round();
    expect((await kitchen.review.list()).items).toEqual([]);
    clock = 3 * 60_000;
    expect((await kitchen.review.list()).items).toMatchObject([{ title: "Hot kitchen isn’t printing room orders", facts: [{}, { value: "1" }, {}] }]);
    expect((await req("POST", `/api/ops/orders/${two}/print`)).statusCode).toBe(502);
    jam = null; await kitchen.round();
    expect(paper.length).toBe(3); expect(paper[2]).toContain("MAY BE A COPY");
    expect((await kitchen.review.list()).items).toEqual([]);
    expect((await req("POST", `/api/ops/orders/${two}/print`)).statusCode).toBe(200);
    expect(paper[3]).toContain("COPY");
    // Staff told the kitchen themselves.
    jam = new NotPrinted("The printer is out of paper."); await order(club, 1850); await kitchen.round(); clock += 3 * 60_000;
    const [{ id }] = (await kitchen.review.list()).items; await kitchen.review.decide(id, "told", { id: "", name: "" }, "");
    jam = null; await kitchen.round();
    expect(paper.length).toBe(4);
    await db.siteConfig.deleteMany({ where: { id: "kitchen-printers" } }); clock = 0;
  });

  it("hands each order to the till once, signed, and never bills what the till bills", async () => {
    const admin = bearer((await t.tokenFor("ADMINISTRATOR")).token), order = async () => { expect((await tv({ type: "order", lines: [{ id: club, qty: 2 }], note: "No onion", totalCents: 3700 })).statusCode).toBe(200); return db.roomOrder.findFirstOrThrow({ where: { roomId: room.id }, orderBy: { number: "desc" } }); };
    const step = (id: string, state: string) => req("POST", `/api/ops/orders/${id}/state`, { state }), charges = () => db.wifiCharge.findMany({ where: { roomNumber: tag }, orderBy: { createdAt: "asc" } });
    await db.menuItemEntry.update({ where: { id: club }, data: { tillCode: "4711" } });
    const setup = { on: true, address: "https://till.example.com/orders?key=abc", bills: "till" };
    expect((await req("PUT", "/api/ops/till", setup, editor)).statusCode).toBe(403);
    expect((await req("PUT", "/api/ops/till", { ...setup, address: "http://till.example.com" }, admin)).statusCode).toBe(400);
    const { secret } = (await req("PUT", "/api/ops/till", setup, admin)).json();
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Neither the secret nor the key in the address is shown again.
    expect((await req("GET", "/api/ops/till")).body).not.toMatch(new RegExp(secret + "|abc"));
    expect((await req("PUT", "/api/ops/till", { on: true, bills: "till" }, admin)).json()).toEqual({ secret: null });

    const one = await order(); await till.round(); await till.round();
    expect(rung).toHaveLength(1);
    expect(rung[0].body).toMatchObject({ event: "order.placed", order: { id: one.id, number: one.number, room: tag, note: "No onion", currency: "AUD", total: 3700, bill: "till", lines: [{ code: "4711", name: "Club", quantity: 2, price: 1850 }] } });
    expect(JSON.stringify(rung[0].body)).not.toContain("Ada");
    const [, at, sum] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(rung[0].headers["x-signature"])!;
    expect(createHmac("sha256", secret).update(at + "." + JSON.stringify(rung[0].body)).digest("hex")).toBe(sum);
    expect(rung[0].headers["idempotency-key"]).toBe(one.id + ":placed");
    await step(one.id, "DELIVERED");
    expect(await charges()).toEqual([]);

    // No answer: it may have the order or not, so a cancellation is sent as well and a delivery waits for staff.
    deaf = new Error("It didn’t answer within 10 seconds.");
    const three = await order(); await till.round(); await step(three.id, "DELIVERED");
    const two = await order(); clock = 60_000; await till.round(); await step(two.id, "CANCELLED");
    expect(await charges()).toMatchObject([{ state: "MANUAL", amountCents: 3700, message: expect.stringContaining("till") }]);
    expect((await till.review.list()).items).toEqual([]);
    clock = 5 * 60_000; await till.round();
    expect((await till.review.list()).items).toMatchObject([{ title: "The till isn’t taking room orders" }]);
    deaf = null; clock += 3 * 60_000; await till.round(); await till.round();
    expect(rung.slice(1).map((r) => [r.body.event, (r.body.order as { id: string }).id])).toEqual([["order.cancelled", two.id]]);
    expect((await till.review.list()).items).toEqual([]);

    // One order the till can't take doesn't hold up the next.
    deaf = new Answered(422); const bad = await order(); await till.round();
    expect(tillHas((await db.roomOrder.findUniqueOrThrow({ where: { id: bad.id } })).printed)).toBe(false);
    await req("PUT", "/api/ops/till", { on: false, bills: "till" }, admin);
    expect((await step(bad.id, "DELIVERED")).statusCode).toBe(200);
    expect((await charges()).at(-1)).toMatchObject({ state: "MANUAL" });
    const plain = await order(); await step(plain.id, "DELIVERED");
    expect((await charges()).at(-1)).toMatchObject({ state: "WAITING" });
    await db.siteConfig.deleteMany({ where: { id: "till" } }); clock = 0; deaf = null;
  });

  it("lets the paired TV revoke only its own room once per displayed code", async () => {
    const expires = new Date(Date.now() + 60_000);
    await db.room.update({ where: { id: room.id }, data: { pairingCodeUntil: expires } });
    const other = await db.room.create({ data: { roomNumber: tag+"2", chromecastIp: "", pairingCode: "1234", pairingCodeUntil: expires } });
    const command = { type: "reset-casting", expiresAt: expires.toISOString() };
    try {
      expect((await state()).canResetCasting).toBe(true);
      await db.castSession.createMany({ data: [room,room,other].map((r,i) => ({
        roomId:r.id, stayId:r.stayId, guestSessionId:tag+i, guestDeviceId:tag+i, expiresAt:expires
      })) });
      expect((await tv(command,"previous")).statusCode).toBe(403);
      expect((await tv({...command,roomId:other.id})).statusCode).toBe(400);
      const results = await Promise.all([tv(command), tv(command)]);
      expect(results.map(r=>r.statusCode).sort()).toEqual([200,409]);
      expect(await db.castSession.count({where:{roomId:room.id,status:"TERMINATED"}})).toBe(2);
      expect(await db.castSession.count({where:{roomId:other.id,status:"ACTIVE"}})).toBe(1);
      expect((await db.room.findUniqueOrThrow({where:{id:room.id}})).pairingCodeUntil.getTime()).toBe(0);
      expect(await db.auditEvent.count({where:{route:"tv/reset-casting",target:tag+" · 2 sessions"}})).toBe(1);
    } finally {
      await db.room.delete({where:{id:other.id}});
    }
  });
  it("bills an order once, when it is delivered", async () => {
    expect((await tv({ type: "order", lines: [{ id: club, qty: 2 }, { id: pie, qty: 1 }], note: "No onion", totalCents: 4600 })).statusCode).toBe(200);
    const [mine] = (await state()).orders;
    expect(mine).toMatchObject({ totalCents: 4600, currency: "AUD", state: "NEW", lines: [{ name: "Club", qty: 2, priceCents: 1850 }, { name: "Pie", qty: 1 }] });
    expect(Date.parse(mine.dueAt) - Date.parse(mine.createdAt)).toBeGreaterThan(39 * 60_000);
    const listed = (await req("GET", "/api/ops/orders")).json().find((o: { id: string }) => o.id === mine.id);
    expect(listed).toMatchObject({ room: tag, note: "No onion" });
    expect(listed).not.toHaveProperty("reservationId");
    expect(await db.wifiCharge.count({ where: { roomNumber: tag } })).toBe(0);
    const step = (s: string) => req("POST", `/api/ops/orders/${mine.id}/state`, { state: s });
    expect((await step("PREPARING")).statusCode).toBe(200);
    const both = await Promise.all([step("DELIVERED"), step("DELIVERED"), step("CANCELLED")]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409, 409]);
    const charges = await db.wifiCharge.findMany({ where: { roomNumber: tag } });
    if (both[2].statusCode === 409) expect(charges).toMatchObject([{ kind: "ORDER", amountCents: 4600, currency: "AUD", reservationId: "R1", state: "WAITING" }]);
    else expect(charges).toEqual([]);
  });
  it("refuses a stale price, a dish that isn't for sale, a closed kitchen and another stay", async () => {
    const order = (lines: object[], totalCents: number, stay?: string) => tv({ type: "order", lines, totalCents }, stay);
    expect((await order([{ id: club, qty: 1 }], 1)).json().message).toMatch(/price has changed/);
    const look = (await db.menuItemEntry.findFirstOrThrow({ where: { menuId: menu, name: "Look only" } })).id;
    expect((await order([{ id: look, qty: 1 }], 0)).json().message).toBe("Look only is no longer available.");
    const m = new Date().getHours() * 60 + new Date().getMinutes();
    await db.hotelMenu.update({ where: { id: menu }, data: { opensAt: (m + 60) % 1440, closesAt: (m + 120) % 1440 } });
    expect((await order([{ id: club, qty: 1 }], 1850)).json().message).toMatch(/is closed/);
    await db.hotelMenu.update({ where: { id: menu }, data: { opensAt: null, closesAt: null } });
    expect((await order([{ id: club, qty: 1 }], 1850, "someone-else")).statusCode).toBe(403);
    expect((await order([{ id: club, qty: 21 }], 1)).statusCode).toBe(400);
    expect(await db.roomOrder.count({ where: { roomId: room.id } })).toBe(0);
    for (let i = 0; i < 5; i++) expect((await order([{ id: pie, qty: 1 }], 900)).statusCode).toBe(200);
    expect((await order([{ id: pie, qty: 1 }], 900)).statusCode).toBe(409);
  });
  it("lets a guest take an order back only until the kitchen starts it", async () => {
    await tv({ type: "order", lines: [{ id: pie, qty: 1 }], totalCents: 900 });
    const [a] = (await state()).orders;
    await req("POST", `/api/ops/orders/${a.id}/state`, { state: "PREPARING" });
    expect((await tv({ type: "cancel-order", id: a.id })).statusCode).toBe(409);
    await tv({ type: "order", lines: [{ id: pie, qty: 1 }], totalCents: 900 });
    const b = (await state()).orders.find((o: { state: string }) => o.state === "NEW");
    expect((await tv({ type: "cancel-order", id: b.id })).statusCode).toBe(200);
  });
  it("never bills or shows an order to the next guest", async () => {
    await tv({ type: "order", lines: [{ id: pie, qty: 1 }], totalCents: 900 });
    const [a] = (await state()).orders;
    await db.room.update({ where: { id: room.id }, data: { guestDisplayName: "Grace", reservationId: "R2" } });
    room = await db.room.findUniqueOrThrow({ where: { id: room.id } });
    const pending = await state();
    expect(pending).toMatchObject({ occupied:false, stay:null, orders:[] });
    expect((await req("POST", "/api/tv/room/reset", { resetId:pending.resetId }, {"x-room-tv":token})).statusCode).toBe(200);
    expect(await state()).toMatchObject({occupied:true,orders:[]});
    expect((await req("POST", `/api/ops/orders/${a.id}/state`, { state: "DELIVERED" })).statusCode).toBe(200);
    expect(await db.wifiCharge.findMany({ where: { roomNumber: tag } })).toMatchObject([{ state: "MANUAL", reservationId: "R1", message: "The guest who ordered has checked out." }]);
  });
  it("leaves the bill to the front desk when the property system takes no charges, and keeps orders to the front desk", async () => {
    posts = false;
    await tv({ type: "order", lines: [{ id: pie, qty: 1 }], totalCents: 900 });
    const [a] = (await state()).orders;
    expect((await req("POST", `/api/ops/orders/${a.id}/state`, { state: "DELIVERED" }, viewer)).statusCode).toBe(403);
    expect((await req("GET", "/api/ops/orders", undefined, editor)).statusCode).toBe(403);
    await req("POST", `/api/ops/orders/${a.id}/state`, { state: "DELIVERED" });
    expect(await db.wifiCharge.findMany({ where: { roomNumber: tag } })).toMatchObject([{ state: "MANUAL" }]);
  });

  it("messages a group, and drops a room from it when its guest leaves", async () => {
    const made = await req("POST", "/api/ops/guest-groups", { name: tag + " tour", rooms: [tag] });
    expect(made.statusCode).toBe(201);
    const { id } = made.json(), hello = { title: "Hi {guest}", body: "Bus at 9, room {room}" };
    expect((await req("POST", `/api/ops/guest-groups/${id}/message`, hello)).json()).toEqual({ sent: 1 });
    expect((await state()).messages[0]).toMatchObject({ title: `Hi Grace`, body: `Bus at 9, room ${tag}` });
    await db.room.update({ where: { id: room.id }, data: { guestDisplayName: "Alan", reservationId: "R3" } });
    room = await db.room.findUniqueOrThrow({ where: { id: room.id } });
    expect((await req("POST", "/api/tv/room/reset", {resetId:(await state()).resetId}, {"x-room-tv":token})).statusCode).toBe(200);
    expect((await req("GET", "/api/ops/guest-groups")).json().groups.find((g: { id: string }) => g.id === id)).toMatchObject({ rooms: [], left: 1 });
    expect((await req("POST", `/api/ops/guest-groups/${id}/message`, hello)).statusCode).toBe(409);
    expect((await req("POST", "/api/ops/guest-groups", { name: tag + " b", rooms: ["nowhere"] })).statusCode).toBe(400);
    const tpl = { name: tag + " t", ...hello };
    expect([(await req("POST", "/api/ops/message-templates", tpl)).statusCode, (await req("POST", "/api/ops/message-templates", tpl)).statusCode]).toEqual([201, 409]);
  });
  it("shows the room board without any guest's name", async () => {
    await tv({ type: "order", lines: [{ id: pie, qty: 1 }], totalCents: 900 });
    const r = await req("GET", "/api/ops/room-board", undefined, viewer);
    expect(r.json().find((x: { room: string }) => x.room === tag)).toMatchObject({ occupied: true, orders: 1, late: false, casting: 0, tablet: null });
    expect(r.body).not.toContain("Alan");
  });

  it("connects a lobby screen once and plays only what may be shown", async () => {
    expect((await req("POST", "/api/screen-shows", { name: tag + " bad", ticker: null, clock: true, items: [{ mediaId: "song", seconds: 10 }] }, editor)).statusCode).toBe(400);
    const show = (await req("POST", "/api/screen-shows", { name: tag + " s", ticker: "Pool closes at 9", clock: false, items: [{ mediaId: "pic", seconds: 10 }] }, editor)).json();
    const screen = (await req("POST", "/api/screens", { name: tag + " lobby", showId: show.id, schedule: [] }, editor)).json();
    expect(screen).toMatchObject({ paired: false });
    expect((await req("POST", "/api/screens", { name: tag + " z", showId: "gone", schedule: [] }, editor)).statusCode).toBe(400);
    const { code } = (await req("POST", `/api/screens/${screen.id}/code`, {}, editor)).json();
    const paired = await req("POST", "/api/screen/pair", { code }, {});
    expect((await req("POST", "/api/screen/pair", { code }, {})).statusCode).toBe(400);
    const h = { "x-screen": paired.json().token };
    expect((await req("GET", "/api/screen", undefined, h)).json()).toMatchObject({ ticker: "Pool closes at 9", clock: false, alert: null, items: [{ url: "/media/files/pic", type: "IMAGE", seconds: 10 }] });
    await req("PUT", "/api/screen-alert", { text: "Leave by the stairs", until: new Date(Date.now() + 60_000).toISOString() }, editor);
    expect((await req("GET", "/api/screen", undefined, h)).json().alert).toBe("Leave by the stairs");
    await req("DELETE", "/api/screen-alert", undefined, editor);
    expect((await req("DELETE", `/api/screen-shows/${show.id}`, undefined, editor)).json().message).toContain(tag + " lobby");
    expect((await req("GET", "/api/screens", undefined, editor)).body).not.toMatch(/tokenHash|codeHash/);
    await req("DELETE", `/api/screens/${screen.id}`, undefined, editor);
    expect((await req("GET", "/api/screen", undefined, h)).statusCode).toBe(401);
  });

  it("runs an action when the TV comes on, once, and gives up in the end", async () => {
    devices = [{ id: "tv1", name: "One", state: { status: "offline" } }, { id: "tv2", name: "Two", state: { status: "online" } }, { id: "tv9", name: "Nine", state: { status: "online" } }];
    const add = (body: object, who = desk) => req("POST", "/api/device-tasks", { ids: ["tv1", "tv2", "tv9"], action: "adb:reboot", hours: 1, ...body }, who);
    expect((await add({}, viewer)).statusCode).toBe(403);
    expect((await add({ ids: ["tv9"] })).statusCode).toBe(400);
    expect((await add({ ids: ["gone"] })).statusCode).toBe(400);
    expect((await add({})).json()).toEqual({ added: 2, skipped: 1 });
    await runner.runOnce(); await runner.runOnce();
    expect(sent).toEqual(["devices/tv2/actions/adb:reboot"]);
    const waiting = await db.deviceTask.findFirstOrThrow({ where: { state: "WAITING" } });
    expect(waiting).toMatchObject({ deviceId: "tv1", label: "Restart" });
    devices[0].state.status = "online";
    await runner.runOnce();
    expect(sent.length).toBe(2);
    expect((await req("DELETE", `/api/device-tasks/${waiting.id}`)).statusCode).toBe(409);

    // A TV that keeps refusing is asked three times, five minutes apart, and no more.
    answer = { status: 422, body: { ok: false, message: "Not allowed" } }; sent = [];
    await add({ ids: ["tv1"] });
    let now = Date.now();
    const later = new TaskRunner(db, call, { warn: () => {} }, () => new Date(now));
    await runner.runOnce();
    for (let i = 0; i < 6; i++) { now += 5 * 60_000 + 1000; await later.runOnce(); }
    expect(sent.length).toBe(3);
    // An action set for later waits, and one whose TV never came on expires.
    devices[0].state.status = "offline"; sent = [];
    await add({ ids: ["tv2"], runAt: new Date(Date.now() + 3_600_000).toISOString() });
    await add({ ids: ["tv1"] });
    await runner.runOnce();
    expect(sent).toEqual([]);
    now = Date.now() + 3_700_000;
    await later.runOnce();
    expect(sent).toEqual(["devices/tv2/actions/adb:reboot"]);
    expect(await db.deviceTask.count({ where: { deviceId: "tv1", state: "EXPIRED" } })).toBe(1);
  });
});
