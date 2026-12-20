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

import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { allowedHeadend, inGuestSubnet } from "../src/guest-network.js";
it("keeps both guest segments private during changes, admits only current leases and fails closed", () => {
  const dir = mkdtempSync(join(tmpdir(), "guest-policy-"));
  try {
    vi.stubEnv("REQUIRE_GUEST_POLICY", "1");
    vi.stubEnv("NETWORK_CONFIG_SOCKET_PATH", join(dir, "network-config.sock"));
    expect(fromGuestWifi("10.0.1.8")).toBe(true);
    writeFileSync(
      join(dir, "guest-network.json"),
      JSON.stringify({
        headends: ["port1", "vlan403"],
        active: "10.0.0.0/22",
        subnets:["10.0.0.0/22","172.20.0.0/24"],
        protected: ["10.0.0.0/22","172.20.0.0/24", "10.10.20.0/24"],
      }),
    );
    expect(fromGuestWifi("::ffff:10.0.3.8")).toBe(true);
    expect(fromGuestWifi("10.0.4.8")).toBe(false);
    expect(fromGuestWifi("10.10.20.4")).toBe(true);
    expect(inGuestSubnet("10.10.20.4")).toBe(false);
    expect(inGuestSubnet("10.0.1.8")).toBe(true);
    expect(inGuestSubnet("172.20.0.12")).toBe(true);
    expect(fromGuestWifi("172.20.0.12")).toBe(true);
    expect(allowedHeadend("port2")).toBe(false);
    expect(allowedHeadend("vlan403")).toBe(true);
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});
