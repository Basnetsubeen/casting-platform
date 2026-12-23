import { expect, it, vi } from "vitest";
import { castMoves, followCast, type SetupDevice } from "../src/cast-follow.js";

const now = Date.parse("2026-12-23T10:00:00Z");
const room = { id: "r1", roomNumber: "1401", chromecastIp: "10.0.0.5" };
const device = (o: Partial<SetupDevice> = {}): SetupDevice => ({ roomNumber: "1401", kind: "tv", ip: "10.0.0.9", castBuiltIn: true, placed: true, state: { status: "online" }, ...o });
const move = (devices: SetupDevice[], arrivals: { ip: string; lastSeen: string }[] = []) => castMoves([room], devices, arrivals, now).map((m) => m.to);

it("points casting at the device staff listed for the room, or at the same device's new address", () => {
  expect(move([device()])).toEqual(["10.0.0.9"]);
  expect(move([device({ placed: undefined, previousIp: "10.0.0.5" })])).toEqual(["10.0.0.9"]);
  expect(move([device(), device({ kind: "cast-dongle", ip: "10.0.0.8" })])).toEqual(["10.0.0.8"]);
});

it("leaves casting alone when it can't be sure", () => {
  // Added by hand: staff chose the casting address themselves.
  expect(move([device({ placed: undefined })])).toEqual([]);
  expect(move([device({ placed: undefined, previousIp: "10.0.0.77" })])).toEqual([]);
  expect(move([device({ state: { status: "offline" } })])).toEqual([]);
  expect(move([device({ addressLost: true })])).toEqual([]);
  expect(move([device({ castBuiltIn: false })])).toEqual([]);
  expect(move([device({ roomNumber: "1402" })])).toEqual([]);
  expect(move([device(), device({ ip: "10.0.0.7" })])).toEqual([]);
  expect(move([device(), device({ ip: "10.0.0.5" })])).toEqual([]);
  // The present receiver is still on the network, just not registered.
  expect(move([device()], [{ ip: "10.0.0.5", lastSeen: "2026-12-23T09:59:00Z" }])).toEqual([]);
  expect(move([device()], [{ ip: "10.0.0.5", lastSeen: "2026-12-22T09:59:00Z" }])).toEqual(["10.0.0.9"]);
});

it("changes only the address it read, and records it", async () => {
  const db = { room: { findMany: vi.fn().mockResolvedValue([room]), updateMany: vi.fn().mockResolvedValue({ count: 1 }) } };
  const record = vi.fn();
  const read = async (path: string) => (path === "/devices" ? [device()] : { arrivals: [] });
  await followCast(db as never, read as never, record, now);
  expect(db.room.updateMany).toHaveBeenCalledWith({ where: { id: "r1", chromecastIp: "10.0.0.5" }, data: { chromecastIp: "10.0.0.9" } });
  expect(record).toHaveBeenCalledWith("1401");
  db.room.updateMany.mockClear();
  await followCast(db as never, async () => { throw Error("down"); }, record, now).catch(() => undefined);
  expect(db.room.updateMany).not.toHaveBeenCalled();
});
