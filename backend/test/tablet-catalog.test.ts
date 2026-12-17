import { expect, it, vi } from "vitest";
import { sharedRead } from "../src/tablet-catalog.js";

it("combines simultaneous catalog reads per appliance and refreshes after expiry", async () => {
  vi.useFakeTimers();
  try {
    const load = vi.fn(async () => "A");
    const a = sharedRead(load);
    const b = sharedRead(async () => "B");
    expect(await Promise.all(Array.from({ length: 300 }, a))).toEqual(Array(300).fill("A"));
    expect(await b()).toBe("B");
    await a();
    expect(load).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3000);
    await a();
    expect(load).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it("recovers immediately after a failed catalog read", async () => {
  const read = sharedRead(vi.fn(async () => "ready").mockRejectedValueOnce(Error("offline")));
  await expect(read()).rejects.toThrow("offline");
  expect(await read()).toBe("ready");
});
