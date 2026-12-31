import { isOpen } from "../guest-services/orders.js";
import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { jsonOrNull } from "../prisma-json.js";
import type { ClassJson, ThemeJson } from "./schema.js";
import type { LandingSeed } from "./migrate.js";

type Override = { deviceId: string; tvClassId: string };

export class VersionConflict extends Error {
  constructor() { super("Someone else changed this — reload"); }
}
export class InUse extends Error {}
export class NameTaken extends Error {}
export class NotFound extends Error {}

export type ThemeRow = { id: string; name: string; version: number; draft: ThemeJson; published: ThemeJson | null; publishedAt: Date | null };
export type ClassRow = { id: string; name: string; version: number; isDefault: boolean; draft: ClassJson; published: ClassJson | null; publishedAt: Date | null };
export type RoomAssign = { roomNumber: string; isActive: boolean; tvClassId: string | null };

// Same fields the public routes return, minus bookkeeping the TV doesn't need.
export type PublicMenuItem = { id: string; menuId: string; name: string; description: string | null; price: string | null; imageUrl: string | null; sortOrder: number; isAvailable: boolean };
export type PublicMenu = { id: string; name: string; description: string | null; category: string; isActive: boolean; sortOrder: number; items: PublicMenuItem[] };
export type PublicService = { id: string; name: string; description: string | null; category: string; phoneNumber: string | null; email: string | null; hours: string | null; iconUrl: string | null; isActive: boolean; sortOrder: number };
export type PublicEvent = { id: string; title: string; description: string | null; type: string; startTime: Date; endTime: Date | null; date: Date | null; location: string | null; isActive: boolean };
export type PublicPage = { id: string; title: string; slug: string; backgroundColor: string | null; textColor: string | null; isActive: boolean; sortOrder: number };
export type PublicMedia = { id: string; title: string; description: string | null; url: string; type: string; category: string; isActive: boolean; sortOrder: number; posterUrl: string | null };
export type PublicPlaylist = { id: string; name: string; kind: "VIDEO" | "AUDIO"; items: PublicMedia[] };
export type PublicAnnouncement = { updatedAt?: Date; id: string; title: string; message: string; priority: string; isActive: boolean; startDate: Date | null; endDate: Date | null; backgroundColor: string | null; textColor: string | null; tile?: string | null; imageUrl?: string | null };
export type Content = { menus: PublicMenu[]; services: PublicService[]; events: PublicEvent[]; pages: PublicPage[]; gallery: PublicMedia[]; announcements: PublicAnnouncement[]; playlists: PublicPlaylist[]; documents: PublicMedia[] };

export type ContentIds = Record<"menus" | "services" | "events" | "pages" | "gallery" | "playlists" | "documents", Set<string>>;

type Patch<R> = Partial<Pick<R, Extract<keyof R, "name" | "draft" | "published" | "publishedAt">>>;

export interface TvStore {
  themes(): Promise<ThemeRow[]>; theme(id: string): Promise<ThemeRow | null>;
  createTheme(name: string, draft: ThemeJson, published?: ThemeJson | null): Promise<ThemeRow>;
  updateTheme(id: string, version: number, patch: Patch<ThemeRow>): Promise<ThemeRow>;
  deleteTheme(id: string): Promise<void>;
  classes(): Promise<ClassRow[]>; cls(id: string): Promise<ClassRow | null>;
  createClass(name: string, draft: ClassJson, published?: ClassJson | null): Promise<ClassRow>;
  updateClass(id: string, version: number, patch: Patch<ClassRow>): Promise<ClassRow>;
  deleteClass(id: string): Promise<void>;
  /** Clears isDefault on every other class, in one transaction. */
  setDefault(id: string): Promise<void>;
  rooms(): Promise<RoomAssign[]>;
  /** Returns rows changed. */
  setRoomClass(roomNumbers: string[], tvClassId: string | null, clear?: Override[]): Promise<number>;
  overrides(): Promise<{ deviceId: string; tvClassId: string }[]>;
  /** null deletes. */
  setOverride(deviceId: string, tvClassId: string | null): Promise<void>;
  /** Active items only, each list in its existing sortOrder. */
  content(): Promise<Content>;
  /** Ids of every row, active or not, so publish only drops items that were deleted. */
  contentIds(): Promise<ContentIds>;
  landingSeed(): Promise<LandingSeed | null>;
}

export class MemoryTvStore implements TvStore {
  private themeRows: ThemeRow[] = [];
  private classRows: ClassRow[] = [];
  private roomRows: RoomAssign[];
  private over = new Map<string, string>();
  private contentData: Content;
  private landing: LandingSeed | null;

  constructor(opts: { rooms?: RoomAssign[]; content?: Partial<Content>; landing?: LandingSeed } = {}) {
    this.roomRows = (opts.rooms ?? []).map((r) => ({ ...r }));
    this.contentData = { menus: [], services: [], events: [], pages: [], gallery: [], announcements: [], playlists: [], documents: [], ...opts.content };
    this.landing = opts.landing ?? null;
  }

  private bump<R extends { id: string; version: number }>(rows: R[], id: string, version: number, patch: object): R {
    const row = rows.find((r) => r.id === id);
    if (!row) throw new NotFound("Not found");
    if (row.version !== version) throw new VersionConflict();
    const next = structuredClone(patch) as { name?: string };
    if (next.name !== undefined && rows.some((r) => r !== row && (r as unknown as { name: string }).name === next.name)) throw new NameTaken("Name taken");
    Object.assign(row, next, { version: version + 1 });
    return structuredClone(row);
  }
  private taken(rows: { name: string }[], name: string) { if (rows.some((r) => r.name === name)) throw new NameTaken("Name taken"); }

  async themes() { return structuredClone(this.themeRows); }
  async theme(id: string) { return structuredClone(this.themeRows.find((t) => t.id === id) ?? null); }
  async createTheme(name: string, draft: ThemeJson, published: ThemeJson | null = null) {
    this.taken(this.themeRows, name);
    const row: ThemeRow = { id: randomUUID(), name, version: 1, draft: structuredClone(draft), published: structuredClone(published), publishedAt: published ? new Date() : null };
    this.themeRows.push(row); return structuredClone(row);
  }
  async updateTheme(id: string, version: number, patch: Patch<ThemeRow>) { return this.bump(this.themeRows, id, version, patch); }
  async deleteTheme(id: string) { this.themeRows = this.themeRows.filter((t) => t.id !== id); }

  async classes() { return structuredClone(this.classRows); }
  async cls(id: string) { return structuredClone(this.classRows.find((c) => c.id === id) ?? null); }
  async createClass(name: string, draft: ClassJson, published: ClassJson | null = null) {
    this.taken(this.classRows, name);
    const row: ClassRow = { id: randomUUID(), name, version: 1, isDefault: false, draft: structuredClone(draft), published: structuredClone(published), publishedAt: published ? new Date() : null };
    this.classRows.push(row); return structuredClone(row);
  }
  async updateClass(id: string, version: number, patch: Patch<ClassRow>) { return this.bump(this.classRows, id, version, patch); }
  async deleteClass(id: string) { this.classRows = this.classRows.filter((c) => c.id !== id); }
  async setDefault(id: string) {
    if (!this.classRows.some((c) => c.id === id)) throw new NotFound("Not found");
    for (const c of this.classRows) c.isDefault = c.id === id;
  }

  async rooms() { return this.roomRows.map((r) => ({ ...r })); }
  async setRoomClass(roomNumbers: string[], tvClassId: string | null, clear?: Override[]) {
    const hit = this.roomRows.filter((r) => roomNumbers.includes(r.roomNumber));
    if (clear) {
      if (hit.length !== roomNumbers.length || clear.some(o => this.over.get(o.deviceId) !== o.tvClassId)) throw new VersionConflict();
      for (const o of clear) this.over.delete(o.deviceId);
    }
    for (const r of hit) r.tvClassId = tvClassId;
    return hit.length;
  }
  async overrides() { return [...this.over].map(([deviceId, tvClassId]) => ({ deviceId, tvClassId })); }
  async setOverride(deviceId: string, tvClassId: string | null) {
    if (tvClassId === null) this.over.delete(deviceId); else this.over.set(deviceId, tvClassId);
  }
  async content() {
    const d = structuredClone(this.contentData);
    const live = <T extends { isActive: boolean }>(a: T[]) => a.filter((i) => i.isActive);
    return { ...d, menus: live(d.menus), services: live(d.services), events: live(d.events), pages: live(d.pages), gallery: live(d.gallery), documents: live(d.documents) };
  }
  async contentIds(): Promise<ContentIds> {
    const d = this.contentData; const ids = (a: { id: string }[]) => new Set(a.map((i) => i.id));
    return { menus: ids(d.menus), services: ids(d.services), events: ids(d.events), pages: ids(d.pages), gallery: ids(d.gallery), playlists: ids(d.playlists), documents: ids(d.documents) };
  }
  async landingSeed() { return structuredClone(this.landing); }
}

const asTheme = (r: { id: string; name: string; version: number; draft: Prisma.JsonValue; published: Prisma.JsonValue | null; publishedAt: Date | null }): ThemeRow =>
  ({ id: r.id, name: r.name, version: r.version, draft: r.draft as ThemeJson, published: r.published as ThemeJson | null, publishedAt: r.publishedAt });
// Classes stored before liveTv existed have no key; default it on read.
const withLiveTv = (j: ClassJson): ClassJson => ({ ...j, liveTv: j.liveTv ?? "off" });
export const asClass = (r: { id: string; name: string; version: number; isDefault: boolean; draft: Prisma.JsonValue; published: Prisma.JsonValue | null; publishedAt: Date | null }): ClassRow =>
  ({ id: r.id, name: r.name, version: r.version, isDefault: r.isDefault, draft: withLiveTv(r.draft as ClassJson), published: r.published ? withLiveTv(r.published as ClassJson) : null, publishedAt: r.publishedAt });

function jsonPatch(patch: Patch<ThemeRow> | Patch<ClassRow>) {
  const { draft, published, ...rest } = patch;
  return { ...rest, ...(draft !== undefined && { draft: draft as Prisma.InputJsonValue }), ...(published !== undefined && { published: jsonOrNull(published) as Prisma.InputJsonValue | Prisma.JsonNullValueInput }) };
}

const isCode = (e: unknown, code: string) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === code;
async function mapNameTaken<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); } catch (e) { throw isCode(e, "P2002") ? new NameTaken("Name taken") : e; }
}

export class PrismaTvStore implements TvStore {
  constructor(private db: PrismaClient) {}

  async themes() { return (await this.db.tvTheme.findMany({ orderBy: { name: "asc" } })).map(asTheme); }
  async theme(id: string) { const r = await this.db.tvTheme.findUnique({ where: { id } }); return r && asTheme(r); }
  async createTheme(name: string, draft: ThemeJson, published: ThemeJson | null = null) {
    return asTheme(await mapNameTaken(() => this.db.tvTheme.create({ data: { name, draft: draft as object, published: jsonOrNull(published) as Prisma.InputJsonValue | Prisma.JsonNullValueInput, publishedAt: published ? new Date() : null } })));
  }
  async updateTheme(id: string, version: number, patch: Patch<ThemeRow>) {
    const { count } = await mapNameTaken(() => this.db.tvTheme.updateMany({ where: { id, version }, data: { ...jsonPatch(patch), version: { increment: 1 } } }));
    if (count === 0) throw (await this.db.tvTheme.count({ where: { id } })) ? new VersionConflict() : new NotFound("Not found");
    return asTheme(await this.db.tvTheme.findUniqueOrThrow({ where: { id } }));
  }
  async deleteTheme(id: string) { await this.guardDelete(() => this.db.tvTheme.delete({ where: { id } })); }

  async classes() { return (await this.db.tvClass.findMany({ orderBy: { name: "asc" } })).map(asClass); }
  async cls(id: string) { const r = await this.db.tvClass.findUnique({ where: { id } }); return r && asClass(r); }
  async createClass(name: string, draft: ClassJson, published: ClassJson | null = null) {
    return asClass(await mapNameTaken(() => this.db.tvClass.create({ data: { name, draft: draft as object, published: jsonOrNull(published) as Prisma.InputJsonValue | Prisma.JsonNullValueInput, publishedAt: published ? new Date() : null } })));
  }
  async updateClass(id: string, version: number, patch: Patch<ClassRow>) {
    const { count } = await mapNameTaken(() => this.db.tvClass.updateMany({ where: { id, version }, data: { ...jsonPatch(patch), version: { increment: 1 } } }));
    if (count === 0) throw (await this.db.tvClass.count({ where: { id } })) ? new VersionConflict() : new NotFound("Not found");
    return asClass(await this.db.tvClass.findUniqueOrThrow({ where: { id } }));
  }
  async deleteClass(id: string) { await this.guardDelete(() => this.db.tvClass.delete({ where: { id } })); }
  async setDefault(id: string) {
    if (!(await this.db.tvClass.count({ where: { id } }))) throw new NotFound("Not found");
    await this.db.$transaction([
      this.db.tvClass.updateMany({ where: { id: { not: id } }, data: { isDefault: false } }),
      this.db.tvClass.update({ where: { id }, data: { isDefault: true } }),
    ]);
  }

  // P2003 is the FK backstop; routes check use counts first.
  private async guardDelete(run: () => Promise<unknown>) {
    try { await run(); } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003") throw new InUse("In use");
      throw e;
    }
  }

  async rooms() { return this.db.room.findMany({ select: { roomNumber: true, isActive: true, tvClassId: true }, orderBy: { roomNumber: "asc" } }); }
  async setRoomClass(roomNumbers: string[], tvClassId: string | null, clear?: Override[]) {
    const update = { where: { roomNumber: { in: roomNumbers } }, data: { tvClassId } };
    if (!clear) return (await this.db.room.updateMany(update)).count;
    return this.db.$transaction(async tx => {
      const rooms = await tx.room.updateMany(update);
      if (rooms.count !== roomNumbers.length) throw new VersionConflict();
      // A room copy and its optional TV resets must commit together, even on power loss.
      for (let i = 0; i < clear.length; i += 100) {
        const group = clear.slice(i, i + 100);
        const removed = await tx.tvOverride.deleteMany({ where: { OR: group } });
        if (removed.count !== group.length) throw new VersionConflict();
      }
      return rooms.count;
    });
  }
  async overrides() { return this.db.tvOverride.findMany({ select: { deviceId: true, tvClassId: true } }); }
  async setOverride(deviceId: string, tvClassId: string | null) {
    if (tvClassId === null) await this.db.tvOverride.deleteMany({ where: { deviceId } });
    else await this.db.tvOverride.upsert({ where: { deviceId }, create: { deviceId, tvClassId }, update: { tvClassId } });
  }

  async content(): Promise<Content> {
    const now = new Date();
    const [menus, services, events, pages, media, announcements, lists] = await Promise.all([
      this.db.hotelMenu.findMany({ where: { isActive: true }, include: { items: { where: { isAvailable: true }, orderBy: { sortOrder: "asc" } } }, orderBy: { sortOrder: "asc" } }),
      this.db.hotelService.findMany({ where: { isActive: true }, orderBy: { sortOrder: "asc" } }),
      this.db.schedule.findMany({ where: { isActive: true }, orderBy: { startTime: "asc" } }),
      this.db.customPage.findMany({ where: { isActive: true }, orderBy: { sortOrder: "asc" }, select: { id: true, title: true, slug: true, backgroundColor: true, textColor: true, isActive: true, sortOrder: true } }),
      this.db.mediaGallery.findMany({ where: { isActive: true, groupOnly: false }, orderBy: { sortOrder: "asc" }, select: { id: true, title: true, description: true, url: true, type: true, category: true, isActive: true, sortOrder: true, uploaded: true, posterId: true } }),
      this.db.announcement.findMany({ where: { isActive: true }, include: { image: { select: { url: true } } } }),
      this.db.mediaPlaylist.findMany({ orderBy: { name: "asc" } }),
    ]);
    const byId = new Map(media.map((m) => [m.id, m]));
    // bytes is BigInt and uploaded/posterId are internal: build the public shape field by field.
    const pub = (m: (typeof media)[number]): PublicMedia => ({ id: m.id, title: m.title, description: m.description, url: m.url, type: m.type, category: m.category, isActive: m.isActive, sortOrder: m.sortOrder, posterUrl: (m.posterId && byId.get(m.posterId)?.url) || null });
    const playlists = lists.flatMap((l): PublicPlaylist[] =>
      l.kind === "VIDEO" || l.kind === "AUDIO"
        ? [{ id: l.id, name: l.name, kind: l.kind, items: l.itemIds.flatMap((id) => { const m = byId.get(id); return m?.uploaded ? [pub(m)] : []; }) }]
        : []);
    return { menus: menus.map((m) => ({ ...m, open: isOpen(m, now) })), services, events, pages, gallery: media.filter((m) => m.type === "IMAGE").map(pub), announcements, playlists, documents: media.filter((m) => m.uploaded && m.type === "PDF").map(pub) };
  }

  async contentIds(): Promise<ContentIds> {
    const ids = async (rows: Promise<{ id: string }[]>) => new Set((await rows).map((r) => r.id));
    const sel = { select: { id: true } };
    const [menus, services, events, pages, gallery, playlists, documents] = await Promise.all([
      ids(this.db.hotelMenu.findMany(sel)), ids(this.db.hotelService.findMany(sel)), ids(this.db.schedule.findMany(sel)),
      ids(this.db.customPage.findMany(sel)), ids(this.db.mediaGallery.findMany({ ...sel, where: { type: "IMAGE", groupOnly: false } })),
      ids(this.db.mediaPlaylist.findMany(sel)), ids(this.db.mediaGallery.findMany({ ...sel, where: { type: "PDF" } })),
    ]);
    return { menus, services, events, pages, gallery, playlists, documents };
  }

  async landingSeed(): Promise<LandingSeed | null> {
    return this.db.hotelLandingPage.findFirst({
      select: { primaryColor: true, secondaryColor: true, tertiaryColor: true, quaternaryColor: true, logoUrl: true, backgroundImageUrl: true, tvBackgroundImageUrl: true, showDateTime: true, showTemperature: true, tvNavItems: true },
    });
  }
}
