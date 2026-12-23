import type { PrismaClient } from "@prisma/client";
import { Agent, fetch } from "undici";
import type { DeviceManagerTarget } from "./device-routes.js";

export interface SetupDevice {
  roomNumber?: string;
  kind: string;
  ip: string;
  castBuiltIn?: boolean;
  /** Staff listed this device for the room through Device setup. */
  placed?: boolean;
  previousIp?: string;
  addressLost?: boolean;
  state: { status: string };
}
type Seen = { ip: string; lastSeen: string };
type RoomRow = { id: string; roomNumber: string; chromecastIp: string };

const RECENT = 10 * 60_000;

/**
 * Rooms whose casting address should follow a replaced or moved device. Anything uncertain is left
 * for staff: the wrong address would send one guest's video to another room.
 */
export function castMoves(rooms: RoomRow[], devices: SetupDevice[], arrivals: Seen[], now = Date.now()) {
  return rooms.flatMap((room) => {
    const from = room.chromecastIp;
    const ready = devices.filter((d) => d.roomNumber === room.roomNumber && (d.castBuiltIn || d.kind === "cast-dongle")
      && !d.addressLost && (d.state.status === "online" || d.state.status === "degraded") && (d.placed || d.previousIp === from));
    if (ready.some((d) => d.ip === from)) return [];
    if (arrivals.some((a) => a.ip === from && now - Date.parse(a.lastSeen) < RECENT)) return [];
    const dongles = ready.filter((d) => d.kind === "cast-dongle");
    const pick = dongles.length ? dongles : ready;
    return pick.length === 1 ? [{ id: room.id, roomNumber: room.roomNumber, from, to: pick[0].ip }] : [];
  });
}

export async function followCast(
  db: PrismaClient,
  read: (path: string) => Promise<unknown>,
  record: (roomNumber: string) => Promise<void> | void,
  now = Date.now(),
) {
  const [devices, setup] = await Promise.all([read("/devices") as Promise<SetupDevice[]>, read("/setup") as Promise<{ arrivals: Seen[] }>]);
  const rooms = await db.room.findMany({ where: { isActive: true }, select: { id: true, roomNumber: true, chromecastIp: true } });
  for (const move of castMoves(rooms, devices, setup.arrivals, now)) {
    const { count } = await db.room.updateMany({ where: { id: move.id, chromecastIp: move.from }, data: { chromecastIp: move.to } });
    if (count) await record(move.roomNumber);
  }
}

/** Every minute. An unreachable device manager changes nothing. */
export function startCastFollow(db: PrismaClient, target: DeviceManagerTarget, record: (roomNumber: string) => Promise<void>) {
  const dispatcher = target.url ? undefined : new Agent({ connect: { socketPath: target.socketPath } });
  const read = async (path: string) => {
    const res = await fetch(new URL(path, target.url || "http://localhost"), { dispatcher, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw Error("Device manager unavailable");
    return res.json();
  };
  return setInterval(() => void followCast(db, read, record).catch(() => undefined), 60_000).unref();
}
