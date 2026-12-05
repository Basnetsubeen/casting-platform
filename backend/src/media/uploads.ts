import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readdir, readFile, rm, stat, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";

const MAX_SIZE = 4 * 1024 ** 3;
const MAX_CHUNK = 8 * 1024 ** 2;
const MARGIN = 2 * 1024 ** 3;
const EXPIRY_MS = 24 * 3600_000;
const NO_SPACE = "Not enough free space on the server for this file.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class UploadError extends Error {
  constructor(public status: number, message: string, public received?: number) {
    super(message);
  }
}

export type OpenUpload = { id: string; name: string; size: number; received: number; startedAt: number };

export class Uploads {
  private readonly dir: string;
  private readonly now: () => number;
  private readonly freeBytes: () => Promise<number>;
  private locks = new Map<string, Promise<unknown>>();

  constructor(root: string, opts: { now?: () => number; freeBytes?: () => Promise<number> } = {}) {
    this.dir = join(root, ".uploads");
    this.now = opts.now ?? Date.now;
    this.freeBytes = opts.freeBytes ?? (async () => { await mkdir(root, { recursive: true }); const s = await statfs(root); return s.bavail * s.bsize; });
  }

  // Free space already reflects bytes written so far, so only the other uploads' unreceived bytes are reserved.
  private async hasRoom(needed: number, exceptId?: string): Promise<boolean> {
    const reserved = (await this.list()).filter((u) => u.id !== exceptId).reduce((n, u) => n + (u.size - u.received), 0);
    return (await this.freeBytes()) - reserved - needed >= MARGIN;
  }

  private part(id: string) { return join(this.dir, `${id}.part`); }
  private meta(id: string) { return join(this.dir, `${id}.json`); }

  async start(name: string, size: number): Promise<OpenUpload> {
    if (!Number.isSafeInteger(size) || size <= 0) throw new UploadError(400, "Invalid file size");
    if (size > MAX_SIZE) throw new UploadError(400, "Files can be up to 4 GB.");
    if (!(await this.hasRoom(size))) throw new UploadError(507, NO_SPACE);
    await mkdir(this.dir, { recursive: true });
    const id = randomUUID();
    const startedAt = this.now();
    await writeFile(this.part(id), "");
    await writeFile(this.meta(id), JSON.stringify({ name, size, startedAt }));
    return { id, name, size, received: 0, startedAt };
  }

  async status(id: string): Promise<OpenUpload> {
    if (!UUID.test(id)) throw new UploadError(404, "Upload not found");
    try {
      const m = JSON.parse(await readFile(this.meta(id), "utf8"));
      const received = (await stat(this.part(id))).size;
      return { id, name: m.name, size: m.size, received, startedAt: m.startedAt };
    } catch {
      throw new UploadError(404, "Upload not found");
    }
  }

  // Serialised per id so the offset check always sees the file's real size.
  async append(id: string, offset: number, chunk: Buffer): Promise<number> {
    const run = async () => {
      const u = await this.status(id);
      if (offset !== u.received) throw new UploadError(409, "Offset mismatch", u.received);
      if (chunk.length > MAX_CHUNK) throw new UploadError(400, "Chunk is over 8 MB");
      if (u.received + chunk.length > u.size) throw new UploadError(400, "More data than the declared size");
      if (!(await this.hasRoom(u.size - u.received, id))) throw new UploadError(507, NO_SPACE);
      await appendFile(this.part(id), chunk);
      return u.received + chunk.length;
    };
    const next = (this.locks.get(id) ?? Promise.resolve()).then(run, run);
    const tail = next.catch(() => {});
    this.locks.set(id, tail);
    try { return await next; } finally { if (this.locks.get(id) === tail) this.locks.delete(id); }
  }

  async finish(id: string): Promise<{ path: string; name: string; size: number }> {
    const u = await this.status(id);
    if (u.received !== u.size) throw new UploadError(400, "Upload isn't complete yet");
    await rm(this.meta(id), { force: true });
    return { path: this.part(id), name: u.name, size: u.size };
  }

  async cancel(id: string): Promise<void> {
    if (!UUID.test(id)) throw new UploadError(404, "Upload not found");
    await Promise.all([rm(this.part(id), { force: true }), rm(this.meta(id), { force: true })]);
  }

  async list(): Promise<OpenUpload[]> {
    let files: string[];
    try { files = await readdir(this.dir); } catch { return []; }
    const out: OpenUpload[] = [];
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      try { out.push(await this.status(f.slice(0, -5))); } catch { /* removed mid-listing */ }
    }
    return out;
  }

  async sweep(): Promise<number> {
    const old = (await this.list()).filter((u) => this.now() - u.startedAt > EXPIRY_MS);
    await Promise.all(old.map((u) => this.cancel(u.id)));
    return old.length;
  }
}
