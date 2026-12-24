import { expect, it } from "vitest";
import { equipmentWarning } from "../src/alerts/checks.js";

it("warns about switches and access points in counts, never as a failed service", () => {
  const e = { total: 14, offline: 0, faults: 0, unknown: 0 };
  expect(equipmentWarning(undefined)).toBeUndefined();
  expect(equipmentWarning(e)).toBeUndefined();
  expect(equipmentWarning({ ...e, unknown: 1 })).toBeUndefined();
  expect(equipmentWarning({ ...e, offline: 1 })).toBe("1 of 14 switches and access points stopped answering. Open Network, Switches and access points.");
  expect(equipmentWarning({ ...e, offline: 2, faults: 3 })).toBe("2 of 14 switches and access points stopped answering. 3 have a fault. Open Network, Switches and access points.");
  expect(equipmentWarning({ ...e, faults: 1 })).toBe("1 of 14 switches and access points has a fault. Open Network, Switches and access points.");
});
