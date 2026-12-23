import { describe, expect, it } from "vitest";
import {
  CODE_ALPHABET,
  checkCode,
  codeStatus,
  generateCode,
  localDay,
  normalizeCode,
  resolveRate,
  surnameMatches,
  termsExpiry,
  type WifiCode,
  type WifiPlan,
} from "../src/wifi.js";

const now = new Date("2026-12-03T12:00:00Z");
const hours = (h: number) => new Date(now.getTime() + h * 3_600_000);

const plan: WifiPlan = {
  id: "p1",
  name: "Standard",
  downKbps: 10000,
  upKbps: 5000,
  maxDevices: 2,
  durationMinutes: 24 * 60,
  isFreePlan: false,
  active: true,
  priceCents: 0,
  description: "",
  createdAt: now,
  updatedAt: now,
};

function code(patch: Partial<WifiCode> = {}): WifiCode {
  return {
    id: "c1",
    code: "ABCD2345",
    kind: "GUEST",
    planId: "p1",
    downKbps: null,
    upKbps: null,
    maxDevices: null,
    areaIds: [],
    validFrom: null,
    validUntil: null,
    firstUsedAt: null,
    note: null,
    createdBy: "frontdesk",
    revokedAt: null,
    createdAt: now,
    ...patch,
  };
}

describe("codes", () => {
  it("generates 8 characters from the unambiguous alphabet", () => {
    for (let i = 0; i < 1000; i++) {
      const c = generateCode();
      expect(c).toHaveLength(8);
      for (const ch of c) expect(CODE_ALPHABET).toContain(ch);
      expect(c).not.toMatch(/[01OIL]/);
    }
  });

  it("normalises what a guest types", () => {
    expect(normalizeCode(" ab-cd 23ef ")).toBe("ABCD23EF");
  });
});

describe("resolveRate", () => {
  it("uses the plan, then the code's override, then the session's", () => {
    expect(resolveRate(plan)).toEqual({ downKbps: 10000, upKbps: 5000 });
    expect(resolveRate(plan, code({ downKbps: 20000 }))).toEqual({ downKbps: 20000, upKbps: 5000 });
    expect(resolveRate(plan, code({ downKbps: 20000 }), { downKbps: 3000, upKbps: 1000 })).toEqual({ downKbps: 3000, upKbps: 1000 });
  });
});

describe("checkCode", () => {
  const mac = "aa:bb:cc:dd:ee:01";

  it("refuses a revoked code", () => {
    const r = checkCode(code({ revokedAt: hours(-1) }), plan, [], mac, now);
    expect(r).toMatchObject({ ok: false, reason: "REVOKED", message: "That code is no longer valid. Ask the front desk." });
  });

  it("refuses a shared code before and after its dates", () => {
    expect(checkCode(code({ kind: "SHARED", validFrom: hours(1), validUntil: hours(5) }), plan, [], mac, now)).toMatchObject({
      ok: false,
      reason: "NOT_YET",
      message: "That code isn't active yet.",
    });
    expect(checkCode(code({ kind: "SHARED", validFrom: hours(-5), validUntil: hours(-1) }), plan, [], mac, now)).toMatchObject({
      ok: false,
      reason: "EXPIRED",
      message: "That code has expired. Ask the front desk for a new one.",
    });
  });

  it("lets a shared code run until its end date", () => {
    expect(checkCode(code({ kind: "SHARED", validFrom: hours(-1), validUntil: hours(5) }), plan, [], mac, now)).toEqual({
      ok: true,
      expiresAt: hours(5),
    });
  });

  it("starts a guest code's clock on first use", () => {
    expect(checkCode(code(), plan, [], mac, now)).toEqual({ ok: true, expiresAt: hours(24) });
    expect(checkCode(code({ firstUsedAt: hours(-2) }), plan, [], mac, now)).toEqual({ ok: true, expiresAt: hours(22) });
    expect(checkCode(code({ firstUsedAt: hours(-25) }), plan, [], mac, now)).toMatchObject({ ok: false, reason: "EXPIRED" });
  });

  it("refuses a device over the limit but not a device already on the code", () => {
    const others = [{ mac: "aa:bb:cc:dd:ee:08" }, { mac: "aa:bb:cc:dd:ee:09" }];
    expect(checkCode(code(), plan, others, mac, now)).toMatchObject({
      ok: false,
      reason: "FULL",
      message: "This code is already in use on 2 devices. Ask the front desk.",
    });
    expect(checkCode(code(), plan, [others[0], { mac }], mac, now)).toMatchObject({ ok: true });
    expect(checkCode(code({ maxDevices: 3 }), plan, others, mac, now)).toMatchObject({ ok: true });
  });

  it("refuses a code whose plan is switched off", () => {
    expect(checkCode(code(), { ...plan, active: false }, [], mac, now)).toMatchObject({ ok: false, reason: "PLAN_OFF" });
  });
});

describe("codeStatus", () => {
  it("names where a code is in its life", () => {
    expect(codeStatus(code(), plan, now)).toBe("unused");
    expect(codeStatus(code({ firstUsedAt: hours(-1) }), plan, now)).toBe("active");
    expect(codeStatus(code({ firstUsedAt: hours(-30) }), plan, now)).toBe("expired");
    expect(codeStatus(code({ revokedAt: hours(-1), firstUsedAt: hours(-1) }), plan, now)).toBe("revoked");
    expect(codeStatus(code({ kind: "SHARED", validFrom: hours(1), validUntil: hours(3) }), plan, now)).toBe("unused");
    expect(codeStatus(code({ kind: "SHARED", validFrom: hours(-1), validUntil: hours(3) }), plan, now)).toBe("active");
  });
});

describe("dates", () => {
  it("gives the free plan's expiry", () => {
    expect(termsExpiry({ ...plan, durationMinutes: 60 }, now)).toEqual(hours(1));
  });

  it("uses the gateway's local date for a day", () => {
    expect(localDay(new Date(2026, 11, 3, 23, 59))).toBe("2026-12-03");
    expect(localDay(new Date(2026, 0, 5, 0, 1))).toBe("2026-01-05");
  });
});

describe("surnameMatches", () => {
  it("matches the surname in the name staff typed at check-in, ignoring case and accents", () => {
    expect(surnameMatches("Jane Müller", "muller")).toBe(true);
    expect(surnameMatches("Jane Müller", "MÜLLER")).toBe(true);
    expect(surnameMatches("Mr. & Mrs. O'Brien", "o'brien")).toBe(true);
    expect(surnameMatches("Ana García-López", "García-López")).toBe(true);
    expect(surnameMatches("Ana García-López", "lopez")).toBe(true);
  });

  it("refuses titles, fragments and empty input", () => {
    expect(surnameMatches("Mr Smith", "mr")).toBe(false);
    expect(surnameMatches("The Smith family", "family")).toBe(false);
    expect(surnameMatches("Jane Smith", "smi")).toBe(false);
    expect(surnameMatches("Jane Smith", " ")).toBe(false);
    expect(surnameMatches("Jane Smith", "smith jones")).toBe(false);
  });
});
