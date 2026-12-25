import type { PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import { registerIptvSettings } from "../src/iptv/settings.js";
import { noHealth } from "../src/iptv/routes.js";
import { bearer, buildTestApp } from "./helpers.js";

async function setup(stored: unknown = null) {
  let payload = stored;
  const db = { siteConfig: {
    findUnique: async () => (payload ? { payload } : null),
    upsert: async ({ create }: { create: { payload: unknown } }) => { payload = create.payload; },
  } } as unknown as PrismaClient;
  const { app, tokenFor } = await buildTestApp((a) => registerIptvSettings(a, db, noHealth));
  return { app, h: bearer((await tokenFor("ADMINISTRATOR")).token) };
}
const url = "/api/admin/iptv/settings";

it("defaults", async () => {
  const { app, h } = await setup();
  expect((await app.inject({ method: "GET", url, headers: h })).json()).toEqual({ interfaceName: null, maxChannels: 16, phoneLiveTv: false, maxConversions: "auto", rewindMinutes: 0, catchupHours: 0, catchupGb: 200, catchupChannels: [] });
});

it("rejects maxChannels out of range", async () => {
  const { app, h } = await setup();
  for (const maxChannels of [0, 65, 1.5]) expect((await app.inject({ method: "PUT", url, headers: h, payload: { maxChannels } })).statusCode).toBe(400);
});

it("a partial PUT keeps stored fields; null clears the interface", async () => {
  const { app, h } = await setup({ interfaceName: "eth1", maxChannels: 8 });
  const res = await app.inject({ method: "PUT", url, headers: h, payload: { phoneLiveTv: true } });
  expect(res.json()).toEqual({ interfaceName: "eth1", maxChannels: 8, phoneLiveTv: true, maxConversions: "auto", rewindMinutes: 0, catchupHours: 0, catchupGb: 200, catchupChannels: [] });
  expect((await app.inject({ method: "PUT", url, headers: h, payload: { interfaceName: null } })).json().interfaceName).toBeNull();
});

it("maxConversions defaults to auto, accepts 0..32 and auto, rejects 33 and -1 with the message", async () => {
  const { app, h } = await setup({ maxConversions: "junk" });
  expect((await app.inject({ method: "GET", url, headers: h })).json().maxConversions).toBe("auto");
  for (const maxConversions of [0, 32, "auto"]) {
    const res = await app.inject({ method: "PUT", url, headers: h, payload: { maxConversions } });
    expect(res.json().maxConversions).toBe(maxConversions);
  }
  for (const maxConversions of [33, -1, 1.5, "8"]) {
    const res = await app.inject({ method: "PUT", url, headers: h, payload: { maxConversions } });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain("Choose Automatic or a whole number from 0 to 32");
  }
});

it("lets guests go back 5, 15 or 30 minutes, and starts switched off", async () => {
  const { app, h } = await setup({ rewindMinutes: 7 });
  expect((await app.inject({ method: "GET", url, headers: h })).json().rewindMinutes).toBe(0);
  expect((await app.inject({ method: "PUT", url, headers: h, payload: { rewindMinutes: 15 } })).json().rewindMinutes).toBe(15);
  for (const rewindMinutes of [7, -5, "15"]) expect((await app.inject({ method: "PUT", url, headers: h, payload: { rewindMinutes } })).statusCode).toBe(400);
});
