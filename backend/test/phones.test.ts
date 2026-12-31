import type { PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import { registerPhones } from "../src/guest-services/phones.js";
import { bearer, buildTestApp } from "./helpers.js";

const headers = { "x-room-tv": "c".repeat(64) };
async function setup() {
  const kept = new Map<string, unknown>();
  const room = { id: "r1", roomNumber: "201", isActive: true, guestDisplayName: "Ms Guest" as string | null, reservationId: null, guestDeparture: null, stayId: "stay-1" };
  const tv = { id: "tv1", lastSeen: new Date(), resetId: null as string | null, room };
  const db = {
    siteConfig: {
      findUnique: async ({ where }: any) => (kept.has(where.id) ? { id: where.id, payload: kept.get(where.id) } : null),
      findMany: async ({ where }: any) => [...kept].filter(([id]) => id.startsWith(where.id.startsWith)).map(([id, payload]) => ({ id, payload })),
      upsert: async ({ where, create }: any) => void kept.set(where.id, create.payload),
    },
    room: { findMany: async () => [room], findUnique: async ({ where }: any) => (where.roomNumber === room.roomNumber ? room : null) },
    roomTv: { findUnique: async () => tv, updateMany: async () => ({}) },
  };
  let phones!: ReturnType<typeof registerPhones>;
  const { app, tokenFor } = await buildTestApp((a) => { phones = registerPhones(a, db as unknown as PrismaClient); });
  const as = async (role: Parameters<typeof tokenFor>[0]) => bearer((await tokenFor(role)).token);
  return { app, room, tv, kept, as, ipad: () => phones.forRoom(room as never) };
}
const SETTINGS = { on: true, system: "3cx", name: "", link: "https://pbx.example.com/reception", calls: "international", note: "Calls abroad go on the bill.", numbers: [{ label: "Reception", number: "9" }] };

it("shows the hotel's call page on the TV, and a room's own code only to the guest it was made for", async () => {
  const { app, room, tv, as } = await setup(), admin = await as("ADMINISTRATOR"), desk = await as("FRONT_DESK");
  const seen = async () => (await app.inject({ url: "/api/tv/phone", headers })).json();
  expect(await seen()).toEqual({ on: false });
  expect((await app.inject({ method: "PUT", url: "/api/phones", headers: admin, payload: SETTINGS })).statusCode).toBe(200);
  expect(await seen()).toEqual({ on: true, stay: "stay-1", system: "3cx", name: "", link: SETTINGS.link, own: false, number: null, calls: "international", note: SETTINGS.note, numbers: SETTINGS.numbers });

  const own = "https://pbx.example.com/provisioning/abc";
  expect((await app.inject({ method: "PUT", url: "/api/phones/rooms/201", headers: desk, payload: { number: "1201", link: own } })).statusCode).toBe(200);
  expect(await seen()).toMatchObject({ link: own, own: true, number: "1201" });
  // The code signs a phone in, so the console never shows it again.
  const list = await app.inject({ url: "/api/phones", headers: desk });
  expect(list.body).not.toContain("provisioning"); expect(list.json().rooms).toEqual([{ room: "201", occupied: true, number: "1201", own: "ready" }]);

  room.stayId = "stay-2";
  expect(await seen()).toMatchObject({ link: SETTINGS.link, own: false, number: "1201" });
  expect((await app.inject({ url: "/api/phones", headers: desk })).json().rooms[0].own).toBe("renew");
  room.guestDisplayName = null; expect(await seen()).toEqual({ on: true, stay: null });
  // A code for nobody would wait for whoever comes next.
  expect((await app.inject({ method: "PUT", url: "/api/phones/rooms/201", headers: desk, payload: { number: "1201", link: own } })).statusCode).toBe(409);
  expect((await app.inject({ method: "PUT", url: "/api/phones/rooms/201", headers: desk, payload: { number: "1201", link: null } })).statusCode).toBe(200);
  expect((await app.inject({ url: "/api/phones", headers: desk })).json().rooms[0].own).toBe("none");
  room.guestDisplayName = "Next"; tv.resetId = "x"; expect(await seen()).toEqual({ on: true, stay: null });
});

it("takes only links a phone can call with, and only from people who may set them", async () => {
  const { app, as } = await setup(), admin = await as("ADMINISTRATOR"), desk = await as("FRONT_DESK");
  const put = async (link: unknown) => (await app.inject({ method: "PUT", url: "/api/phones", headers: admin, payload: { ...SETTINGS, link } })).statusCode;
  for (const good of ["https://8x8.vc/hotel", "sip:9@pbx.example.com", "tel:+61255501234", null]) expect(await put(good)).toBe(200);
  for (const bad of ["http://pbx.example.com", "javascript:alert(1)", "https://user:pass@pbx.example.com", "https://a b", "x".repeat(1001), "file:///etc/passwd", 5]) expect(await put(bad)).toBe(400);
  expect((await app.inject({ method: "PUT", url: "/api/phones", headers: desk, payload: SETTINGS })).statusCode).toBe(403);
  expect((await app.inject({ url: "/api/phones", headers: await as("CONTENT_EDITOR") })).statusCode).toBe(403);
  expect((await app.inject({ method: "PUT", url: "/api/phones/rooms/999", headers: desk, payload: { number: null, link: null } })).statusCode).toBe(404);
  expect((await app.inject({ method: "PUT", url: "/api/phones/rooms/201", headers: desk, payload: { number: "<b>", link: null } })).statusCode).toBe(400);
  expect((await app.inject({ url: "/api/tv/phone" })).statusCode).toBe(401);
});

it("shows the room's iPad what the TV shows, and nothing when there is no way to call", async () => {
  const { app, room, as, ipad } = await setup(), admin = await as("ADMINISTRATOR"), put = (payload: object) => app.inject({ method: "PUT", url: "/api/phones", headers: admin, payload });
  expect(await ipad()).toBeNull();
  await put(SETTINGS);
  const own = "https://pbx.example.com/provisioning/abc";
  await app.inject({ method: "PUT", url: "/api/phones/rooms/201", headers: admin, payload: { number: "1201", link: own } });
  const { on, stay, ...tv } = (await app.inject({ url: "/api/tv/phone", headers })).json();
  expect(await ipad()).toEqual(tv); expect(tv).toMatchObject({ link: own, own: true, number: "1201" });
  room.stayId = "stay-2"; expect(await ipad()).toMatchObject({ link: SETTINGS.link, own: false });
  await put({ ...SETTINGS, link: null, numbers: [] }); expect(await ipad()).toBeNull();
  await put(SETTINGS); room.guestDisplayName = null; expect(await ipad()).toBeNull();
});
