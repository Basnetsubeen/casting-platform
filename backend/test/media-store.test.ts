import { describe, it, expect } from "vitest";
import { MemoryMediaStore } from "../src/media/store.js";
import { NotFound } from "../src/tv/store.js";

describe("memory media store", () => {
  it("createUploaded sets url and uploaded", async () => {
    const s = new MemoryMediaStore();
    const m = await s.createUploaded({ id: "a1", title: "Pool", type: "IMAGE", fileName: "pool.jpg", mime: "image/jpeg", bytes: 10 });
    expect(m).toMatchObject({ url: "/media/files/a1", uploaded: true, posterId: null });
    expect(await s.item("a1")).toEqual(m);
  });
  it("updatePlaylist keeps itemIds order", async () => {
    const s = new MemoryMediaStore();
    const p = await s.createPlaylist({ name: "Spa", kind: "AUDIO", itemIds: ["c", "a"] });
    const u = await s.updatePlaylist(p.id, { itemIds: ["b", "c", "a"] });
    expect(u.itemIds).toEqual(["b", "c", "a"]);
    expect(u.kind).toBe("AUDIO");
  });
  it("removeItem of an unknown id throws NotFound", async () => {
    await expect(new MemoryMediaStore().removeItem("nope")).rejects.toBeInstanceOf(NotFound);
  });
});
