import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { hashPassword } from "./passwords.js";
import { permissionsFor, ROLE_LABEL, type Permission, type Role } from "./permissions.js";

export type FleetScope = { fleetSites: string[]; fleetGroups: string[]; fleetBrands: string[]; fleetRegions: string[] };
export type UserRecord = FleetScope & {
  id: string;
  username: string;
  displayName: string;
  passwordHash: string;
  role: Role;
  active: boolean;
  failedLogins: number;
  lockedUntil: Date | null;
  lastLoginAt: Date | null;
  createdAt: Date;
};

export type AuditRecord = {
  id: string;
  at: Date;
  username: string;
  method: string;
  route: string;
  target: string | null;
  status: number;
};

export type UserCreate = Partial<FleetScope> & { username: string; displayName: string; passwordHash: string; role: Role };
export type UserPatch = Partial<
  FleetScope & Pick<UserRecord, "displayName" | "passwordHash" | "role" | "active" | "failedLogins" | "lockedUntil" | "lastLoginAt">
>;

export interface UserStore {
  list(): Promise<UserRecord[]>;
  findById(id: string): Promise<UserRecord | null>;
  findByUsername(username: string): Promise<UserRecord | null>;
  create(data: UserCreate): Promise<UserRecord>;
  update(id: string, patch: UserPatch): Promise<UserRecord>;
  count(): Promise<number>;
  addAudit(e: Omit<AuditRecord, "id" | "at">): Promise<void>;
  /** Newest first. */
  listAudit(limit: number): Promise<AuditRecord[]>;
}

export class DuplicateUsernameError extends Error {}

export function normalizeUsername(u: string): string {
  return u.trim().toLowerCase();
}

export type PublicUser = Partial<FleetScope> & {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  roleLabel: string;
  active: boolean;
  permissions: Permission[];
  lastLoginAt: Date | null;
  locked: boolean;
};

export function toPublicUser(u: UserRecord): PublicUser {
  return {
    ...((u.role === "VIEWER" || u.role === "IT_TECHNICIAN") ? { fleetSites: u.fleetSites, fleetGroups: u.fleetGroups, fleetBrands: u.fleetBrands, fleetRegions: u.fleetRegions } : {}),
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    roleLabel: ROLE_LABEL[u.role],
    active: u.active,
    permissions: permissionsFor(u.role),
    lastLoginAt: u.lastLoginAt,
    locked: Boolean(u.lockedUntil && u.lockedUntil.getTime() > Date.now()),
  };
}

/** A commissioning hash allows a new site to start without a plaintext bootstrap password. */
export async function ensureBootstrapAdmin(
  store: UserStore, username: string, password: string, commissioningHash = "", appliance = false,
): Promise<boolean> {
  if ((await store.count()) > 0) return false;
  if (commissioningHash && (password || !/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(commissioningHash))) {
    throw Error("Provide a valid ADMIN_SCRYPT alone for commissioning.");
  }
  if (!commissioningHash && (!password || (appliance && password.trim().length < 15))) {
    throw Error("Set ADMIN_SCRYPT or a unique administrator password before first boot.");
  }
  await store.create({
    username,
    displayName: "Administrator",
    passwordHash: commissioningHash ? "scrypt$" + commissioningHash.replace(":", "$") : await hashPassword(password),
    role: "ADMINISTRATOR",
  });
  return true;
}

/** In-memory store for tests. */
export class MemoryUserStore implements UserStore {
  private users: UserRecord[] = [];
  private audit: AuditRecord[] = [];

  async list() {
    return [...this.users];
  }
  async findById(id: string) {
    return this.users.find((u) => u.id === id) ?? null;
  }
  async findByUsername(username: string) {
    const n = normalizeUsername(username);
    return this.users.find((u) => u.username === n) ?? null;
  }
  async create(data: UserCreate) {
    const username = normalizeUsername(data.username);
    if (this.users.some((u) => u.username === username)) throw new DuplicateUsernameError(username);
    const user: UserRecord = {
      fleetSites: [], fleetGroups: [], fleetBrands: [], fleetRegions: [],
      ...data,
      username,
      id: randomUUID(),
      active: true,
      failedLogins: 0,
      lockedUntil: null,
      lastLoginAt: null,
      createdAt: new Date(),
    };
    this.users.push(user);
    return user;
  }
  async update(id: string, patch: UserPatch) {
    const user = this.users.find((u) => u.id === id);
    if (!user) throw new Error(`No user ${id}`);
    Object.assign(user, patch);
    return { ...user };
  }
  async count() {
    return this.users.length;
  }
  async addAudit(e: Omit<AuditRecord, "id" | "at">) {
    this.audit.push({ ...e, id: randomUUID(), at: new Date() });
  }
  async listAudit(limit: number) {
    return [...this.audit].reverse().slice(0, limit);
  }
}

export class PrismaUserStore implements UserStore {
  constructor(private readonly db: PrismaClient) {}

  async list() {
    return (await this.db.user.findMany({ orderBy: { username: "asc" } })) as UserRecord[];
  }
  async findById(id: string) {
    return (await this.db.user.findUnique({ where: { id } })) as UserRecord | null;
  }
  async findByUsername(username: string) {
    return (await this.db.user.findUnique({ where: { username: normalizeUsername(username) } })) as UserRecord | null;
  }
  async create(data: UserCreate) {
    try {
      return (await this.db.user.create({ data: { ...data, username: normalizeUsername(data.username) } })) as UserRecord;
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") throw new DuplicateUsernameError(data.username);
      throw error;
    }
  }
  async update(id: string, patch: UserPatch) {
    return (await this.db.user.update({ where: { id }, data: patch })) as UserRecord;
  }
  async count() {
    return this.db.user.count();
  }
  async addAudit(e: Omit<AuditRecord, "id" | "at">) {
    await this.db.auditEvent.create({ data: e });
  }
  async listAudit(limit: number) {
    return this.db.auditEvent.findMany({ orderBy: { at: "desc" }, take: limit });
  }
}
