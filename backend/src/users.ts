import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Passkey } from "./passkeys.js";
import { hashPassword } from "./passwords.js";
import { permissionsFor, ROLE_LABEL, type Permission, type Role } from "./permissions.js";

export type FleetScope = { fleetUnits: string[]; fleetSites: string[]; fleetGroups: string[]; fleetBrands: string[]; fleetRegions: string[]; fleetHotels: string[]; siteRights: string[] };
export type UserRecord = FleetScope & {
  privilegeRevision?: number;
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
  /** Sealed authenticator secret (see mfa.ts); null until set up. */
  mfaSecret: string | null;
  mfaLastStep: number | null;
  mfaRecovery: string[];
  passkeys: Passkey[];
  passkeyOnly: boolean;
  /** Fleet uses the invited work email to associate an approved directory identity. */
  email: string | null;
  passwordLogin: boolean;
  ssoProvider: string | null;
  ssoSubject: string | null;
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

export type UserCreate = Partial<FleetScope> &
  Partial<Pick<UserRecord, "email" | "passwordLogin">> & { username: string; displayName: string; passwordHash: string; role: Role };
export type UserPatch = Partial<
  FleetScope & Pick<UserRecord, "displayName" | "passwordHash" | "role" | "active" | "failedLogins" | "lockedUntil" | "lastLoginAt" | "mfaSecret" | "mfaLastStep" | "mfaRecovery" | "passkeys" | "passkeyOnly" | "email" | "passwordLogin" | "ssoProvider" | "ssoSubject">
>;

export interface UserStore {
  list(): Promise<UserRecord[]>;
  findById(id: string): Promise<UserRecord | null>;
  findByUsername(username: string): Promise<UserRecord | null>;
  findByEmail(email: string): Promise<UserRecord | null>;
  linkSso(id:string,email:string,provider:string,subject:string):Promise<UserRecord|null>;
  findBySso(provider: string, subject: string): Promise<UserRecord | null>;
  create(data: UserCreate): Promise<UserRecord>;
  /** With `was`, saves only while the passkeys are still those, so a sign-in can't bring back one removed at the same moment. */
  update(id: string, patch: UserPatch, was?: Passkey[]): Promise<UserRecord>;
  count(): Promise<number>;
  addAudit(e: Omit<AuditRecord, "id" | "at">): Promise<void>;
  /** Newest first. */
  listAudit(limit: number): Promise<AuditRecord[]>;
}

/** A username or email that another account already has. */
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
  mfaEnabled: boolean;
  passkeys: number;
  passkeyOnly: boolean;
  email: string | null;
  passwordLogin: boolean;
  ssoLinked: boolean;
};

export function toPublicUser(u: UserRecord): PublicUser {
  return {
    ...((u.role === "VIEWER" || u.role === "IT_TECHNICIAN") ? { fleetUnits: u.fleetUnits, fleetSites: u.fleetSites, fleetGroups: u.fleetGroups, fleetBrands: u.fleetBrands, fleetRegions: u.fleetRegions } : {}),
    ...(u.role === "SITE_STAFF" ? { fleetHotels: u.fleetHotels, siteRights: u.siteRights } : {}),
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    roleLabel: ROLE_LABEL[u.role],
    active: u.active,
    permissions: permissionsFor(u.role),
    lastLoginAt: u.lastLoginAt,
    locked: Boolean(u.lockedUntil && u.lockedUntil.getTime() > Date.now()),
    mfaEnabled: Boolean(u.mfaSecret),
    passkeys: u.passkeys.length,
    passkeyOnly: u.passkeyOnly,
    email: u.email,
    passwordLogin: u.passwordLogin,
    ssoLinked: Boolean(u.ssoSubject),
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

export class PasskeysChangedError extends Error {}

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
  async findByEmail(email: string) {
    return this.users.find((u) => u.email === email) ?? null;
  }
  async linkSso(id:string,email:string,provider:string,subject:string){
    const user=this.users.find(u=>u.id===id && u.email===email && !u.ssoSubject && u.active && (!u.lockedUntil || +u.lockedUntil<=Date.now()));
    if(!user||this.users.some(u=>u.ssoProvider===provider&&u.ssoSubject===subject))return null;
    return this.update(id,{ssoProvider:provider,ssoSubject:subject});
  }
  async findBySso(provider: string, subject: string) {
    return this.users.find((u) => u.ssoProvider === provider && u.ssoSubject === subject) ?? null;
  }
  async create(data: UserCreate) {
    const username = normalizeUsername(data.username);
    if (this.users.some((u) => u.username === username || (data.email && u.email === data.email))) throw new DuplicateUsernameError(username);
    const user: UserRecord = {
      fleetUnits: [], fleetSites: [], fleetGroups: [], fleetBrands: [], fleetRegions: [], fleetHotels: [], siteRights: [],
      email: null, passwordLogin: true, ssoProvider: null, ssoSubject: null,
      ...data,
      username,
      id: randomUUID(),
      active: true,
      failedLogins: 0,
      lockedUntil: null,
      lastLoginAt: null,
      createdAt: new Date(),
      mfaSecret: null,
      mfaLastStep: null,
      mfaRecovery: [],
      passkeys: [],
      passkeyOnly: false,
    };
    this.users.push(user);
    return user;
  }
  async update(id: string, patch: UserPatch, was?: Passkey[]) {
    const user = this.users.find((u) => u.id === id);
    if (!user) throw new Error(`No user ${id}`);
    if (patch.email && this.users.some((u) => u.id !== id && u.email === patch.email)) throw new DuplicateUsernameError(patch.email);
    if (was && JSON.stringify(was) !== JSON.stringify(user.passkeys)) throw new PasskeysChangedError();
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
    return (await this.db.user.findMany({ orderBy: { username: "asc" } })) as unknown as UserRecord[];
  }
  async findById(id: string) {
    return (await this.db.user.findUnique({ where: { id } })) as unknown as UserRecord | null;
  }
  async findByUsername(username: string) {
    return (await this.db.user.findUnique({ where: { username: normalizeUsername(username) } })) as unknown as UserRecord | null;
  }
  async findByEmail(email: string) {
    return (await this.db.user.findUnique({ where: { email } })) as unknown as UserRecord | null;
  }
  async linkSso(id:string,email:string,provider:string,subject:string){
    try{
      const linked=await this.db.user.updateMany({where:{id,email,active:true,ssoSubject:null,
        OR:[{lockedUntil:null},{lockedUntil:{lte:new Date()}}]},data:{ssoProvider:provider,ssoSubject:subject}});
      if(!linked.count)return null;
      const user=await this.findBySso(provider,subject);
      return user?.id===id?user:null;
    }catch(error){
      if((error as {code?:string}).code==="P2002")return null;
      throw error;
    }
  }
  async findBySso(provider: string, subject: string) {
    return (await this.db.user.findUnique({ where: { ssoProvider_ssoSubject: { ssoProvider: provider, ssoSubject: subject } } })) as unknown as UserRecord | null;
  }
  async create(data: UserCreate) {
    try {
      return (await this.db.user.create({ data: { ...data, username: normalizeUsername(data.username) } })) as unknown as UserRecord;
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") throw new DuplicateUsernameError(data.username);
      throw error;
    }
  }
  async update(id: string, patch: UserPatch, was?: Passkey[]) {
    try {
      return (await this.db.user.update({ where: { id, ...(was && { passkeys: { equals: was } }) }, data: patch })) as unknown as UserRecord;
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") throw new DuplicateUsernameError(patch.email ?? id);
      if (was && (error as { code?: string }).code === "P2025") throw new PasskeysChangedError();
      throw error;
    }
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
