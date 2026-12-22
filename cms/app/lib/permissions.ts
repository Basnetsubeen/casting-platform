// Mirrors backend/src/permissions.ts; the backend enforces, the console only hides.
export type Permission =
  | "system.view"
  | "backups.manage"
  | "tablets.manage"
  | "guests.manage"
  | "content.manage"
  | "config.manage"
  | "network.manage"
  | "devices.view"
  | "devices.control"
  | "devices.manage"
  | "users.manage";

export type Role = "ADMINISTRATOR" | "IT_TECHNICIAN" | "FRONT_DESK" | "CONTENT_EDITOR" | "VIEWER" | "SITE_STAFF";

export const ROLE_LABEL: Record<Role, string> = {
  ADMINISTRATOR: "Administrator",
  IT_TECHNICIAN: "IT technician",
  FRONT_DESK: "Front desk",
  CONTENT_EDITOR: "Content editor",
  VIEWER: "Viewer",
  SITE_STAFF: "Site staff",
};

export const ROLE_DESCRIPTION: Record<Role, string> = {
  ADMINISTRATOR: "Everything, including users and the audit log",
  IT_TECHNICIAN: "Devices, network ports, configuration and system status",
  FRONT_DESK: "Guests and rooms, system status, and device actions such as reboot",
  CONTENT_EDITOR: "Menus, pages, announcements, media and the TV landing screen",
  VIEWER: "System status and devices, read-only",
  SITE_STAFF: "Their own hotels only, with the rights each hotel allows",
};

// Mirrors SITE_RIGHTS in backend/src/permissions.ts, in the same order.
export const SITE_RIGHTS = [
  ["site.devices.view", "See TVs, Chromecasts and rooms"],
  ["site.guests.view", "See guest devices"],
  ["site.wifi.bandwidth", "Change guest bandwidth"],
  ["site.wifi.codes", "Create and revoke access codes"],
  ["site.network.allowlist", "Allow printers, phones and scanners"],
  ["site.content.tv", "Update TV icons and images"],
  ["site.content.cast", "Edit the casting landing page"],
  ["site.content.portal", "Edit the guest landing page"],
] as const;
export type SiteRight = (typeof SITE_RIGHTS)[number][0];

export type PublicUser = {
  fleetHotels?: string[];
  siteRights?: SiteRight[];
  fleetGroups?: string[];
  fleetSites?: string[];
  fleetBrands?: string[];
  fleetRegions?: string[];
  id: string;
  username: string;
  displayName: string;
  role: Role;
  roleLabel: string;
  active: boolean;
  permissions: Permission[];
  lastLoginAt: string | null;
  locked: boolean;
  /** Hub accounts only: an authenticator is set up. */
  mfaEnabled?: boolean;
  email?: string | null;
  passwordLogin?: boolean;
  ssoLinked?: boolean;
};

export type Workspace = "overview" | "devices" | "operations" | "content" | "configuration";

/** A workspace is shown when the user has any one of these. */
export const WORKSPACE_PERMISSIONS: Record<Workspace, Permission[]> = {
  overview: [],
  devices: ["devices.view"],
  operations: ["system.view", "guests.manage"],
  content: ["content.manage"],
  configuration: ["config.manage", "network.manage", "users.manage"],
};

export function canOpen(user: PublicUser | null, workspace: Workspace): boolean {
  const needed = WORKSPACE_PERMISSIONS[workspace];
  return needed.length === 0 || needed.some((p) => user?.permissions.includes(p));
}
