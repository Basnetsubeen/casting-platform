import type { Prisma, WakeUpCall } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { answer, setWake, snooze, validWakeTime, wakeState } from "../src/guest-services/wake.js";

const at = new Date("2026-12-14T07:00:00Z");
const plus = (ms: number) => new Date(at.getTime() + ms);
const call = (extra: Partial<WakeUpCall> = {}): WakeUpCall =>
  ({ roomId: "r1", at, setBy: "tv", snoozedUntil: null, answeredAt: null, handledAt: null, ...extra });

it("wakeState: none, upcoming, ringing from at, snoozed back to upcoming, missed at +5 min, answered", () => {
  expect(wakeState(null, at)).toBe("none");
  expect(wakeState(call(), plus(-1))).toBe("upcoming");
  expect(wakeState(call(), at)).toBe("ringing");
  expect(wakeState(call(), plus(299_999))).toBe("ringing");
  expect(wakeState(call(), plus(300_000))).toBe("missed");
  expect(wakeState(call({ snoozedUntil: plus(600_000) }), plus(60_000))).toBe("upcoming");
  expect(wakeState(call({ snoozedUntil: plus(600_000) }), plus(600_000))).toBe("ringing");
  expect(wakeState(call({ snoozedUntil: plus(600_000) }), plus(900_000))).toBe("missed");
  expect(wakeState(call({ answeredAt: plus(10_000) }), plus(10_000_000))).toBe("answered");
});

it("validWakeTime: in the future and within 26 hours", () => {
  expect(validWakeTime(at, at)).toBe(false);
  expect(validWakeTime(plus(1), at)).toBe(true);
  expect(validWakeTime(plus(26 * 3600_000), at)).toBe(true);
  expect(validWakeTime(plus(26 * 3600_000 + 1), at)).toBe(false);
});

function fakeTx(current: WakeUpCall | null) {
  const wakeUpCall = { findUnique: vi.fn().mockResolvedValue(current), upsert: vi.fn(), deleteMany: vi.fn(),
    update: vi.fn() };
  return { tx: { wakeUpCall } as unknown as Prisma.TransactionClient, wakeUpCall };
}

it("setWake upserts a new time, deletes a quiet call, and answers a ringing or missed call instead of deleting it", async () => {
  const next = plus(3600_000);
  let f = fakeTx(null);
  await setWake(f.tx, "r1", next, "tv", plus(-60_000));
  expect(f.wakeUpCall.upsert).toHaveBeenCalledWith({ where: { roomId: "r1" }, create: { roomId: "r1", at: next, setBy: "tv" },
    update: { at: next, setBy: "tv", snoozedUntil: null, answeredAt: null, handledAt: null } });
  f = fakeTx(call());
  await setWake(f.tx, "r1", null, "ipad", plus(-60_000));
  expect(f.wakeUpCall.deleteMany).toHaveBeenCalledWith({ where: { roomId: "r1" } });
  for (const now of [plus(60_000), plus(600_000)]) {
    f = fakeTx(call());
    await setWake(f.tx, "r1", null, "staff", now);
    expect(f.wakeUpCall.deleteMany).not.toHaveBeenCalled();
    expect(f.wakeUpCall.update).toHaveBeenCalledWith({ where: { roomId: "r1" }, data: { answeredAt: now } });
  }
});

it("snooze and answer act only on a ringing call", async () => {
  let f = fakeTx(call());
  expect(await snooze(f.tx, "r1", plus(60_000))).toBe(true);
  expect(f.wakeUpCall.update).toHaveBeenCalledWith({ where: { roomId: "r1" }, data: { snoozedUntil: plus(660_000) } });
  f = fakeTx(call());
  expect(await answer(f.tx, "r1", plus(60_000))).toBe(true);
  expect(f.wakeUpCall.update).toHaveBeenCalledWith({ where: { roomId: "r1" }, data: { answeredAt: plus(60_000) } });
  for (const c of [null, call()]) {
    f = fakeTx(c);
    expect(await snooze(f.tx, "r1", plus(-1))).toBe(false);
    expect(await answer(f.tx, "r1", plus(-1))).toBe(false);
    expect(f.wakeUpCall.update).not.toHaveBeenCalled();
  }
});
