import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { jsonOrNull } from "../src/prisma-json.js";

describe("jsonOrNull", () => {
  it("converts an explicit null into Prisma.JsonNull", () => {
    expect(jsonOrNull(null)).toBe(Prisma.JsonNull);
  });

  it("passes undefined through unchanged (field omitted from the update)", () => {
    expect(jsonOrNull(undefined)).toBeUndefined();
  });

  it("passes a real value through unchanged", () => {
    const items = [{ label: "CAST", icon: "cast" }];
    expect(jsonOrNull(items)).toBe(items);
  });
});
