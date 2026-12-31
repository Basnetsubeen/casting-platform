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
  | "users.manage"
  | "system.shell";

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
  ["site.devices.check", "Check a TV or Chromecast that isn’t working"],
  ["site.devices.restart", "Restart a TV or Chromecast"],
  ["site.guests.view", "See guest devices"],
  ["site.wifi.bandwidth", "Change guest bandwidth"],
  ["site.wifi.codes", "Create and revoke access codes"],
  ["site.network.allowlist", "Allow printers, phones and scanners"],
  ["site.review", "Decide about blocked and new devices"],
  ["site.content.tv", "Update TV icons and images"],
  ["site.content.cast", "Edit the casting landing page"],
  ["site.content.portal", "Edit the guest landing page"],
] as const;
export type SiteRight = (typeof SITE_RIGHTS)[number][0];

/** Starting points for a hotel's own staff. Every right can still be changed by hand. */
export const SITE_ROLES: [name: string, rights: SiteRight[]][] = [
  ["View only", ["site.devices.view"]],
  ["Front desk", ["site.devices.view", "site.devices.check", "site.guests.view", "site.wifi.bandwidth", "site.wifi.codes"]],
  ["Hotel IT", ["site.devices.view", "site.devices.check", "site.devices.restart", "site.guests.view", "site.wifi.bandwidth", "site.wifi.codes", "site.network.allowlist", "site.review"]],
  ["Marketing", ["site.content.tv", "site.content.cast", "site.content.portal"]],
  ["Hotel manager", SITE_RIGHTS.map(([r]) => r)],
];

export type PublicUser = {
  fleetHotels?: string[];
  siteRights?: SiteRight[];
  /** Parts of the organisation this account is limited to. */
  fleetUnits?: string[];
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
  passkeys?: number;
  /** Codes no longer sign them in. */
  passkeyOnly?: boolean;
  email?: string | null;
  passwordLogin?: boolean;
  ssoLinked?: boolean;
};
