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

export type Role = "ADMINISTRATOR" | "IT_TECHNICIAN" | "FRONT_DESK" | "CONTENT_EDITOR" | "VIEWER";

export const ROLE_LABEL: Record<Role, string> = {
  ADMINISTRATOR: "Administrator",
  IT_TECHNICIAN: "IT technician",
  FRONT_DESK: "Front desk",
  CONTENT_EDITOR: "Content editor",
  VIEWER: "Viewer",
};

export const ROLE_DESCRIPTION: Record<Role, string> = {
  ADMINISTRATOR: "Everything, including users and the audit log",
  IT_TECHNICIAN: "Devices, network ports, configuration and system status",
  FRONT_DESK: "Guests and rooms, system status, and device actions such as reboot",
  CONTENT_EDITOR: "Menus, pages, announcements, media and the TV landing screen",
  VIEWER: "System status and devices, read-only",
};

export type PublicUser = {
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
