import { expect, it } from "vitest";
import { airWarning, equipmentWarning } from "../src/alerts/checks.js";

it("warns about switches and access points in counts, never as a failed service", () => {
  const e = { total: 14, offline: 0, faults: 0, unknown: 0 };
  expect(equipmentWarning(undefined)).toBeUndefined();
  expect(equipmentWarning(e)).toBeUndefined();
  expect(equipmentWarning({ ...e, unknown: 1 })).toBeUndefined();
  expect(equipmentWarning({ ...e, offline: 1 })).toBe("1 of 14 switches and access points stopped answering. Open Network, Switches and access points.");
  expect(equipmentWarning({ ...e, offline: 2, faults: 3 })).toBe("2 of 14 switches and access points stopped answering. 3 have a fault. Open Network, Switches and access points.");
  expect(equipmentWarning({ ...e, faults: 1 })).toBe("1 of 14 switches and access points has a fault. Open Network, Switches and access points.");
});

it("warns about copied Wi-Fi names and unknown access points, without naming them", () => {
  const a = { copies: 0, plugged: 0, off: 0, unread: false };
  expect(airWarning(undefined)).toBeUndefined();
  expect(airWarning(a)).toBeUndefined();
  expect(airWarning({ ...a, copies: 1 })).toBe("1 access point that isn’t yours uses the hotel’s Wi-Fi name. Open Network, Wi-Fi radio.");
  expect(airWarning({ ...a, copies: 2, plugged: 1 })).toBe("2 access points that aren’t yours use the hotel’s Wi-Fi name. 1 unknown access point is on a hotel cable. Open Network, Wi-Fi radio.");
  expect(airWarning({ ...a, off: 3 })).toBe("3 access points don’t answer their controller. Open Network, Wi-Fi radio.");
  expect(airWarning({ ...a, unread: true })).toBe("The Wi-Fi controller can’t be read. Open Network, Wi-Fi radio.");
});
