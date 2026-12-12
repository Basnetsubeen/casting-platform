import { afterEach, describe, expect, it, vi } from "vitest";
import { control, roomControls } from "../src/room-controls.js";

const config = {
  ROOM_CONTROL_URL: "https://hotel.invalid",
  ROOM_CONTROL_TOKEN: "test-only",
  ROOM_CONTROL_MAP: JSON.stringify({
    "201": {
      lights: { Ceiling: "light.ceiling201", Night: "light.night201", Bath: "light.bath201" },
      scenes: { Cinema: "scene.cinema201" }, climate: "climate.room201",
      tv: "media_player.room201", channels: { "5": "ABC" },
    },
    "202": { lights: { Ceiling: "light.ceiling202" } },
  }),
};

describe("room controls", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("rejects invalid targets and duplicate entity assignments", () => {
    expect(() => roomControls({ ...config, ROOM_CONTROL_URL: "http://hotel.invalid" })).toThrow(/HTTPS/);
    expect(() => roomControls({ ...config, ROOM_CONTROL_MAP: config.ROOM_CONTROL_MAP.replace("ceiling202","ceiling201") })).toThrow(/Duplicate/);
    expect(control.safeParse({ type: "scene", name: "Cinema", room: "202" }).success).toBe(false);
    expect(control.safeParse({ type: "temperature", value: 27 }).success).toBe(false);
    expect(control.safeParse({ type: "temperature", value: 21.3 }).success).toBe(false);
  });

  it("dispatches only configured devices and channel IDs in the assigned room", async () => {
    const fetch = vi.fn(async (_url: URL, _options: RequestInit) => Response.json([]));
    vi.stubGlobal("fetch", fetch);
    const ctl = roomControls(config);
    expect(await ctl.send("202", { type: "scene", name: "Cinema" })).toBe(false);
    expect(await ctl.send("201", { type: "channel", number: 10 })).toBe(false);
    expect(await ctl.send("203", { type: "light", name: "Ceiling", on: true })).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    await ctl.send("201", { type: "channel", number: 5 });
    const [url, options] = fetch.mock.calls[0];
    expect(url.pathname).toBe("/api/services/media_player/play_media");
    expect(JSON.parse(String(options.body))).toEqual({ entity_id: "media_player.room201", media_content_id: "ABC", media_content_type: "channel" });
    expect(options.redirect).toBe("error");
  });

  it("bounds concurrent reads and isolates missing devices without losing the rest of the room", async () => {
    let concurrent = 0, peak = 0;
    const fetch = vi.fn(async (url: URL) => {
      peak = Math.max(peak, ++concurrent);
      await Promise.resolve();
      concurrent--;
      if (url.pathname.includes("bath")) throw new Error("offline");
      const state = url.pathname.includes("scene.") ? "unknown" : "on";
      return Response.json({ state, attributes: { media_content_id: "ABC", temperature: 21 } });
    });
    vi.stubGlobal("fetch", fetch);
    const snapshot = await roomControls(config).snapshot("201");
    expect(peak).toBeLessThanOrEqual(4);
    expect(fetch.mock.calls.every(([url]) => url.pathname.endsWith("201"))).toBe(true);
    expect(snapshot?.lights.find(l => l.name === "Bath")?.state).toBeNull();
    expect(snapshot?.scenes[0].state).toBe("unknown");
    expect(snapshot?.climate?.temp).toBe(21);
    expect(snapshot?.tv?.channel).toBe(5);
    expect(JSON.stringify(snapshot)).not.toContain("media_player.");
  });
});
