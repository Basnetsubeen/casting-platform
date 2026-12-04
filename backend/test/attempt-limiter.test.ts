import { describe, expect, it } from "vitest";
import { AttemptLimiter } from "../src/attempt-limiter.js";

describe("AttemptLimiter", () => {
  it("blocks a source after too many failures in the window, and forgets them after it", () => {
    const limit = new AttemptLimiter(3, 60_000);
    for (let i = 0; i < 3; i++) {
      expect(limit.blocked("ip", 1000)).toBe(false);
      limit.fail("ip", 1000);
    }
    expect(limit.blocked("ip", 1000)).toBe(true);
    expect(limit.blocked("other", 1000)).toBe(false);
    expect(limit.blocked("ip", 61_001)).toBe(false);
  });
});
