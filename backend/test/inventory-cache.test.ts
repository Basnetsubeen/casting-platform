import { describe, expect, it, vi } from "vitest";
import { InventoryCache, inventoryCache } from "../src/fleet/inventory-cache.js";

function stub() {
  let value: Buffer | null = null;
  return {
    status: "ready", getBuffer: vi.fn(async () => value),
    set: vi.fn(async (_k: string, b: Buffer) => { value = b; return "OK"; }),
  };
}
describe("bounded Fleet inventory cache", () => {
  it("coalesces simultaneous reads, encrypts pages and rejects replay under another scope", async () => {
    const db = stub(), load = vi.fn(async () => ({ hotel: "Orchard Green" }));
    const cache = new InventoryCache(db as never, "test");
    await Promise.all(Array.from({ length: 100 }, () => cache.read("A", load)));
    await cache.read("A", load);
    expect(load).toHaveBeenCalledTimes(1);
    expect(db.set.mock.calls[0][1].includes("Orchard Green")).toBe(false);
    expect(await cache.read("B", async () => "restricted")).toBe("restricted");
    db.set.mock.calls[1][1][15] ^= 1;
    expect(await cache.read("B", async () => "replaced")).toBe("replaced");
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11000);
    try { expect(await cache.read("B", async () => "expired")).toBe("expired"); }
    finally { clock.mockRestore(); }
  });
  it("uses the database during cache failure and never caches a failed query", async () => {
    const db = stub(), cache = new InventoryCache(db as never, "test");
    await expect(cache.read("A", async () => { throw Error("database"); })).rejects.toThrow("database");
    expect(db.set).not.toHaveBeenCalled();
    db.getBuffer.mockRejectedValueOnce(Error("offline"));
    expect(await cache.read("A", async () => 3)).toBe(3);
    expect(cache.available).toBe(false);
    expect(await cache.read("A", async () => 4)).toBe(4);
    expect(db.getBuffer).toHaveBeenCalledTimes(2);
  });
  it("does not connect without config or accept remote cleartext or insecure URL options", async () => {
    expect(await inventoryCache(null as never, undefined, "key")).toBeUndefined();
    for (const url of ["redis://:pass@remote", "rediss://remote", "rediss://:pass@remote/?tls=false"]) {
      await expect(inventoryCache(null as never, url, "key")).rejects.toThrow("authenticated");
    }
  });
});
