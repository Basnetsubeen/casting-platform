import { describe, it, expect } from "vitest";
import { instructionSchema } from "../src/instruction-schema.js";

const base = {
  stepNumber: 1,
  title: "Connect your device",
  description: "Connect to the hotel's Wi-Fi network",
};

describe("instructionSchema", () => {
  it("accepts a real iconType string", () => {
    const result = instructionSchema.safeParse({ ...base, iconType: "qr" });
    expect(result.success).toBe(true);
  });

  it("accepts iconType omitted entirely", () => {
    const result = instructionSchema.safeParse(base);
    expect(result.success).toBe(true);
  });

  it("accepts iconType: null — the CMS sends null (not omission) to clear the field", () => {
    const result = instructionSchema.safeParse({ ...base, iconType: null });
    expect(result.success).toBe(true);
  });
});
