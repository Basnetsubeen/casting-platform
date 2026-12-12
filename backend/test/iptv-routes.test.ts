import { Prisma, type PrismaClient } from "@prisma/client";
import { beforeEach, expect, it, vi } from "vitest";
import { buildTestApp, bearer } from "./helpers.js";
import { noHealth, registerIptvRoutes } from "../src/iptv/routes.js";

const url = "/api/admin/iptv/channels";
const body = { number: 10, name: "Hotel TV", kind: "TV", source: "udp://@239.1.1.5:1234", isActive: true };
const channels = { findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() };
const refreshTargets = vi.fn(async () => {});

async function setup() {
  const { app, tokenFor } = await buildTestApp((a) =>
    registerIptvRoutes(a, { iptvChannel: channels } as unknown as PrismaClient, { ...noHealth, refreshTargets }));
  return { app, h: bearer((await tokenFor("CONTENT_EDITOR")).token) };
}
beforeEach(() => { vi.resetAllMocks(); refreshTargets.mockResolvedValue(); });

it("creates a channel with the normalised source", async () => {
  const { app, h } = await setup();
  channels.create.mockImplementation(async ({ data }) => ({ id: "c1", version: 1, ...data }));
  const res = await app.inject({ method: "POST", url, headers: h, payload: body });
  expect(res.statusCode).toBe(201);
  expect(channels.create.mock.calls[0][0].data.source).toBe("udp://239.1.1.5:1234");
  expect(refreshTargets).toHaveBeenCalled();
});

it("409 on a duplicate number", async () => {
  const { app, h } = await setup();
  channels.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "x" }));
  const res = await app.inject({ method: "POST", url, headers: h, payload: body });
  expect(res.statusCode).toBe(409);
  expect(res.json().message).toBe("That channel number is already in use.");
});

it("400 when the backup equals the primary", async () => {
  const { app, h } = await setup();
  const res = await app.inject({ method: "POST", url, headers: h, payload: { ...body, backupSource: "udp://239.1.1.5:1234" } });
  expect(res.statusCode).toBe(400);
  expect(res.json().message).toBe("Use a different address for the backup source.");
  expect(channels.create).not.toHaveBeenCalled();
});

it("409 on a stale version for PUT and DELETE", async () => {
  const { app, h } = await setup();
  channels.updateMany.mockResolvedValue({ count: 0 });
  channels.deleteMany.mockResolvedValue({ count: 0 });
  const put = await app.inject({ method: "PUT", url: `${url}/c1`, headers: h, payload: { ...body, version: 1 } });
  const del = await app.inject({ method: "DELETE", url: `${url}/c1?version=1`, headers: h });
  for (const res of [put, del]) {
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe("This channel changed or was removed. Reload the lineup.");
  }
  expect(refreshTargets).not.toHaveBeenCalled();
});

it("public list: active only, preferred primary", async () => {
  const { app } = await setup();
  channels.findMany.mockResolvedValue([{ id: "c1", number: 1, name: "A", kind: "TV", source: "udp://239.1.1.5:1234", backupSource: null }]);
  const res = await app.inject({ url: "/api/iptv/channels" });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual([{ id: "c1", number: 1, name: "A", kind: "TV", source: "udp://239.1.1.5:1234", backupSource: null, preferred: "primary" }]);
  expect(channels.findMany.mock.calls[0][0].where).toEqual({ isActive: true });
});

it("guest Wi-Fi gets 403 and no multicast address", async () => {
  const { app } = await setup();
  const res = await app.inject({ url: "/api/iptv/channels", remoteAddress: "::ffff:10.10.20.7" });
  expect(res.statusCode).toBe(403);
  expect(res.body).not.toContain("239.");
  expect(channels.findMany).not.toHaveBeenCalled();
});

it("anonymous POST is 401 and never reaches the handler", async () => {
  const { app } = await setup();
  const res = await app.inject({ method: "POST", url, payload: body });
  expect(res.statusCode).toBe(401);
  expect(channels.create).not.toHaveBeenCalled();
});
