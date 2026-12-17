import { describe, expect, it } from "vitest";
import { hashPassword, passwordProblem, verifyPassword } from "../src/passwords.js";

describe("passwords", () => {
  it("hashes and verifies", async () => {
    const h = await hashPassword("correct horse");
    expect(h).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(await verifyPassword("correct horse", h)).toBe(true);
    expect(await verifyPassword("wrong horse!", h)).toBe(false);
    expect(await verifyPassword("x", "garbage")).toBe(false);
  });

  it("uses a fresh salt each time", async () => {
    expect(await hashPassword("same password")).not.toBe(await hashPassword("same password"));
  });

  it("enforces length", () => {
    expect(passwordProblem("short")).toBe("Password must be at least 10 characters.");
    expect(passwordProblem("long enough")).toBeNull();
  });
});
