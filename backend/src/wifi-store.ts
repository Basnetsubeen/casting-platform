import { isDeepStrictEqual } from "node:util";
import type { AccessSettings } from "./room-wifi.js";
import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { Area, AreaInput, Charge, ChargeInput, ChargeState, Promo, SignInPage } from "./areas.js";
import { readAutoShare, type AutoShare } from "./auto-share.js";
import type { DeviceRule, FairUse } from "./fair-use.js";
import type { PortalSettings, WifiCode, WifiCodeKind, WifiEndReason, WifiMethod, WifiPlan, WifiSession } from "./wifi.js";

export type PlanCreate = Pick<WifiPlan, "name" | "downKbps" | "upKbps" | "maxDevices" | "durationMinutes"> &
  Partial<Pick<WifiPlan, "isFreePlan" | "active" | "priceCents" | "description" | "dataMb" | "dataPer" | "slowDownKbps" | "slowUpKbps">>;
export type PlanPatch = Partial<Omit<WifiPlan, "id" | "createdAt" | "updatedAt">>;
export type CodeCreate = { kind: WifiCodeKind; planId: string; createdBy: string } & Partial<
  Pick<WifiCode, "downKbps" | "upKbps" | "maxDevices" | "maxUses" | "dataMb" | "validFrom" | "validUntil" | "note" | "roomNumber" | "areaIds">
>;
export type CodePatch = Partial<Pick<WifiCode, "firstUsedAt" | "revokedAt" | "validFrom" | "validUntil" | "planId" | "areaIds" | "maxDevices" | "downKbps" | "upKbps" | "note">>;
export type SessionStart = Pick<
  WifiSession,
  "mac" | "ip" | "method" | "planId" | "codeId" | "downKbps" | "upKbps" | "startedAt" | "expiresAt"
> & { areaId?: string | null };
export type SessionPatch = Partial<
  Pick<WifiSession, "ip" | "downKbps" | "upKbps" | "expiresAt" | "bytesDown" | "bytesUp" | "lastDownCounter" | "lastUpCounter">
>;
export type UsageRow = { day: string; mac: string; codeId: string; planId: string; bytesDown: number; bytesUp: number };
export type Asset = { id: string; mime: string; data: Buffer };

export type RoomGuest = { stayId?: string; isActive: boolean; guestName: string | null; lastName: string | null; vip: string | null; reservationId: string | null };
export type ChargePatch = Partial<Pick<Charge, "state" | "attempts" | "nextTry" | "message" | "doneAt" | "doneBy">>;

export type RulePatch = Partial<Omit<DeviceRule, "mac" | "updatedAt" | "updatedBy">> & { updatedBy: string };
const NO_RULE = { label: "", downKbps: null, upKbps: null, dataMb: null, blocked: false, unlimited: false, until: null };

export class StayEndedError extends Error {}
export class DuplicateCodeError extends Error {}
export class DuplicateDeviceError extends Error {}
export type AllowedDevice = { id: string; name: string; kind: string; mac: string; ip: string | null; downKbps: number; upKbps: number; createdBy: string; createdAt: Date };
export type AllowedDeviceCreate = Omit<AllowedDevice, "id" | "createdAt">;

export interface WifiStore {
  listPlans(): Promise<WifiPlan[]>;
  getPlan(id: string): Promise<WifiPlan | null>;
  createPlan(data: PlanCreate): Promise<WifiPlan>;
  updatePlan(id: string, patch: PlanPatch): Promise<WifiPlan>;
  /** The plan guests get by accepting the terms. */
  freePlan(): Promise<WifiPlan | null>;

  /** Codes are stored upper-case; throws DuplicateCodeError if any already exists. */
  createCodes(codes: string[], data: CodeCreate, stayId?: string): Promise<WifiCode[]>;
  findCode(code: string): Promise<WifiCode | null>;
  getCode(id: string): Promise<WifiCode | null>;
  codesById(ids: string[]): Promise<WifiCode[]>;
  /** Newest first. */
  listCodes(filter: { q?: string; limit?: number }): Promise<WifiCode[]>;
  updateCode(id: string, patch: CodePatch): Promise<WifiCode>;

  activeSessions(): Promise<WifiSession[]>;
  activeByMac(mac: string): Promise<WifiSession | null>;
  activeByCode(codeId: string): Promise<WifiSession[]>;
  /** Every device that ever signed in with a code. */
  devicesOfCode(codeId: string): Promise<string[]>;
  /** Ends the device's current session (REPLACED) and starts the new one, atomically. */
  startSession(data: SessionStart, stayId?: string): Promise<WifiSession>;
  getSession(id: string): Promise<WifiSession | null>;
  endSession(id: string, reason: WifiEndReason, at: Date): Promise<void>;
  updateSession(id: string, patch: SessionPatch): Promise<WifiSession>;
  /** Newest first. */
  listSessions(filter: { active?: boolean; since?: Date; limit?: number }): Promise<WifiSession[]>;

  addUsage(day: string, mac: string, codeId: string, planId: string, down: number, up: number): Promise<void>;
  /** Inclusive day range. */
  usage(fromDay: string, toDay: string): Promise<UsageRow[]>;
  purgeUsageBefore(day: string): Promise<void>;
  /** Bytes by code, whenever it was used, and by device for sign-ins without a code since a time. */
  stayUsage(codeIds: string[], macs: string[], since: Date): Promise<Map<string, number>>;

  /** By MAC. */
  deviceRules(): Promise<DeviceRule[]>;
  saveDeviceRules(macs: string[], patch: RulePatch): Promise<void>;
  removeDeviceRules(macs: string[]): Promise<void>;
  /** Drops rules whose end date has passed. */
  endDeviceRules(now: Date): Promise<void>;
  fairUse(): Promise<FairUse>;
  saveFairUse(settings: Pick<FairUse, "busy">): Promise<void>;
  saveStandardHours(standard: FairUse["standard"]): Promise<void>;
  /** The lower speeds in force while an internet line is full, or null. */
  autoShare(now: Date): Promise<AutoShare | null>;

  putAsset(mime: string, data: Buffer): Promise<{ id: string }>;
  getAsset(id: string): Promise<Asset | null>;

  /** Only what was saved; callers merge DEFAULT_PORTAL_SETTINGS. */
  getPortalSettings(): Promise<Partial<PortalSettings>>;
  savePortalSettings(settings: Partial<PortalSettings>): Promise<void>;

  /** The room's check-in state, or null for an unknown room. */
  /** `lastName` is the PMS (or staff) surname; null for older rows that only have a display name. */
  roomGuest(roomNumber: string): Promise<RoomGuest | null>;
  /** The room's codes that aren't revoked. */
  roomCodes(roomNumber: string): Promise<WifiCode[]>;

  accessSettings(): Promise<Partial<AccessSettings>>;
  saveAccessSettings(settings: AccessSettings): Promise<void>;

  /** By name. */
  areas(): Promise<Area[]>;
  createArea(data: AreaInput & { secret: string }): Promise<Area>;
  updateArea(id: string, patch: Partial<AreaInput & { secret: string }>): Promise<Area>;
  commitBindings(before: Area[], changes: Pick<Area, "id" | "bindings">[]): Promise<boolean>;
  deleteArea(id: string): Promise<void>;
  /** By name. */
  portals(): Promise<SignInPage[]>;
  createPortal(data: Pick<SignInPage, "name" | "design">): Promise<SignInPage>;
  updatePortal(id: string, data: Pick<SignInPage, "name" | "design">): Promise<SignInPage>;
  deletePortal(id: string): Promise<void>;
  /** Newest first. */
  promos(): Promise<Promo[]>;
  createPromo(data: Omit<Promo, "id" | "uses" | "createdAt">): Promise<Promo>;
  deletePromo(id: string): Promise<void>;
  /** Counts one use, unless all of them are gone. */
  takePromo(id: string): Promise<boolean>;
  /** Newest first. */
  charges(filter: { state?: ChargeState; since?: Date; limit?: number }): Promise<Charge[]>;
  createCharge(data: ChargeInput): Promise<Charge>;
  /** Changes the charge only while it is still in `from`, so two people or a retry can't both act on it. */
  moveCharge(id: string, from: ChargeState[], patch: ChargePatch): Promise<Charge | null>;
  /** The device's latest session in an area. */
  lastSession(mac: string, areaId: string): Promise<WifiSession | null>;

  /** By name. */
  allowedDevices(): Promise<AllowedDevice[]>;
  /** MACs are stored lower-case; throws DuplicateDeviceError if the MAC is already listed. */
  addAllowedDevice(data: AllowedDeviceCreate): Promise<AllowedDevice>;
  /** False when it was already gone. */
  removeAllowedDevice(id: string): Promise<boolean>;
}

const newest = <T extends { createdAt?: Date; startedAt?: Date }>(a: T, b: T) =>
  ((b.createdAt ?? b.startedAt)!.getTime() - (a.createdAt ?? a.startedAt)!.getTime());

export class MemoryWifiStore implements WifiStore {
  plans = new Map<string, WifiPlan>();
  codes = new Map<string, WifiCode>();
  sessions = new Map<string, WifiSession>();
  usageRows = new Map<string, UsageRow>();
  assets = new Map<string, Asset>();
  rooms = new Map<string, Pick<RoomGuest, "isActive" | "guestName"> & Partial<RoomGuest>>();
  areaRows: Area[] = [];
  portalRows: SignInPage[] = [];
  promoRows: Promo[] = [];
  chargeRows: Charge[] = [];

  async areas() { return [...this.areaRows].sort((a, b) => a.name.localeCompare(b.name)); }
  async createArea(data: AreaInput & { secret: string }) {
    const area = { ...data, id: randomUUID(), createdAt: new Date() };
    this.areaRows.push(area);
    return area;
  }
  async updateArea(id: string, patch: Partial<AreaInput & { secret: string }>) {
    this.areaRows = this.areaRows.map((a) => (a.id === id ? { ...a, ...patch } : a));
    return this.areaRows.find((a) => a.id === id)!;
  }
  async commitBindings(before: Area[], changes: Pick<Area, "id" | "bindings">[]) {
    if (!isDeepStrictEqual([...this.areaRows].sort((a,b) => a.name.localeCompare(b.name)), before)) return false;
    const byId = new Map(changes.map(a => [a.id, a.bindings]));
    this.areaRows = this.areaRows.map(a => byId.has(a.id) ? { ...a, bindings: byId.get(a.id)! } : a);
    return true;
  }
  async deleteArea(id: string) { this.areaRows = this.areaRows.filter((a) => a.id !== id); }
  async portals() { return [...this.portalRows].sort((a, b) => a.name.localeCompare(b.name)); }
  async createPortal(data: Pick<SignInPage, "name" | "design">) {
    const page = { ...data, id: randomUUID(), createdAt: new Date(), updatedAt: new Date() };
    this.portalRows.push(page);
    return page;
  }
  async updatePortal(id: string, data: Pick<SignInPage, "name" | "design">) {
    this.portalRows = this.portalRows.map((p) => (p.id === id ? { ...p, ...data, updatedAt: new Date() } : p));
    return this.portalRows.find((p) => p.id === id)!;
  }
  async deletePortal(id: string) { this.portalRows = this.portalRows.filter((p) => p.id !== id); }
  async promos() { return [...this.promoRows].reverse(); }
  async createPromo(data: Omit<Promo, "id" | "uses" | "createdAt">) {
    if (this.promoRows.some((p) => p.code === data.code)) throw new DuplicateCodeError();
    const promo = { ...data, id: randomUUID(), uses: 0, createdAt: new Date() };
    this.promoRows.push(promo);
    return promo;
  }
  async deletePromo(id: string) { this.promoRows = this.promoRows.filter((p) => p.id !== id); }
  async takePromo(id: string) {
    const p = this.promoRows.find((v) => v.id === id);
    if (!p || p.uses >= p.maxUses) return false;
    p.uses++;
    return true;
  }
  async charges({ state, since, limit = 1000 }: { state?: ChargeState; since?: Date; limit?: number }) {
    return [...this.chargeRows].reverse().filter((c) => (!state || c.state === state) && (!since || c.createdAt >= since)).slice(0, limit);
  }
  async createCharge(data: ChargeInput) {
    const now = new Date();
    const charge: Charge = { ...data, id: randomUUID(), number: this.chargeRows.length + 1, attempts: 0, nextTry: now, message: null, createdAt: now, doneAt: null, doneBy: null };
    this.chargeRows.push(charge);
    return charge;
  }
  async moveCharge(id: string, from: ChargeState[], patch: ChargePatch) {
    const i = this.chargeRows.findIndex((c) => c.id === id && from.includes(c.state));
    return i < 0 ? null : (this.chargeRows[i] = { ...this.chargeRows[i], ...patch });
  }
  async lastSession(mac: string, areaId: string) {
    return [...this.sessions.values()].reverse().filter((s) => s.mac === mac && s.areaId === areaId).sort(newest)[0] ?? null;
  }
  devices = new Map<string, AllowedDevice>();

  async allowedDevices() {
    return [...this.devices.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  async addAllowedDevice(data: AllowedDeviceCreate) {
    const mac = data.mac.toLowerCase();
    if ([...this.devices.values()].some((d) => d.mac === mac)) throw new DuplicateDeviceError();
    const d = { ...data, mac, id: randomUUID(), createdAt: new Date() };
    this.devices.set(d.id, d);
    return d;
  }
  async removeAllowedDevice(id: string) {
    return this.devices.delete(id);
  }

  async roomGuest(roomNumber: string) {
    const r = this.rooms.get(roomNumber);
    return r ? { vip: null, reservationId: null, ...r, lastName: r.lastName ?? null } : null;
  }
  async roomCodes(roomNumber: string) {
    return [...this.codes.values()].filter((c) => c.roomNumber === roomNumber && !c.revokedAt);
  }

  async listPlans() {
    return [...this.plans.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  async getPlan(id: string) {
    return this.plans.get(id) ?? null;
  }
  async createPlan(data: PlanCreate) {
    const now = new Date();
    const plan: WifiPlan = { id: randomUUID(), isFreePlan: false, active: true, priceCents: 0, description: "", dataMb: null, dataPer: "DAY", slowDownKbps: 1000, slowUpKbps: 1000, createdAt: now, updatedAt: now, ...data };
    this.plans.set(plan.id, plan);
    return plan;
  }
  async updatePlan(id: string, patch: PlanPatch) {
    const plan = this.plans.get(id);
    if (!plan) throw new Error("Plan not found");
    const next = { ...plan, ...patch, updatedAt: new Date() };
    this.plans.set(id, next);
    return next;
  }
  async freePlan() {
    return [...this.plans.values()].find((p) => p.isFreePlan) ?? null;
  }

  async createCodes(codes: string[], data: CodeCreate) {
    const existing = new Set([...this.codes.values()].map((c) => c.code));
    if (codes.some((c) => existing.has(c.toUpperCase())) || new Set(codes).size !== codes.length) throw new DuplicateCodeError();
    return codes.map((text) => {
      const code: WifiCode = {
        id: randomUUID(),
        code: text.toUpperCase(),
        downKbps: null,
        upKbps: null,
        maxDevices: null,
        dataMb: null,
        maxUses: null,
        validFrom: null,
        validUntil: null,
        firstUsedAt: null,
        note: null,
        roomNumber: null,
        areaIds: [],
        revokedAt: null,
        createdAt: new Date(),
        ...data,
      };
      this.codes.set(code.id, code);
      return code;
    });
  }
  async findCode(code: string) {
    return [...this.codes.values()].find((c) => c.code === code.toUpperCase()) ?? null;
  }
  async getCode(id: string) {
    return this.codes.get(id) ?? null;
  }
  async codesById(ids: string[]) {
    return ids.flatMap((id) => this.codes.get(id) ?? []);
  }
  async listCodes({ q, limit = 2000 }: { q?: string; limit?: number }) {
    const needle = q?.trim().toUpperCase();
    return [...this.codes.values()]
      .filter((c) => !needle || c.code.includes(needle) || (c.note ?? "").toUpperCase().includes(needle))
      .sort(newest)
      .slice(0, limit);
  }
  async updateCode(id: string, patch: CodePatch) {
    const code = this.codes.get(id);
    if (!code) throw new Error("Code not found");
    const next = { ...code, ...patch };
    this.codes.set(id, next);
    return next;
  }

  private active() {
    return [...this.sessions.values()].filter((s) => !s.endedAt);
  }
  async activeSessions() {
    return this.active();
  }
  async devicesOfCode(codeId: string) {
    return [...new Set([...this.sessions.values()].filter((s) => s.codeId === codeId).map((s) => s.mac))];
  }
  async activeByMac(mac: string) {
    return this.active().find((s) => s.mac === mac) ?? null;
  }
  async activeByCode(codeId: string) {
    return this.active().filter((s) => s.codeId === codeId);
  }
  async startSession(data: SessionStart) {
    // One session per device and per IP: portal-service refuses a list that repeats an IP.
    const replaced = this.active().filter((s) => s.mac === data.mac || s.ip === data.ip);
    for (const r of replaced) await this.endSession(r.id, "REPLACED", data.startedAt);
    // The tc class (and its counter) belongs to the IP, whichever device held it.
    const sameIp = replaced.find((r) => r.ip === data.ip);
    const session: WifiSession = {
      id: randomUUID(),
      areaId: null,
      endedAt: null,
      endReason: null,
      bytesDown: 0,
      bytesUp: 0,
      lastDownCounter: sameIp?.lastDownCounter ?? 0,
      lastUpCounter: sameIp?.lastUpCounter ?? 0,
      ...data,
    };
    this.sessions.set(session.id, session);
    return session;
  }
  async getSession(id: string) {
    return this.sessions.get(id) ?? null;
  }
  async endSession(id: string, reason: WifiEndReason, at: Date) {
    const s = this.sessions.get(id);
    if (s && !s.endedAt) this.sessions.set(id, { ...s, endedAt: at, endReason: reason });
  }
  async updateSession(id: string, patch: SessionPatch) {
    const s = this.sessions.get(id);
    if (!s) throw new Error("Session not found");
    const next = { ...s, ...patch };
    this.sessions.set(id, next);
    return next;
  }
  async listSessions({ active, since, limit = 1000 }: { active?: boolean; since?: Date; limit?: number }) {
    return [...this.sessions.values()]
      .filter((s) => (active === undefined || active === !s.endedAt) && (!since || s.startedAt >= since))
      .sort(newest)
      .slice(0, limit);
  }

  async addUsage(day: string, mac: string, codeId: string, planId: string, down: number, up: number) {
    const key = `${day}|${mac}|${codeId}`;
    const row = this.usageRows.get(key) ?? { day, mac, codeId, planId, bytesDown: 0, bytesUp: 0 };
    this.usageRows.set(key, { ...row, planId, bytesDown: row.bytesDown + down, bytesUp: row.bytesUp + up });
  }
  async usage(fromDay: string, toDay: string) {
    return [...this.usageRows.values()].filter((u) => u.day >= fromDay && u.day <= toDay).sort((a, b) => a.day.localeCompare(b.day));
  }
  async purgeUsageBefore(day: string) {
    for (const [k, u] of this.usageRows) if (u.day < day) this.usageRows.delete(k);
  }
  async stayUsage(codeIds: string[], macs: string[], since: Date) {
    const out = new Map<string, number>();
    for (const s of this.sessions.values()) {
      const key = s.codeId ? codeIds.includes(s.codeId) && s.codeId : macs.includes(s.mac) && s.startedAt >= since && s.mac;
      if (key) out.set(key, (out.get(key) ?? 0) + s.bytesDown + s.bytesUp);
    }
    return out;
  }

  rules = new Map<string, DeviceRule>();
  async deviceRules() {
    return [...this.rules.values()].sort((a, b) => a.mac.localeCompare(b.mac));
  }
  async saveDeviceRules(macs: string[], patch: RulePatch) {
    for (const mac of macs) this.rules.set(mac, { ...NO_RULE, ...this.rules.get(mac), ...patch, mac, updatedAt: new Date() });
  }
  async removeDeviceRules(macs: string[]) {
    for (const mac of macs) this.rules.delete(mac);
  }
  async endDeviceRules(now: Date) {
    for (const r of this.rules.values()) if (r.until && r.until <= now) this.rules.delete(r.mac);
  }
  access: Partial<AccessSettings> = {};
  async accessSettings() { return this.access; }
  async saveAccessSettings(settings: AccessSettings) { this.access = settings; }
  auto: AutoShare | null = null;
  async autoShare() { return this.auto; }
  fair: FairUse = { busy: [], standard: [] };
  async fairUse() {
    return this.fair;
  }
  async saveFairUse({ busy }: Pick<FairUse, "busy">) {
    this.fair = { ...this.fair, busy };
  }
  async saveStandardHours(standard: FairUse["standard"]) {
    this.fair = { ...this.fair, standard };
  }

  async putAsset(mime: string, data: Buffer) {
    const id = randomUUID();
    this.assets.set(id, { id, mime, data });
    return { id };
  }
  async getAsset(id: string) {
    return this.assets.get(id) ?? null;
  }

  portal: Partial<PortalSettings> = {};
  async getPortalSettings() {
    return { ...this.portal };
  }
  async savePortalSettings(settings: Partial<PortalSettings>) {
    this.portal = { ...this.portal, ...settings };
  }
}

type DbSession = Omit<WifiSession, "bytesDown" | "bytesUp" | "lastDownCounter" | "lastUpCounter"> & {
  bytesDown: bigint;
  bytesUp: bigint;
  lastDownCounter: bigint;
  lastUpCounter: bigint;
};
const fromDb = (s: DbSession): WifiSession => ({
  ...s,
  bytesDown: Number(s.bytesDown),
  bytesUp: Number(s.bytesUp),
  lastDownCounter: Number(s.lastDownCounter),
  lastUpCounter: Number(s.lastUpCounter),
});
const toDbPatch = (p: SessionPatch) => ({
  ...p,
  bytesDown: p.bytesDown === undefined ? undefined : BigInt(p.bytesDown),
  bytesUp: p.bytesUp === undefined ? undefined : BigInt(p.bytesUp),
  lastDownCounter: p.lastDownCounter === undefined ? undefined : BigInt(p.lastDownCounter),
  lastUpCounter: p.lastUpCounter === undefined ? undefined : BigInt(p.lastUpCounter),
});

type AreaRow = { id: string; name: string; kind: string; portalId: string | null; bindings: unknown; settings: unknown; secret: string; createdAt: Date };
const toArea = ({ settings, ...row }: AreaRow) => ({ ...row, stayOnPage: false, brand: null, ...(settings as object) }) as Area;
const areaRow = ({ name, kind, portalId, bindings, secret, methods, freePlanId, roomPlanIds, vip, rememberDays, landingUrl, password, stayOnPage, brand }: AreaInput & { secret: string }) =>
  ({ name, kind, portalId, bindings, secret, settings: { methods, freePlanId, roomPlanIds, vip, rememberDays, landingUrl, password, stayOnPage, brand } });

async function requireStay(tx: Prisma.TransactionClient, roomNumber: string | null | undefined, stayId: string) {
  if (!roomNumber) throw new StayEndedError();
  const current = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Room" WHERE "roomNumber" = ${roomNumber} AND "stayId" = ${stayId}
    AND "isActive" AND ("guestDeparture" IS NULL OR "guestDeparture" > now() AT TIME ZONE 'UTC') FOR SHARE`;
  if (!current.length) throw new StayEndedError();
}

export class PrismaWifiStore implements WifiStore {
  constructor(private readonly db: PrismaClient) {}

  async areas() {
    return (await this.db.wifiArea.findMany({ orderBy: { name: "asc" } })).map(toArea);
  }
  async createArea(data: AreaInput & { secret: string }) {
    return toArea(await this.db.wifiArea.create({ data: { ...areaRow(data), name: data.name, kind: data.kind, secret: data.secret } }));
  }
  async updateArea(id: string, patch: Partial<AreaInput & { secret: string }>) {
    const old = toArea(await this.db.wifiArea.findUniqueOrThrow({ where: { id } }));
    return toArea(await this.db.wifiArea.update({ where: { id }, data: areaRow({ ...old, ...patch }) }));
  }
  async commitBindings(before: Area[], changes: Pick<Area, "id" | "bindings">[]) {
    // Validate the snapshot under a short write lock. No gateway calls inside the transaction.
    return this.db.$transaction(async tx => {
      await tx.$executeRaw`LOCK TABLE "WifiArea" IN SHARE ROW EXCLUSIVE MODE`;
      const current = await tx.wifiArea.findMany({ orderBy: { name: "asc" } });
      if (!isDeepStrictEqual(current.map(toArea), before)) return false;
      for (const { id, bindings } of changes) {
        await tx.wifiArea.update({ where: { id }, data: { bindings } });
      }
      return true;
    });
  }
  async deleteArea(id: string) {
    await this.db.wifiArea.deleteMany({ where: { id } });
  }
  async portals() {
    return (await this.db.wifiPortal.findMany({ orderBy: { name: "asc" } })) as unknown as SignInPage[];
  }
  async createPortal(data: Pick<SignInPage, "name" | "design">) {
    return (await this.db.wifiPortal.create({ data })) as unknown as SignInPage;
  }
  async updatePortal(id: string, data: Pick<SignInPage, "name" | "design">) {
    return (await this.db.wifiPortal.update({ where: { id }, data })) as unknown as SignInPage;
  }
  async deletePortal(id: string) {
    await this.db.wifiPortal.deleteMany({ where: { id } });
  }
  promos() {
    return this.db.wifiPromo.findMany({ orderBy: { createdAt: "desc" } });
  }
  async createPromo(data: Omit<Promo, "id" | "uses" | "createdAt">) {
    try {
      return await this.db.wifiPromo.create({ data });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new DuplicateCodeError();
      throw error;
    }
  }
  async deletePromo(id: string) {
    await this.db.wifiPromo.deleteMany({ where: { id } });
  }
  async takePromo(id: string) {
    return (await this.db.$executeRaw`UPDATE "WifiPromo" SET "uses" = "uses" + 1 WHERE "id" = ${id} AND "uses" < "maxUses"`) > 0;
  }
  async charges({ state, since, limit = 1000 }: { state?: ChargeState; since?: Date; limit?: number }) {
    return (await this.db.wifiCharge.findMany({ where: { state, createdAt: since && { gte: since } }, orderBy: { number: "desc" }, take: limit })) as Charge[];
  }
  async createCharge(data: ChargeInput) {
    return (await this.db.wifiCharge.create({ data })) as Charge;
  }
  async moveCharge(id: string, from: ChargeState[], patch: ChargePatch) {
    const { count } = await this.db.wifiCharge.updateMany({ where: { id, state: { in: from } }, data: patch });
    return count ? ((await this.db.wifiCharge.findUnique({ where: { id } })) as Charge) : null;
  }
  async lastSession(mac: string, areaId: string) {
    const s = await this.db.wifiSession.findFirst({ where: { mac, areaId }, orderBy: { startedAt: "desc" } });
    return s ? fromDb(s) : null;
  }

  async roomGuest(roomNumber: string) {
    const room = await this.db.room.findUnique({ where: { roomNumber }, select: { isActive: true, guestDisplayName: true, guestLastName: true, guestVip: true, reservationId: true, stayId: true, guestDeparture: true } });
    return room ? { stayId: room.stayId, isActive: room.isActive && (!room.guestDeparture || room.guestDeparture.getTime() > Date.now()), guestName: room.guestDisplayName, lastName: room.guestLastName, vip: room.guestVip, reservationId: room.reservationId } : null;
  }
  roomCodes(roomNumber: string) {
    return this.db.wifiCode.findMany({ where: { roomNumber, revokedAt: null } });
  }

  listPlans() {
    return this.db.wifiPlan.findMany({ orderBy: { name: "asc" } });
  }
  getPlan(id: string) {
    return this.db.wifiPlan.findUnique({ where: { id } });
  }
  createPlan(data: PlanCreate) {
    return this.db.wifiPlan.create({ data });
  }
  updatePlan(id: string, patch: PlanPatch) {
    return this.db.wifiPlan.update({ where: { id }, data: patch });
  }
  freePlan() {
    return this.db.wifiPlan.findFirst({ where: { isFreePlan: true } });
  }

  async createCodes(codes: string[], data: CodeCreate, stayId?: string) {
    try {
      if (stayId) return await this.db.$transaction(async tx => {
        // Serialize issuance with checkout. If checkout wins, no code is
        // issued. Otherwise the turnover trigger sees and revokes this code.
        await requireStay(tx, data.roomNumber, stayId);
        return Promise.all(codes.map(code => tx.wifiCode.create({ data: { ...data, stayId, code: code.toUpperCase() } })));
      });
      return await this.db.$transaction(codes.map((code) => this.db.wifiCode.create({ data: { ...data, code: code.toUpperCase() } })));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new DuplicateCodeError();
      throw error;
    }
  }
  findCode(code: string) {
    return this.db.wifiCode.findUnique({ where: { code: code.toUpperCase() } });
  }
  getCode(id: string) {
    return this.db.wifiCode.findUnique({ where: { id } });
  }
  codesById(ids: string[]) {
    return this.db.wifiCode.findMany({ where: { id: { in: ids } } });
  }
  listCodes({ q, limit = 2000 }: { q?: string; limit?: number }) {
    const needle = q?.trim();
    return this.db.wifiCode.findMany({
      where: needle
        ? { OR: [{ code: { contains: needle.toUpperCase() } }, { note: { contains: needle, mode: "insensitive" } }] }
        : undefined,
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
  updateCode(id: string, patch: CodePatch) {
    return this.db.wifiCode.update({ where: { id }, data: patch });
  }

  async activeSessions() {
    return (await this.db.wifiSession.findMany({ where: { endedAt: null } })).map(fromDb);
  }
  async devicesOfCode(codeId: string) {
    return (await this.db.wifiSession.findMany({ where: { codeId }, distinct: ["mac"], select: { mac: true } })).map((s) => s.mac);
  }
  async activeByMac(mac: string) {
    const s = await this.db.wifiSession.findFirst({ where: { mac, endedAt: null } });
    return s ? fromDb(s) : null;
  }
  async activeByCode(codeId: string) {
    return (await this.db.wifiSession.findMany({ where: { codeId, endedAt: null } })).map(fromDb);
  }
  async startSession(data: SessionStart, stayId?: string) {
    // Keep replacement and counter handoff atomic when a busy appliance delays the insert.
    const created = await this.db.$transaction(async (tx) => {
      if (stayId && !data.codeId) throw new StayEndedError();
      if (data.codeId) {
        const code = await tx.wifiCode.findUnique({ where: { id: data.codeId }, select: { roomNumber: true, stayId: true } });
        if (!code || (stayId && stayId !== code.stayId)) throw new StayEndedError();
        if (code.stayId) await requireStay(tx, code.roomNumber, code.stayId);
        const valid = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "WifiCode" WHERE id = ${data.codeId} AND "revokedAt" IS NULL FOR SHARE`;
        if (!valid.length) throw new StayEndedError();
      }
      // One session per device and per IP: portal-service refuses a list that repeats an IP.
      const where = { endedAt: null, OR: [{ mac: data.mac }, { ip: data.ip }] };
      // The tc class (and its counter) belongs to the IP, whichever device held it.
      const sameIp = await tx.wifiSession.findFirst({ where: { ip: data.ip, endedAt: null }, orderBy: { startedAt: "desc" } });
      await tx.wifiSession.updateMany({ where, data: { endedAt: data.startedAt, endReason: "REPLACED" } });
      return tx.wifiSession.create({
        data: {
          ...data,
          lastDownCounter: sameIp?.lastDownCounter ?? BigInt(0),
          lastUpCounter: sameIp?.lastUpCounter ?? BigInt(0),
        },
      });
    }, { timeout: 15_000 });
    return fromDb(created);
  }
  async getSession(id: string) {
    const s = await this.db.wifiSession.findUnique({ where: { id } });
    return s ? fromDb(s) : null;
  }
  async endSession(id: string, reason: WifiEndReason, at: Date) {
    await this.db.wifiSession.updateMany({ where: { id, endedAt: null }, data: { endedAt: at, endReason: reason } });
  }
  async updateSession(id: string, patch: SessionPatch) {
    return fromDb(await this.db.wifiSession.update({ where: { id }, data: toDbPatch(patch) }));
  }
  async listSessions({ active, since, limit = 1000 }: { active?: boolean; since?: Date; limit?: number }) {
    const where = { ...(active === undefined ? {} : active ? { endedAt: null } : { NOT: { endedAt: null } }), ...(since ? { startedAt: { gte: since } } : {}) };
    return (await this.db.wifiSession.findMany({ where, orderBy: { startedAt: "desc" }, take: limit })).map(fromDb);
  }

  async addUsage(day: string, mac: string, codeId: string, planId: string, down: number, up: number) {
    await this.db.wifiUsageDaily.upsert({
      where: { day_mac_codeId: { day, mac, codeId } },
      create: { day, mac, codeId, planId, bytesDown: BigInt(down), bytesUp: BigInt(up) },
      update: { planId, bytesDown: { increment: BigInt(down) }, bytesUp: { increment: BigInt(up) } },
    });
  }
  async usage(fromDay: string, toDay: string) {
    const rows = await this.db.wifiUsageDaily.findMany({ where: { day: { gte: fromDay, lte: toDay } }, orderBy: { day: "asc" } });
    return rows.map((r) => ({ ...r, bytesDown: Number(r.bytesDown), bytesUp: Number(r.bytesUp) }));
  }
  async purgeUsageBefore(day: string) {
    await this.db.wifiUsageDaily.deleteMany({ where: { day: { lt: day } } });
  }
  async stayUsage(codeIds: string[], macs: string[], since: Date) {
    const sum = { bytesDown: true, bytesUp: true } as const;
    const [codes, devices] = await Promise.all([
      this.db.wifiSession.groupBy({ by: ["codeId"], where: { codeId: { in: codeIds } }, _sum: sum }),
      this.db.wifiSession.groupBy({ by: ["mac"], where: { codeId: null, mac: { in: macs }, startedAt: { gte: since } }, _sum: sum }),
    ]);
    const total = (s: { bytesDown: bigint | null; bytesUp: bigint | null }) => Number(s.bytesDown ?? 0) + Number(s.bytesUp ?? 0);
    return new Map([...codes.map((r): [string, number] => [r.codeId!, total(r._sum)]), ...devices.map((r): [string, number] => [r.mac, total(r._sum)])]);
  }

  deviceRules() {
    return this.db.wifiDeviceRule.findMany({ orderBy: { mac: "asc" } });
  }
  async saveDeviceRules(macs: string[], patch: RulePatch) {
    await this.db.$transaction(macs.map((mac) => this.db.wifiDeviceRule.upsert({ where: { mac }, create: { ...patch, mac }, update: patch })));
  }
  async removeDeviceRules(macs: string[]) {
    await this.db.wifiDeviceRule.deleteMany({ where: { mac: { in: macs } } });
  }
  async endDeviceRules(now: Date) {
    await this.db.wifiDeviceRule.deleteMany({ where: { until: { lte: now } } });
  }
  async fairUse() {
    const rows = await this.db.siteConfig.findMany({ where: { id: { in: ["fair-use", "fair-use-standard"] } } });
    return Object.assign({ busy: [], standard: [] }, ...rows.map((r) => r.payload)) as FairUse;
  }
  autoShare(now: Date) {
    return readAutoShare(this.db, now.getTime());
  }
  private async keep(id: string, payload: object) {
    await this.db.siteConfig.upsert({ where: { id }, create: { id, payload }, update: { payload } });
  }
  async accessSettings() {
    return ((await this.db.siteConfig.findUnique({ where: { id: "device-access" } }))?.payload ?? {}) as Partial<AccessSettings>;
  }
  async saveAccessSettings(settings: AccessSettings) {
    await this.keep("device-access", settings);
  }
  async saveFairUse({ busy }: Pick<FairUse, "busy">) {
    await this.keep("fair-use", { busy });
  }
  async saveStandardHours(standard: FairUse["standard"]) {
    await this.keep("fair-use-standard", { standard });
  }

  async putAsset(mime: string, data: Buffer) {
    const { id } = await this.db.portalAsset.create({ data: { mime, data }, select: { id: true } });
    return { id };
  }
  async getAsset(id: string) {
    const a = await this.db.portalAsset.findUnique({ where: { id } });
    return a ? { id: a.id, mime: a.mime, data: Buffer.from(a.data) } : null;
  }

  async allowedDevices() {
    return this.db.wifiAllowedDevice.findMany({ orderBy: { name: "asc" } });
  }
  async addAllowedDevice(data: AllowedDeviceCreate) {
    try {
      return await this.db.wifiAllowedDevice.create({ data: { ...data, mac: data.mac.toLowerCase() } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new DuplicateDeviceError();
      throw error;
    }
  }
  async removeAllowedDevice(id: string) {
    return (await this.db.wifiAllowedDevice.deleteMany({ where: { id } })).count > 0;
  }

  // Its own SiteConfig row: saving the General settings replaces the "default" row's payload.
  async getPortalSettings() {
    const row = await this.db.siteConfig.findUnique({ where: { id: "portal" } });
    return (row?.payload ?? {}) as Partial<PortalSettings>;
  }
  async savePortalSettings(settings: Partial<PortalSettings>) {
    const merged = { ...(await this.getPortalSettings()), ...settings };
    await this.db.siteConfig.upsert({ where: { id: "portal" }, create: { id: "portal", payload: merged }, update: { payload: merged } });
  }
}

export type { WifiMethod };
