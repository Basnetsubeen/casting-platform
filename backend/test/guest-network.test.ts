import { describe, expect, it } from "vitest";
import { fromGuestWifi } from "../src/guest-network.js";

describe("fromGuestWifi", () => {
  it("is true for addresses in the guest Wi-Fi subnet, plain or IPv4-mapped", () => {
    expect(fromGuestWifi("10.10.20.57")).toBe(true);
    expect(fromGuestWifi("::ffff:10.10.20.200")).toBe(true);
  });

  it("is false for TV, staff and other addresses", () => {
    expect(fromGuestWifi("10.10.21.5")).toBe(false);
    expect(fromGuestWifi("10.10.40.9")).toBe(false);
    expect(fromGuestWifi("172.20.0.1")).toBe(false);
    expect(fromGuestWifi("::1")).toBe(false);
  });
});
