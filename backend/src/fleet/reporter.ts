import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { Agent, fetch } from "undici";
import type { DeviceManagerTarget } from "../device-routes.js";
import { hotelId, report, type Observation, type Report } from "./report.js";

export function reporterConfig(env: NodeJS.ProcessEnv) {
  if (!env.FLEET_URL && !env.FLEET_HOTEL_ID && !env.FLEET_REPORT_KEY) return null;
  const { FLEET_REPORT_KEY: key, FLEET_HOTEL_ID: id } = env;
  const url = new URL(env.FLEET_URL ?? "");
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    !hotelId.safeParse(id).success ||
    !key ||
    !/^[a-f0-9]{64}$/.test(key)
  )
    throw Error("Invalid fleet settings");
  return { endpoint: url.origin + "/api/fleet/report/" + id, key };
}

export function projectDevices(
  devices: Array<{
    id: string;
    kind: string;
    platform: string;
    roomNumber?: string;
    state: { status: string; lastSeen?: string; lastChecked?: string };
  }>,
) {
  return devices.map((d) => ({
    id: d.id,
    room: d.roomNumber || null,
    kind: d.kind,
    platform: d.platform,
    status: d.state.status,
    checked: d.state.lastChecked ?? null,
    seen: d.state.lastSeen ?? null,
  }));
}

export function startReporter(
  app: FastifyInstance,
  db: PrismaClient,
  dm: DeviceManagerTarget,
  observations: () => Observation[],
) {
  let config;
  try {
    config = reporterConfig(process.env);
  } catch {
    app.log.error("Fleet reporting disabled. Check the hub origin, hotel ID and report key.");
    return;
  }
  if (!config) return;
  const { endpoint, key } = config;
  const agent = dm.url ? undefined : new Agent({ connect: { socketPath: dm.socketPath } });
  let stopped = false,
    timer: NodeJS.Timeout,
    failures = 0;
  async function devices() {
    try {
      const res = await fetch(new URL("/devices", dm.url || "http://localhost"), {
        dispatcher: agent,
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        await res.body?.cancel();
        return null;
      }
      const rows = (await res.json()) as Parameters<typeof projectDevices>[0];
      const parsed = report.innerType().shape.devices.safeParse(projectDevices(rows));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }
  async function send() {
    try {
      const [rooms, managed] = await Promise.all([
        db.room.findMany({
          select: {
            roomNumber: true,
            isActive: true,
            tablet: { select: { lastSeen: true } },
            _count: { select: { requests: { where: { doneAt: null } } } },
          },
        }),
        devices(),
      ]);
      const body: Report = {
        version: 1,
        captured: new Date().toISOString(),
        devices: managed,
        controls: observations(),
        rooms: rooms.map((r) => ({
          number: r.roomNumber,
          active: r.isActive,
          tablet: r.tablet?.lastSeen?.toISOString() ?? null,
          requests: r._count.requests,
        })),
      };
      if (stopped) return;
      const res = await fetch(endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: { authorization: "Bearer " + key, "content-type": "application/json" },
        body: JSON.stringify(report.parse(body)),
      });
      await res.body?.cancel();
      if (res.status !== 204) throw Error();
      if (failures) app.log.info("Fleet reporting restored");
      failures = 0;
    } catch {
      failures++;
      app.log.warn("Fleet heartbeat failed. Check connectivity, clock, inventory and enrollment.");
    } finally {
      const delay = Math.min(300000, 60000 * 2 ** Math.min(3, failures));
      if (!stopped) timer = setTimeout(send, delay * (0.9 + Math.random() * 0.2)).unref();
    }
  }
  app.addHook("onReady", async () => {
    timer = setTimeout(send, Math.random() * 10000).unref();
  });
  app.addHook("onClose", async () => {
    stopped = true;
    clearTimeout(timer);
    await agent?.close();
  });
}
