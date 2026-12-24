import { PrismaClient } from "@prisma/client";
import { afterAll, expect, it } from "vitest";
import { registerKnownDevices } from "../src/known-devices.js";
import { bearer, buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL, db = url ? new PrismaClient({ datasourceUrl: url }) : null!;
const macs = ["02:aa:00:00:00:01", "02:aa:00:00:00:02"];
afterAll(async () => { if (url) { await db.knownDevice.deleteMany({ where: { mac: { in: macs } } }); await db.$disconnect(); } });
it.skipIf(!url)("names hotel devices, renames them, and forgets them, for network staff only", async () => {
  const { app, tokenFor } = await buildTestApp((a) => registerKnownDevices(a, db));
  const headers = bearer((await tokenFor("ADMINISTRATOR")).token), send = (path: string, payload: object, as = headers) => app.inject({ method: "POST", url: "/api/network/known-devices" + path, headers: as, payload });
  const list = async () => (await app.inject({ url: "/api/network/known-devices", headers })).json().filter((d: { mac: string }) => macs.includes(d.mac)).map((d: { mac: string; name: string }) => [d.mac, d.name]);
  expect((await send("", { devices: [{ mac: "02-AA-00-00-00-01", name: " Bar till " }, { mac: macs[1], name: "Lift" }] })).json()).toEqual({ saved: 2 });
  await send("", { devices: [{ mac: macs[0], name: "Bar till 2" }] });
  expect(await list()).toEqual([[macs[0], "Bar till 2"], [macs[1], "Lift"]]);
  expect((await send("/forget", { macs: [macs[1]] })).json()).toEqual({ removed: 1 });
  expect(await list()).toEqual([[macs[0], "Bar till 2"]]);
  for (const bad of [{ mac: "x", name: "a" }, { mac: macs[0], name: " " }]) expect((await send("", { devices: [bad] })).statusCode).toBe(400);
  const reception = bearer((await tokenFor("FRONT_DESK")).token);
  expect((await send("/forget", { macs }, reception)).statusCode).toBe(403);
});
