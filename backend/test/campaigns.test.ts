import { describe, expect, it } from "vitest";
import { advice, aimedAt, due, show, state, type Campaign, type Viewer } from "../src/campaigns.js";

const c = (o: Partial<Campaign> = {}): Campaign => ({ id: "a", title: "Spa offer", message: "20% off", priority: "NORMAL", isActive: true, startDate: null, endDate: null, backgroundColor: null, textColor: null,
  createdAt: new Date(2026, 11, 1), days: [], fromMinute: null, toMinute: null, audience: "all", audienceValues: [], tile: null, image: null, ...o });
const guest = { roomNumber: "101", stayId: "s1", isActive: true, guestDisplayName: "Ada", reservationId: "R", guestDeparture: null as Date | null, guestVip: null as string | null, guestLanguage: null as string | null };
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m); // 7 December 2026 is a Monday.
const who = (o: Partial<typeof guest> = {}): Viewer => ({ roomNumber: "101", guest: { ...guest, ...o }, groups: [{ id: "g1", stays: ["s1", "s9"] }] });

describe("when a campaign counts", () => {
  it("keeps to its dates, days and hours", () => {
    expect(due(c(), at(7, 12))).toBe(true);
    expect(due(c({ isActive: false }), at(7, 12))).toBe(false);
    expect(due(c({ startDate: at(8, 0) }), at(7, 12))).toBe(false);
    expect(due(c({ endDate: at(7, 11) }), at(7, 12))).toBe(false);
    const lunch = c({ days: [1, 2], fromMinute: 660, toMinute: 840 });
    expect(due(lunch, at(7, 12))).toBe(true);
    expect(due(lunch, at(7, 14))).toBe(false);
    expect(due(lunch, at(9, 12))).toBe(false);
  });
  it("hours past midnight belong to the day they begin", () => {
    const bar = c({ days: [5], fromMinute: 22 * 60, toMinute: 2 * 60 });
    expect(due(bar, at(11, 23))).toBe(true);
    expect(due(bar, at(12, 1))).toBe(true);
    expect(due(bar, at(11, 1))).toBe(false);
  });
  it("says where it stands", () => {
    expect([state(c(), at(7, 12)), state(c({ isActive: false }), at(7, 12)), state(c({ endDate: at(6, 0) }), at(7, 12)), state(c({ days: [2] }), at(7, 12))]).toEqual(["showing", "off", "ended", "waiting"]);
  });
});

describe("who a campaign is for", () => {
  it("matches rooms, groups, VIPs, languages and guests about to leave", () => {
    const now = at(7, 12);
    expect(aimedAt(c({ audience: "rooms", audienceValues: ["101"] }), who(), now)).toBe(true);
    expect(aimedAt(c({ audience: "rooms", audienceValues: ["102"] }), who(), now)).toBe(false);
    expect(aimedAt(c({ audience: "group", audienceValues: ["g1"] }), who(), now)).toBe(true);
    expect(aimedAt(c({ audience: "group", audienceValues: ["g1"] }), who({ stayId: "s2" }), now)).toBe(false);
    expect(aimedAt(c({ audience: "vip" }), who({ guestVip: "GOLD" }), now)).toBe(true);
    expect(aimedAt(c({ audience: "vip" }), who(), now)).toBe(false);
    expect(aimedAt(c({ audience: "language", audienceValues: ["de"] }), who({ guestLanguage: "DE-at" }), now)).toBe(true);
    const soon = new Date(Date.now() + 3600_000), late = new Date(Date.now() + 5 * 86400_000);
    expect(aimedAt(c({ audience: "leaving" }), who({ guestDeparture: soon }), new Date())).toBe(true);
    expect(aimedAt(c({ audience: "leaving" }), who({ guestDeparture: late }), new Date())).toBe(false);
  });
  it("shows nothing about the guest to a TV that isn't set up, or in an empty room", () => {
    const vip = c({ audience: "vip" });
    expect(aimedAt(vip, { roomNumber: "101", guest: null, groups: [] }, at(7, 12))).toBe(false);
    expect(aimedAt(vip, who({ guestVip: "GOLD", guestDisplayName: "", reservationId: "" }), at(7, 12))).toBe(false);
  });
  it("never shows a campaign for an audience this version doesn't know", () => {
    expect(aimedAt(c({ audience: "robots" }), who(), at(7, 12))).toBe(false);
  });
});

describe("what a TV gets", () => {
  it("puts urgent ones first, three at most, and leaves out who they are for", () => {
    const list = [c({ id: "1" }), c({ id: "2", priority: "URGENT" }), c({ id: "3", createdAt: at(5, 0) }), c({ id: "4", priority: "LOW" }), c({ id: "5", audience: "vip" })];
    const got = show(list, { roomNumber: "101", guest: null, groups: [] }, at(7, 12));
    expect(got.map((a) => a.id)).toEqual(["2", "3", "1"]);
    expect(Object.keys(got[0]).sort()).toEqual(["backgroundColor", "endDate", "id", "imageUrl", "isActive", "message", "priority", "startDate", "textColor", "tile", "title"]);
  });
  it("works with rows from before campaigns", () => {
    const { days, fromMinute, toMinute, audience, audienceValues, tile, image, createdAt, ...old } = c();
    expect(show([old], { roomNumber: "101", guest: null, groups: [] }, at(7, 12))).toHaveLength(1);
  });
});

describe("advice", () => {
  const base = { state: "showing" as const, days: 3, aimed: 40, reached: 30, opened: 6, tile: "menus", picture: true, fromMinute: null as number | null, toMinute: null as number | null, busiest: null as number | null };
  it("says nothing when it does well or is too new to judge", () => {
    expect(advice(base)).toBeNull();
    expect(advice({ ...base, days: 0.5, reached: 0 })).toBeNull();
    expect(advice({ ...base, reached: 8, opened: 0 })).toBeNull();
  });
  it("names the likely cause when no TV shows it", () => {
    expect(advice({ ...base, reached: 0 })).toContain("class");
  });
  it("suggests the hour guests look at the TV", () => {
    expect(advice({ ...base, fromMinute: 600, toMinute: 720, busiest: 19 })).toContain("19:00");
    expect(advice({ ...base, fromMinute: 1080, toMinute: 1260, busiest: 19 })).toBeNull();
  });
  it("suggests a picture when few open it", () => {
    expect(advice({ ...base, opened: 0, picture: false })).toContain("picture");
    expect(advice({ ...base, opened: 0 })).toContain("title");
    expect(advice({ ...base, opened: 0, tile: null })).toBeNull();
  });
});
