import { describe, expect, it } from "vitest";
import { API_BASE } from "../utils/apiBase";
import { imageSrc, isBack } from "../utils/mediaUrl";

describe("isBack", () => {
  it("accepts every remote's back key and nothing else", () => {
    for (const k of ["Escape", "Backspace", "GoBack", "BrowserBack", "XF86Back"]) expect(isBack(k)).toBe(true);
    expect(isBack("Enter")).toBe(false);
  });
});

describe("imageSrc", () => {
  it("loads hotel library images from the API and leaves other links alone", () => {
    expect(imageSrc("/media/files/abc")).toBe(`${API_BASE}/media/files/abc`);
    expect(imageSrc("https://cdn.example.com/a.png")).toBe("https://cdn.example.com/a.png");
    expect(imageSrc("/logo.png")).toBe("/logo.png");
    expect(imageSrc(null)).toBeNull();
    expect(imageSrc(undefined)).toBeUndefined();
  });
});
