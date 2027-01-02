import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { castMedia } from "../src/cast-media.js";
import { castPage, registerCastPage } from "../src/cast-page.js";
import { bearer, buildTestApp } from "./helpers.js";

const landing = { hotelName: "Sea & Sand", welcomeTitle: "Welcome", primaryColor: "#8A6A2F", secondaryColor: "#23262B", remoteHint: null, pairingSiteHost: "guest.example.com",
  instructions: [{ title: "Wi-Fi", description: "Join **HotelGuest**" }, { title: "Pair", description: "Scan the code" }] };

describe("the page for a Chromecast", () => {
  it("carries the hotel’s words as text, never as markup", () => {
    const svg = castPage({ ...landing, welcomeTitle: '<script>alert("x")</script>\u0000', secondaryColor: '"/><image href="http://x"/>' }, { room: "1<2", code: "4821" });
    expect(svg).toContain("Sea &amp; Sand");
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toContain("Join HotelGuest");
    expect(svg).toContain("1&lt;2");
    expect(svg).not.toMatch(/<script|http:\/\/x|\u0000|\*\*/);
  });
  it("has a QR code only when there is a code and an address guests can open", () => {
    const qr = (host: string | null, code: string | null) => castPage({ ...landing, pairingSiteHost: host }, { room: "101", code }).includes('id="qr"');
    expect([qr("guest.example.com", "4821"), qr(null, "4821"), qr(" ", "4821"), qr("guest.example.com", null)]).toEqual([true, false, false, false]);
  });
  it("puts two side by side when asked, and lets more take turns", () => {
    const shots = ["a.jpeg", "b.webp", "c.jpeg"].map((key) => ({ key, seconds: 10 })), draw = (look: object) => castPage(landing, { room: "101", code: "4821" }, { shots, ...look });
    const keys = (s: string) => [...s.matchAll(/href="media:([\w.]+)" x="0" width="(\d+)"/g)].map((m) => m[1] + " " + m[2]);
    expect(keys(draw({}))).toEqual(["a.jpeg 1920", "b.webp 1920", "c.jpeg 1920"]);
    expect(keys(draw({ two: true }))).toEqual(["a.jpeg 957", "c.jpeg 957", "b.webp 957"]);
    expect(draw({ two: true }).match(/@keyframes/g)).toHaveLength(2); // the one on the right has nobody to take turns with
  });
  it("says which button goes back, in place of the step of the TV page", () => {
    const steps = [...landing.instructions, { title: "Cast", description: "Press Cast" }, { title: "Return to television", description: "Press MENU or BACK" }];
    const svg = castPage({ ...landing, instructions: steps }, { room: "101", code: "4821" }, { shots: [], exit: "Press SOURCE" });
    expect(svg).toContain("Press SOURCE");
    expect(svg).not.toContain("MENU");
  });
  it("writes dark on a light colour", () => {
    expect(castPage({ ...landing, secondaryColor: "#F4F4F0" }, { room: "1", code: null })).toContain('fill="#111111"><circle');
    expect(castPage({ ...landing, primaryColor: "#F4F4F0" }, { room: "1", code: null })).toContain('fill="#ffffff"><circle');
  });
});

const url = process.env.FLEET_SCOPE_TEST_URL, MIN = 60_000;
describe.skipIf(!url)("the page in each room, on PostgreSQL", () => {
  const db = new PrismaClient({ datasourceUrl: url });
  // Other tests replace the hotel's one landing page at the same time.
  const own = db.$extends({ query: { hotelLandingPage: { findFirst: async () => ({ ...landing, ...over }) as never }, siteConfig: { findUnique: async ({ args, query }) => args.where.id === "casting:program" ? ({ id: "casting:program", payload: { heading: "Cast", format: "banner", slides: program } }) as never : query(args) } } }) as unknown as PrismaClient;
  type Box = { id: string; name: string; room: string | null; ip: string; busy: boolean; page: boolean };
  let over: object = {};
  let now = Date.now(), app: any, it_: any, desk: any, content: any, pages: ReturnType<typeof registerCastPage>, boxes: Box[] = [], sent: [string, string][] = [], fails = false, codes = 2000, gate: any = async () => null;
  const dir = mkdtempSync(join(tmpdir(), "cast-media-")), made: string[] = [];
  let program: { type: string; url: string; seconds: number }[] = [], answer: string | null = null, own_: string[] = [];
  const call = async (method: string, path: string, body?: unknown) => {
    if (path === "casting/addresses") return { status: 200, body: own_ };
    const box = boxes.find((b) => b.id === path.split("/")[2]);
    if (method === "GET") return { status: 200, body: structuredClone(boxes) };
    if (method === "DELETE") { box!.page = false; sent.push([box!.id, "off"]); return { status: 204, body: null }; }
    if (!box) return { status: 404, body: { message: "gone" } };
    sent.push([box.id, (await app.inject({ url: (body as { path: string }).path })).body]);
    if (!fails) box.page = true;
    return { status: 200, body: { shown: !fails, message: fails ? "no" : "yes" } };
  };
  const put = (on: boolean, headers = content) => app.inject({ method: "PUT", url: "/api/cast-page", headers, payload: { on } });
  const press = (payload: object, headers = it_) => app.inject({ method: "POST", url: "/api/cast-page/show", headers, payload });
  const room = (n: string, over: object = {}) => db.room.create({ data: { roomNumber: "CP" + n, chromecastIp: "192.0.2." + n, pairingCode: "1111", pairingCodeUntil: new Date(now + 5 * MIN), guestDisplayName: "Guest", reservationId: "cp" + n, ...over } as never });
  const box = (n: string, over: object = {}) => boxes.push({ id: "b" + n, name: "Cast " + n, room: "CP" + n, ip: "192.0.2." + n, busy: false, page: false, ...over });
  const clean = async () => { await db.room.deleteMany({ where: { roomNumber: { startsWith: "CP" } } }); await db.siteConfig.deleteMany({ where: { id: "cast-page" } }); };
  const turn = async () => { sent = []; await pages.run(); return sent.map(([id, what]) => id + " " + (what === "off" ? "off" : (/font-size="80" font-weight="700">(\d{4})/.exec(what)?.[1] ?? "plain"))).sort(); };
  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    const built = await buildTestApp((a) => { pages = registerCastPage(a, own, { call, media: castMedia(own, { dir, now: () => now, make: async (f, kind, width) => { f.on("error", () => undefined); made.push(kind + width); return (answer ?? Buffer.from(kind)) as never; } }), gate: (r) => gate(r), now: () => now,
      rotate: (roomNumber) => db.room.update({ where: { roomNumber }, data: { pairingCode: String(++codes), pairingCodeUntil: new Date(now + 5 * MIN) } }) }); });
    app = built.app;
    [it_, desk, content] = await Promise.all((["IT_TECHNICIAN", "FRONT_DESK", "CONTENT_EDITOR"] as const).map(async (r) => bearer((await built.tokenFor(r)).token)));
  });
  beforeEach(async () => { await clean(); now = Date.now(); boxes = []; fails = false; gate = async () => null; });
  afterAll(async () => { await clean(); await app?.close(); await db.$disconnect(); });

  it("shows nothing until the hotel turns it on, and takes it away when it is turned off", async () => {
    await room("1"); box("1");
    expect(await turn()).toEqual([]);
    expect((await put(true, desk)).statusCode).toBe(403);
    expect((await put(true)).statusCode).toBe(200);
    expect(await turn()).toEqual(["b1 1111"]);
    expect(await turn()).toEqual([]);
    expect((await put(false)).statusCode).toBe(200);
    expect(await turn()).toEqual(["b1 off"]);
  });
  it("shows it only to a guest, on the Chromecast phones pair with, and never over a cast", async () => {
    await put(true);
    await room("1"); box("1");
    await room("2", { guestDisplayName: null, reservationId: null }); box("2");
    await room("3"); box("3", { busy: true });
    await room("4"); box("4", { ip: "192.0.2.99" });
    await room("5", { tvs: { create: { label: "TV", tokenHash: "cp-5", resetId: "r" } } }); box("5");
    await room("6", { isActive: false }); box("6");
    box("7"); box("8", { room: null });
    expect(await turn()).toEqual(["b1 1111"]);
  });
  it("renews the code when it ends, comes back after a cast, and goes when the guest leaves", async () => {
    await put(true); await room("1"); box("1");
    await turn(); now += 5 * MIN + 1;
    expect(await turn()).toEqual(["b1 " + codes]);
    boxes[0] = { ...boxes[0], page: false, busy: true };
    expect(await turn()).toEqual([]);
    boxes[0].busy = false;
    expect(await turn()).toEqual(["b1 " + codes]);
    await db.room.update({ where: { roomNumber: "CP1" }, data: { guestDisplayName: null, reservationId: null } });
    expect(await turn()).toEqual(["b1 off"]);
  });
  it("follows the events of a meeting room", async () => {
    await put(true); await room("1", { meeting: true, guestDisplayName: null, reservationId: null }); box("1");
    gate = async () => ({ open: false, message: "" }); expect(await turn()).toEqual([]);
    gate = async () => ({ open: true, until: new Date() }); expect(await turn()).toEqual(["b1 1111"]);
  });
  it("rests five minutes after a Chromecast would not show it", async () => {
    await put(true); await room("1"); box("1"); fails = true;
    expect(await turn()).toHaveLength(1);
    expect(await turn()).toEqual([]);
    now += 5 * MIN; fails = false;
    expect(await turn()).toHaveLength(1);
  });
  it("lets staff try it on one TV, without a code where nobody stays", async () => {
    await room("2", { guestDisplayName: null, reservationId: null }); box("2"); box("8", { room: null });
    expect((await press({ id: "b2", show: true }, content)).statusCode).toBe(403);
    expect((await press({ id: "b2", show: true, extra: 1 })).statusCode).toBe(400);
    expect((await press({ id: "gone", show: true })).statusCode).toBe(404);
    sent = [];
    expect((await press({ id: "b2", show: true })).json()).toMatchObject({ shown: true });
    expect((await press({ id: "b8", show: true })).json()).toMatchObject({ shown: true });
    expect(sent.every(([, s]) => !/>Code</.test(s))).toBe(true);
    now += 9 * MIN; expect(await turn()).toEqual([]);
    now += 2 * MIN; expect(await turn()).toEqual(["b2 off"]); // one without a room is staff's own business
    expect((await press({ id: "b8", show: false })).json()).toMatchObject({ shown: false });
    expect(boxes[1].page).toBe(false);
  });
  it("keeps its place when a Chromecast is out of reach for a moment", async () => {
    await put(true); await room("1"); box("1"); await room("2", { guestDisplayName: null, reservationId: null }); box("2");
    await press({ id: "b2", show: true }); await turn();
    const both = boxes; boxes = []; expect(await turn()).toEqual([]);
    boxes = both; expect(await turn()).toEqual([]);
  });
  it("gives the console an example, never a room’s own code", async () => {
    await room("1", { pairingCode: "7777" }); box("1");
    const r = (await app.inject({ url: "/api/cast-page", headers: content })).json();
    expect(r).toMatchObject({ on: false, address: true, devices: [{ id: "b1", name: "Cast 1", room: "CP1", busy: false, page: false, hold: null }] });
    const shown = await app.inject({ url: r.example });
    expect(shown.headers["content-type"]).toContain("image/svg+xml");
    expect(shown.body).toContain(">1234<");
    expect(shown.body).not.toMatch(/7777|href="media:/);
    expect((await app.inject({ url: r.example.slice(0, -1) + "!" })).statusCode).toBe(404);
    expect(JSON.stringify(r)).not.toContain("7777");
  });
  it("shows the hotel’s own pictures once they are ready, and says which ones are not", async () => {
    const add = (id: string, type: string, mime: string) => { writeFileSync(join(dir, id + "." + { "image/png": "png", "video/mp4": "mp4" }[mime]), "x"); return db.mediaGallery.create({ data: { id, title: "My " + id, type, mime, url: "/media/files/" + id, uploaded: true } }); };
    await add("cp-pool", "IMAGE", "image/png"); await add("cp-film", "VIDEO", "video/mp4");
    try {
      program = [{ type: "IMAGE", url: "/media/files/cp-pool", seconds: 10 }, { type: "VIDEO", url: "/media/files/cp-film", seconds: 20 }, { type: "IMAGE", url: "https://example.com/a.jpg", seconds: 10 }];
      const read = async () => (await app.inject({ url: "/api/cast-page", headers: content })).json(), page = async () => (await app.inject({ url: (await read()).example })).body;
      answer = "unreadable"; await read(); await new Promise((r) => setTimeout(r, 100));
      expect(await read()).toMatchObject({ links: 1, preparing: 0, failed: [{ title: "My cp-pool" }, { title: "My cp-film" }] });
      expect(await page()).toContain("data:image/jpeg;base64,/9j/"); // our own view meanwhile
      answer = null; now += 11 * MIN; made.length = 0;
      await app.inject({ method: "PUT", url: "/api/cast-page", headers: content, payload: { two: true, exit: "Press TV" } });
      await read(); await new Promise((r) => setTimeout(r, 100));
      expect(made).toEqual(["IMAGE960", "VIDEO960"]);
      const svg = await page();
      for (const part of ["data:image/jpeg;base64," + Buffer.from("IMAGE").toString("base64"), "data:image/webp;base64," + Buffer.from("VIDEO").toString("base64"), "Press TV"]) expect(svg).toContain(part);
      // A picture the hotel took out leaves nothing behind.
      program = [program[0]]; await read(); await new Promise((r) => setTimeout(r, 100));
      expect(readdirSync(join(dir, ".cast"))).toEqual(["cp-pool-1920.jpeg"]);
    } finally { program = []; await db.mediaGallery.deleteMany({ where: { id: { startsWith: "cp-" } } }); }
  });
  it("warns when the QR code leads to an address this system does not have", async () => {
    const read = async () => (await app.inject({ url: "/api/cast-page", headers: content })).json().wrongAddress;
    try {
      own_ = ["192.0.2.10"];
      expect(await read()).toBeNull(); // a name is not checked
      over = { pairingSiteHost: "192.0.2.77:5173" }; expect(await read()).toEqual({ ip: "192.0.2.77", own: ["192.0.2.10"] });
      over = { pairingSiteHost: "http://192.0.2.10:5173/" }; expect(await read()).toBeNull();
      own_ = []; over = { pairingSiteHost: "192.0.2.77" }; expect(await read()).toBeNull();
    } finally { over = {}; own_ = []; }
  });
});
