import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { nftRuleset } from "../src/generators.js";
import { GUEST_SUBNET } from "../src/types.js";

const deploy = (f: string) => readFileSync(path.join(__dirname, "..", "deploy", f), "utf8");

describe("boot-time guest block", () => {
  it("drops forwarded guest traffic in portal-service's own table, which the first real load replaces", () => {
    const block = deploy("portal-block.nft");
    expect(block).toContain("table inet hotelgw_portal {");
    expect(block).toContain("type filter hook forward priority -10; policy accept;");
    expect(block).toContain('iifname { "port*", "pppoe*" } oifname { "port*", "pppoe*" } drop');
    expect(block).not.toContain(GUEST_SUBNET);
    const real = nftRuleset({ guestIf: "port2", wanIf: "port1", gateway: "10.10.20.1", subnet: GUEST_SUBNET } as never, []);
    expect(real.startsWith("table inet hotelgw_portal {}\ndelete table inet hotelgw_portal;")).toBe(true);
  });

  it("loads before the gateway firewall opens guest forwarding", () => {
    const unit = deploy("portal-block.service");
    expect(unit).toMatch(/^Before=.*network-config-service\.service/m);
    expect(unit).toMatch(/^Before=.*portal-service\.service/m);
    expect(unit).toContain("DefaultDependencies=no");
    expect(unit).toContain("ExecStart=/usr/sbin/nft -f /opt/portal-service/deploy/portal-block.nft");
  });
});
