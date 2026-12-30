import { describe, expect, test } from "vitest";
import { judge, sfp, type Reading } from "../src/ports.js";

const now = 1_000_000_000;
const base: Reading = { id: "port3", role: "VLAN_TRUNK", present: true, carrier: true, speed: 1000, duplex: "full", errors: 0, packets: 100_000, changes: 1 };
const old = (change: Partial<Reading>) => [{ at: now - 500_000, ...base, ...change }];
const look = (change: Partial<Reading>, before = old({}), used = true) => judge({ ...base, ...change }, before, used);

describe("port lights", () => {
  test("a working port is steady", () => expect(look({})).toMatchObject({ light: "ok", text: "Connected at 1 Gbps" }));
  test("a cable pulled from a port in use is urgent for guests, less so for staff", () => {
    expect(look({ carrier: false })).toMatchObject({ light: "lost", level: "fault", cause: "lost" });
    expect(look({ carrier: false, role: "CORPORATE" })).toMatchObject({ light: "lost", level: "attention" });
  });
  test("a port that never had a cable is not a fault, except the internet", () => {
    expect(look({ carrier: false }, [], false)).toEqual({ light: "off", text: "No cable yet" });
    expect(look({ carrier: false, role: "WAN" }, [], false)).toMatchObject({ light: "lost", level: "attention" });
    for (const role of ["SPARE", "MGMT"]) expect(look({ carrier: false, role })).toEqual({ light: "off", text: "Nothing connected" });
  });
  test("a bad cable shows as a slow link, errors or a link that keeps dropping", () => {
    expect(look({ speed: 100 })).toMatchObject({ light: "attention", cause: "slow", text: "Slow link at 100 Mbps" });
    expect(look({ duplex: "half" })).toMatchObject({ light: "attention" });
    expect(look({ speed: 100, role: "PMS" }).light).toBe("ok");
    expect(look({ errors: 90, packets: 200_000 })).toMatchObject({ light: "attention", cause: "damaged", text: "Damaged data on this cable" });
    expect(look({ errors: 5, packets: 200_000 }).light).toBe("ok");
    expect(look({ changes: 7 })).toMatchObject({ light: "attention", cause: "drops", text: "Link dropped 3 times in 10 minutes" });
  });
  test("counters that restart don't look like a fault", () =>
    expect(look({ errors: 0, packets: 10, changes: 0 }, old({ errors: 5000, changes: 40 })).light).toBe("ok"));
  test("a socket this box doesn't have is left out", () => expect(look({ present: false }).light).toBe("absent"));
});

test("reads the maker and light level of a fibre module", () => {
  const text = "\tVendor name                               : FS\n\tVendor PN                                 : SFP-10GSR-85\n\tReceiver signal average optical power     : 0.4882 mW / -3.11 dBm\n\tLaser rx power low alarm                  : Off\n\tLaser rx power low warning                : On\n";
  expect(sfp(text)).toEqual({ maker: "FS", model: "SFP-10GSR-85", receiveDbm: -3.11, weak: true });
  expect(sfp("Cannot get module EEPROM information: Not supported")).toBeNull();
});

test("judges a phone or modem on USB by its link, not by a cable speed", () => {
  expect(look({ id: "port7", role: "WAN", speed: 12 }).light).toBe("ok");
  for (const gone of [{ present: false }, { carrier: false }]) expect(look({ id: "port7", role: "WAN", ...gone })).toMatchObject({ light: "lost", level: "attention", text: "Nothing connected over USB" });
});
