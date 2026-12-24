import { describe, expect, it } from "vitest";
import { appsIn, namesText, withApp } from "../../cms/app/lib/line-apps.js";

describe("apps in a line rule", () => {
  it("adds and removes every name of an app, and keeps names typed by hand", () => {
    const one = withApp(["pay.example.com"], "netflix", true);
    expect(one).toContain("nflxvideo.net");
    expect(appsIn(one)).toMatchObject({ apps: [{ name: "Netflix" }], rest: ["pay.example.com"] });
    expect(namesText(one)).toBe("Netflix, pay.example.com");
    expect(withApp(one, "netflix", false)).toEqual(["pay.example.com"]);
    expect(withApp(one, "netflix", true)).toEqual(one);
  });
  it("does not call half an app the app, and counts long lists", () => {
    expect(appsIn(["netflix.com"])).toEqual({ apps: [], rest: ["netflix.com"] });
    expect(namesText(["a.example", "b.example", "c.example"])).toBe("a.example and 2 more");
  });
});
