import { describe, expect, it } from "vitest";
import { dmPermission, PERMISSIONS, permissionsFor } from "../src/permissions.js";

describe("roles", () => {
  it("maps roles", () => {
    expect(permissionsFor("ADMINISTRATOR")).toEqual([...PERMISSIONS]);
    expect(permissionsFor("IT_TECHNICIAN").sort()).toEqual(["config.manage", "devices.control", "devices.manage", "devices.view", "network.manage", "system.view"]);
    expect(permissionsFor("FRONT_DESK").sort()).toEqual(["devices.control", "devices.view", "guests.manage", "system.view"]);
    expect(permissionsFor("CONTENT_EDITOR")).toEqual(["content.manage"]);
    expect(permissionsFor("VIEWER").sort()).toEqual(["devices.view", "system.view"]);
  });
});

describe("dmPermission", () => {
  it("classifies dm routes", () => {
    expect(dmPermission("GET", "devices/321")).toBe("devices.view");
    expect(dmPermission("GET", "devices?status=offline")).toBe("devices.view");
    expect(dmPermission("POST", "devices/321/actions/adb:reboot")).toBe("devices.control");
    expect(dmPermission("POST", "devices/321/refresh")).toBe("devices.control");
    expect(dmPermission("POST", "devices/321/diagnostics")).toBe("devices.control");
    expect(dmPermission("POST", "casting/test/321")).toBe("devices.control");
    expect(dmPermission("POST", "casting/rules")).toBe("devices.manage");
    expect(dmPermission("POST", "devices/bulk")).toBe("devices.control");
    expect(dmPermission("POST", "devices")).toBe("devices.manage");
    expect(dmPermission("PATCH", "devices/321")).toBe("devices.manage");
    expect(dmPermission("DELETE", "devices/321")).toBe("devices.manage");
    expect(dmPermission("POST", "discover?windowMs=4000")).toBe("devices.manage");
    expect(dmPermission("GET", "equipment/1")).toBe("devices.view");
    for (const [method, path] of [["POST", "equipment"], ["PATCH", "equipment/1"], ["DELETE", "equipment/1"], ["POST", "equipment/found"], ["POST", "equipment/1/restart"], ["POST", "equipment/restart"], ["POST", "air"], ["PATCH", "air"], ["DELETE", "air"], ["POST", "air/look"], ["POST", "air/move"], ["POST", "air/back"], ["POST", "air/known"]]) expect(dmPermission(method, path)).toBe("network.manage");
  });

  it("classifies unknown dm routes as devices.manage", () => {
    expect(dmPermission("POST", "firmware")).toBe("devices.manage");
    expect(dmPermission("PUT", "devices/321")).toBe("devices.manage");
  });
});
