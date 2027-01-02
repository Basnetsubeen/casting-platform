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
  /** Full control of the device's operating system. Administrators only, and never from the hub. */
  "system.shell",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLES = ["ADMINISTRATOR", "IT_TECHNICIAN", "FRONT_DESK", "CONTENT_EDITOR", "VIEWER", "SITE_STAFF"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  ADMINISTRATOR: PERMISSIONS,
  IT_TECHNICIAN: ["system.view", "devices.view", "devices.control", "devices.manage", "network.manage", "config.manage"],
  FRONT_DESK: ["system.view", "guests.manage", "devices.view", "devices.control"],
  CONTENT_EDITOR: ["content.manage"],
  VIEWER: ["system.view", "devices.view"],
  // Hub only. Site staff use the /api/site routes, checked against SITE_RIGHTS, never these permissions.
  SITE_STAFF: [],
};

export const ROLE_LABEL: Record<Role, string> = {
  ADMINISTRATOR: "Administrator",
  IT_TECHNICIAN: "IT technician",
  FRONT_DESK: "Front desk",
  CONTENT_EDITOR: "Content editor",
  VIEWER: "Viewer",
  SITE_STAFF: "Site staff",
};

/** What hub site staff can do at their hotels. Each hotel allows a subset; each account holds a subset. */
export const SITE_RIGHTS = [
  "site.devices.view",
  "site.devices.check",
  "site.devices.restart",
  "site.guests.view",
  "site.wifi.bandwidth",
  "site.wifi.codes",
  "site.network.allowlist",
  "site.review",
  "site.content.tv",
  "site.content.cast",
  "site.content.portal",
] as const;
export type SiteRight = (typeof SITE_RIGHTS)[number];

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
  if (method === "POST" && (/^devices\/[^/]+\/(actions\/[^/]+|refresh|diagnostics)$/.test(p) || /^casting\/test\/[^/]+$/.test(p) || p === "devices/bulk")) {
    return "devices.control";
  }
  // Switches and access points are part of the network, so the people who run it look after them.
  return /^(equipment|air)(\/|$)/.test(p) ? "network.manage" : "devices.manage";
}
