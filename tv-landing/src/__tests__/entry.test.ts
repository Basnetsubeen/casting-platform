import { describe, expect, it } from "vitest";
import { entryFor } from "../utils/entry";

describe("entryFor", () => {
  it("sends phone pages to a device-width viewport", () => {
    expect(entryFor("?view=live")).toEqual({ page: "live", phoneViewport: true });
    expect(entryFor("?view=room")).toEqual({ page: "room", phoneViewport: true });
    expect(entryFor("?view=screen")).toEqual({ page: "screen", phoneViewport: false });
    expect(entryFor("?view=portal")).toEqual({ page: "portal", phoneViewport: true });
    expect(entryFor("?pair=1")).toEqual({ page: "app", phoneViewport: true });
  });
  it("keeps the TV at the fixed 1920 viewport", () => {
    expect(entryFor("?view=tv&room=101")).toEqual({ page: "app", phoneViewport: false });
    expect(entryFor("")).toEqual({ page: "app", phoneViewport: false });
  });
});
