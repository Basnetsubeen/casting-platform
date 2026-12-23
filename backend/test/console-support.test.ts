import { describe, expect, it } from "vitest";
import { castSteps, pickRooms, tvSteps } from "../../cms/app/lib/support.js";
import type { Device } from "../../cms/app/hooks/useDeviceManager.js";

const device = (change: Omit<Partial<Device>, "state"> & { state?: Partial<Device["state"]> } = {}): Device => ({
  id: "d1", name: "Room 401 TV", kind: "tv", platform: "android-tv", brand: "Sony", ip: "10.0.0.5", castBuiltIn: true, roomNumber: "401",
  ...change, state: { status: "online", checks: [], ...change.state },
});
const now = Date.parse("2026-12-24T10:00:00Z");
const phone = { guestSessionId: "s", guestDeviceId: "g", roomNumber: "401", chromecastIp: "10.0.0.5", createdAt: "2026-12-24T09:00:00Z", expiresAt: "2026-12-24T12:00:00Z" };

describe("picking rooms", () => {
  const rooms = ["401", "402", "410", "512", "5A", "Lobby"];
  it("reads numbers, ranges, floors and names, each room once", () => {
    expect(pickRooms("401-405, 5*, 402, lobby", rooms)).toEqual({ rooms: ["401", "402", "512", "5A", "Lobby"], unknown: [] });
  });
  it("names what matched nothing instead of skipping it quietly", () => {
    expect(pickRooms("401 999 700-710 410-401 9*", rooms)).toEqual({ rooms: ["401"], unknown: ["999", "700-710", "410-401", "9*"] });
  });
  it("picks nothing from empty text or a bare star", () => {
    expect(pickRooms("  ", rooms)).toEqual({ rooms: [], unknown: [] });
    expect(pickRooms("*", rooms)).toEqual({ rooms: [], unknown: ["*"] });
  });
});

describe("casting steps", () => {
  const find = (steps: ReturnType<typeof castSteps>, id: string) => steps.find((s) => s.id === id)!;
  it("stops at the first cause: a room without a receiver", () => {
    const steps = castSteps([], [], now);
    expect(find(steps, "receiver")).toMatchObject({ ok: false, href: "/casting/discovery" });
    expect(steps.filter((s) => s.id !== "receiver").every((s) => s.ok === null)).toBe(true);
  });
  it("passes a healthy room with a paired phone", () => {
    const steps = castSteps([device({ state: { status: "online", wifiSignal: -50, checks: [{ id: "cast", label: "Cast", ok: true, detail: "Answers" }] } })], [phone], now);
    expect(steps.every((s) => s.ok === true)).toBe(true);
  });
  it("carries over the device's own failed check and its fix", () => {
    const steps = castSteps([device({ state: { status: "degraded", checks: [{ id: "cast", label: "Cast control", ok: false, detail: "Port closed", hint: "Reboot the device." }] } })], [phone], now);
    expect(find(steps, "control")).toMatchObject({ ok: false, detail: expect.stringContaining("Port closed"), hint: "Reboot the device." });
  });
  it("never calls something healthy that wasn't measured", () => {
    const steps = castSteps([device({ state: { status: "unknown", wifiSignal: null } })], null, now);
    expect(find(steps, "network").ok).toBeNull();
    expect(find(steps, "wifi").ok).toBeNull();
    expect(find(steps, "phone").ok).toBeNull();
  });
  it("ignores a pairing that has run out", () => {
    expect(find(castSteps([device()], [{ ...phone, expiresAt: "2026-12-24T09:30:00Z" }], now), "phone").ok).not.toBe(true);
  });
  it("flags weak Wi-Fi", () => {
    expect(find(castSteps([device({ state: { wifiSignal: -82 } })], [phone], now), "wifi").ok).toBe(false);
  });
});

describe("TV steps", () => {
  const cls = (change = {}) => ({ id: "c", name: "Standard", published: {} as unknown, isDefault: true, ...change });
  const channel = (primary: "healthy" | "unhealthy" | "unchecked", backup: "healthy" | "unhealthy" | "unchecked" | null = null) =>
    ({ isActive: true, health: { primary: { status: primary }, backup: backup && { status: backup } } });
  const find = (steps: ReturnType<typeof tvSteps>, id: string) => steps.find((s) => s.id === id)!;
  it("explains a room class that was never published", () => {
    const steps = tvSteps({ devices: [device()], roomClass: "c", overrides: [], classes: [cls({ published: null })], channels: [channel("healthy")], stale: false });
    expect(find(steps, "screen")).toMatchObject({ ok: false, href: "/iptv/classes" });
  });
  it("counts a channel as working while its backup feed works", () => {
    const steps = tvSteps({ devices: [device()], roomClass: null, overrides: [], classes: [cls()], channels: [channel("unhealthy", "healthy"), channel("healthy")], stale: false });
    expect(find(steps, "channels").ok).toBe(true);
  });
  it("doesn't trust an old channel check or one this role can't see", () => {
    const input = { devices: [device()], roomClass: null, overrides: [], classes: [cls()], channels: [channel("healthy")], stale: true };
    expect(find(tvSteps(input), "channels").ok).toBeNull();
    expect(find(tvSteps({ ...input, channels: null, classes: null }), "channels").ok).toBeNull();
    expect(find(tvSteps({ ...input, channels: null, classes: null }), "screen").ok).toBeNull();
  });
  it("uses a single TV's own class over the room's", () => {
    const steps = tvSteps({ devices: [device()], roomClass: "c", overrides: [{ deviceId: "d1", tvClassId: "x" }], classes: [cls(), cls({ id: "x", name: "Suite", published: null, isDefault: false })], channels: [], stale: false });
    expect(find(steps, "screen").ok).toBe(false);
  });
});
