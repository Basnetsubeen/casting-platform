import { describe, expect, it } from "vitest";
import { isBack } from "../utils/mediaUrl";

describe("isBack", () => {
  it("accepts every remote's back key and nothing else", () => {
    for (const k of ["Escape", "Backspace", "GoBack", "BrowserBack", "XF86Back"]) expect(isBack(k)).toBe(true);
    expect(isBack("Enter")).toBe(false);
  });
});
