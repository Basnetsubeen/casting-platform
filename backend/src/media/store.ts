import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { NotFound } from "../tv/store.js";
import type { Kind } from "./sniff.js";

export type MediaItem = {
  id: string; title: string; description: string | null; url: string; type: Kind; category: string;
  isActive: boolean; sortOrder: number; uploaded: boolean; fileName: string | null; mime: string | null; bytes: number | null; posterId: string | null;
  /** Only guest groups it was chosen for see it. */
  groupOnly?: boolean;
};
export type Playlist = { id: string; name: string; kind: "VIDEO" | "AUDIO"; itemIds: string[] };
type Uploaded = { id: string; title: string; type: Kind; fileName: string; mime: string; bytes: number };
type ItemPatch = Partial<Pick<MediaItem, "title" | "description" | "posterId" | "groupOnly">>;
type PlaylistPatch = Partial<Omit<Playlist, "id" | "kind">>;

export interface MediaStore {
  items(): Promise<MediaItem[]>; item(id: string): Promise<MediaItem | null>;
  createUploaded(d: Uploaded): Promise<MediaItem>;
  updateItem(id: string, patch: ItemPatch): Promise<MediaItem>;
  removeItem(id: string): Promise<void>;
  playlists(): Promise<Playlist[]>;
  createPlaylist(p: Omit<Playlist, "id">): Promise<Playlist>;
  updatePlaylist(id: string, p: PlaylistPatch): Promise<Playlist>;
  removePlaylist(id: string): Promise<void>;
}

export class MemoryMediaStore implements MediaStore {
  private rows: MediaItem[] = [];
  private lists: Playlist[] = [];

  async items() { return structuredClone(this.rows); }
  async item(id: string) { return structuredClone(this.rows.find((r) => r.id === id) ?? null); }
  async createUploaded(d: Uploaded) {
    const row: MediaItem = { id: d.id, title: d.title, description: null, url: `/media/files/${d.id}`, type: d.type, category: "General", isActive: true, sortOrder: 0, uploaded: true, fileName: d.fileName, mime: d.mime, bytes: d.bytes, posterId: null };
    this.rows.push(row);
    return structuredClone(row);
  }
  async updateItem(id: string, patch: ItemPatch) {
    const row = this.rows.find((r) => r.id === id);
    if (!row) throw new NotFound("Not found");
    Object.assign(row, patch);
    return structuredClone(row);
  }
  async removeItem(id: string) {
    const i = this.rows.findIndex((r) => r.id === id);
    if (i < 0) throw new NotFound("Not found");
    this.rows.splice(i, 1);
  }
  async playlists() { return structuredClone(this.lists); }
  async createPlaylist(p: Omit<Playlist, "id">) { const row = { id: randomUUID(), ...structuredClone(p) }; this.lists.push(row); return structuredClone(row); }
  async updatePlaylist(id: string, p: PlaylistPatch) {
    const row = this.lists.find((r) => r.id === id);
    if (!row) throw new NotFound("Not found");
    Object.assign(row, structuredClone(p));
    return structuredClone(row);
  }
  async removePlaylist(id: string) {
    const i = this.lists.findIndex((r) => r.id === id);
    if (i < 0) throw new NotFound("Not found");
    this.lists.splice(i, 1);
  }
}

type Row = { id: string; title: string; description: string | null; url: string; type: string; category: string; isActive: boolean; sortOrder: number; uploaded: boolean; fileName: string | null; mime: string | null; bytes: bigint | null; posterId: string | null };
const asItem = (r: Row): MediaItem => ({ ...r, type: r.type as Kind, bytes: r.bytes === null ? null : Number(r.bytes) });
const asPlaylist = (r: { id: string; name: string; kind: string; itemIds: string[] }): Playlist => ({ id: r.id, name: r.name, kind: r.kind as Playlist["kind"], itemIds: r.itemIds });
// Prisma throws P2025 when the row is missing.
const orNotFound = async <T>(f: () => Promise<T>) => {
  try { return await f(); } catch (e) { if ((e as { code?: string }).code === "P2025") throw new NotFound("Not found"); throw e; }
};

export class PrismaMediaStore implements MediaStore {
  constructor(private db: PrismaClient) {}

  async items() { return (await this.db.mediaGallery.findMany({ orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] })).map(asItem); }
  async item(id: string) { const r = await this.db.mediaGallery.findUnique({ where: { id } }); return r && asItem(r); }
  async createUploaded(d: Uploaded) {
    return asItem(await this.db.mediaGallery.create({ data: { id: d.id, title: d.title, type: d.type, url: `/media/files/${d.id}`, uploaded: true, fileName: d.fileName, mime: d.mime, bytes: BigInt(d.bytes) } }));
  }
  async updateItem(id: string, patch: ItemPatch) { return asItem(await orNotFound(() => this.db.mediaGallery.update({ where: { id }, data: patch }))); }
  async removeItem(id: string) { await orNotFound(() => this.db.mediaGallery.delete({ where: { id } })); }
  async playlists() { return (await this.db.mediaPlaylist.findMany({ orderBy: { name: "asc" } })).map(asPlaylist); }
  async createPlaylist(p: Omit<Playlist, "id">) { return asPlaylist(await this.db.mediaPlaylist.create({ data: p })); }
  async updatePlaylist(id: string, p: PlaylistPatch) { return asPlaylist(await orNotFound(() => this.db.mediaPlaylist.update({ where: { id }, data: p }))); }
  async removePlaylist(id: string) { await orNotFound(() => this.db.mediaPlaylist.delete({ where: { id } })); }
}
