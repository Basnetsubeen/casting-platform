export const PERMISSIONS = [
  "system.view",
  "backups.manage",
  "tablets.manage",
  "guests.manage",
  "content.manage",
  "config.manage",
  "network.manage",
  "devices.view",
  "devices.control",
  "devices.manage",
  "users.manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLES = ["ADMINISTRATOR", "IT_TECHNICIAN", "FRONT_DESK", "CONTENT_EDITOR", "VIEWER"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  ADMINISTRATOR: PERMISSIONS,
  IT_TECHNICIAN: ["system.view", "devices.view", "devices.control", "devices.manage", "network.manage", "config.manage"],
  FRONT_DESK: ["system.view", "guests.manage", "devices.view", "devices.control"],
  CONTENT_EDITOR: ["content.manage"],
  VIEWER: ["system.view", "devices.view"],
};

export const ROLE_LABEL: Record<Role, string> = {
  ADMINISTRATOR: "Administrator",
  IT_TECHNICIAN: "IT technician",
  FRONT_DESK: "Front desk",
  CONTENT_EDITOR: "Content editor",
  VIEWER: "Viewer",
};

export function permissionsFor(role: Role): Permission[] {
  return [...ROLE_PERMISSIONS[role]];
}

/**
 * Permission needed for a device-manager call through `/api/dm/<path>`. Anything not recognised
 * as a read or a device action needs `devices.manage`, so new endpoints start closed.
 */
export function dmPermission(method: string, path: string): Permission {
  const p = path.split("?")[0].replace(/^\/+/, "");
  if (method === "GET") return "devices.view";
  if (method === "POST" && (/^devices\/[^/]+\/(actions\/[^/]+|refresh|diagnostics)$/.test(p) || p === "devices/bulk")) {
    return "devices.control";
  }
  return "devices.manage";
}
