import { describe, it, expect } from "vitest";
import { z } from "zod";
import { zodMessage } from "../src/zod-message.js";

describe("zodMessage", () => {
  it("formats a single top-level field error as 'field: message'", () => {
    const schema = z.object({ username: z.string() });
    const result = schema.safeParse({});
    expect(result.success).toBe(false);
    if (result.success) throw new Error("expected failure");

    expect(zodMessage(result.error)).toBe("username: Required");
  });

  it("joins multiple issues with '; ' so every problem is visible, not just the first", () => {
    const schema = z.object({ username: z.string(), password: z.string() });
    const result = schema.safeParse({});
    expect(result.success).toBe(false);
    if (result.success) throw new Error("expected failure");

    expect(zodMessage(result.error)).toBe(
      "username: Required; password: Required",
    );
  });

  it("joins nested paths with '.' so the field location is unambiguous", () => {
    const schema = z.object({
      managementNetwork: z.object({ address: z.string() }),
    });
    const result = schema.safeParse({ managementNetwork: {} });
    expect(result.success).toBe(false);
    if (result.success) throw new Error("expected failure");

    expect(zodMessage(result.error)).toBe("managementNetwork.address: Required");
  });

  it("labels a root-level issue (e.g. a refined object check) as '(root)'", () => {
    const schema = z
      .object({ a: z.number(), b: z.number() })
      .refine((v) => v.a < v.b, { message: "a must be less than b" });
    const result = schema.safeParse({ a: 2, b: 1 });
    expect(result.success).toBe(false);
    if (result.success) throw new Error("expected failure");

    expect(zodMessage(result.error)).toBe("(root): a must be less than b");
  });
});
