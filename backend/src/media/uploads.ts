import { randomUUID } from "node:crypto";
import { appendFile, mkdir, open, readdir, readFile, rm, stat, statfs, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const MAX_SIZE = 4 * 1024 ** 3;
const MAX_CHUNK = 8 * 1024 ** 2;
const MARGIN = 2 * 1024 ** 3;
const EXPIRY_MS = 24 * 3600_000;
const NO_SPACE = "Not enough free space on the server for this file.";
const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class UploadError extends Error {
  constructor(public status: number, message: string, public received?: number) {
    super(message);
  }
}

export type OpenUpload = { id: string; name: string; size: number; received: number; startedAt: number };
type Options = { now?: () => number; freeBytes?: () => Promise<number> };
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

/** Flush directory entries as well as the bytes in each upload. */
export async function syncDirectory(dir: string) {
  const handle = await open(dir, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}

export class Uploads {
  private readonly dir: string;
  private readonly now: () => number;
  private readonly freeBytes: () => Promise<number>;
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(root: string, opts: Options = {}) {
    this.dir = join(root, ".uploads");
    this.now = opts.now ?? Date.now;
    this.freeBytes = opts.freeBytes ?? (async () => { await mkdir(root, { recursive: true }); const s = await statfs(root); return s.bavail * s.bsize; });
  }

  // Free space already reflects bytes written so far, so only unreceived bytes are reserved.
  private async hasRoom(needed: number, exceptId?: string): Promise<boolean> {
    const reserved = (await this.list()).filter((u) => u.id !== exceptId).reduce((n, u) => n + (u.size - u.received), 0);
    return (await this.freeBytes()) - reserved - needed >= MARGIN;
  }

  private part(id: string) { return join(this.dir, `${id}.part`); }
  private meta(id: string) { return join(this.dir, `${id}.json`); }

  private async lock<T>(key: string, run: () => Promise<T>): Promise<T> {
    const next = (this.locks.get(key) ?? Promise.resolve()).then(run);
    const tail = next.catch(() => {});
    this.locks.set(key, tail);
    try { return await next; } finally { if (this.locks.get(key) === tail) this.locks.delete(key); }
  }

  async start(name: string, size: number): Promise<OpenUpload> {
    if (!Number.isSafeInteger(size) || size <= 0) throw new UploadError(400, "Invalid file size");
    if (size > MAX_SIZE) throw new UploadError(400, "Files can be up to 4 GB.");
    return this.lock("reservations", async () => {
      if (!(await this.hasRoom(size))) throw new UploadError(507, NO_SPACE);
      if (await mkdir(this.dir, { recursive: true })) await syncDirectory(dirname(this.dir));
      const id = randomUUID();
      const startedAt = this.now();
      await writeFile(this.part(id), "", { flush: true });
      await writeFile(this.meta(id), JSON.stringify({ name, size, startedAt }), { flush: true });
      await syncDirectory(this.dir);
      return { id, name, size, received: 0, startedAt };
    });
  }

  async status(id: string): Promise<OpenUpload> {
    if (!UPLOAD_ID.test(id)) throw new UploadError(404, "Upload not found");
    try {
      const m = JSON.parse(await readFile(this.meta(id), "utf8"));
      if (typeof m?.name !== "string" || !Number.isSafeInteger(m.size) || m.size <= 0 || !Number.isSafeInteger(m.startedAt) || m.startedAt < 0) throw new UploadError(404, "Upload not found");
      const received = (await stat(this.part(id))).size;
      return { id, name: m.name, size: m.size, received, startedAt: m.startedAt };
    } catch (error) {
      if (missing(error) || error instanceof SyntaxError) throw new UploadError(404, "Upload not found");
      throw error;
    }
  }

  async append(id: string, offset: number, chunk: Buffer): Promise<number> {
    return this.lock(id, async () => {
      const u = await this.status(id);
      if (offset !== u.received) throw new UploadError(409, "Offset mismatch", u.received);
      if (!chunk.length) throw new UploadError(400, "Chunk is empty");
      if (chunk.length > MAX_CHUNK) throw new UploadError(400, "Chunk is over 8 MB");
      if (u.received + chunk.length > u.size) throw new UploadError(400, "More data than the declared size");
      if (!(await this.hasRoom(u.size - u.received, id))) throw new UploadError(507, NO_SPACE);
      try {
        await appendFile(this.part(id), chunk, { flush: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOSPC") throw new UploadError(507, NO_SPACE);
        throw error;
      }
      return u.received + chunk.length;
    });
  }

  // The caller renames the .part; only the metadata goes away here.
  async finish(id: string): Promise<{ path: string; name: string; size: number }> {
    return this.lock(id, async () => {
      const u = await this.status(id);
      if (u.received !== u.size) throw new UploadError(400, "Upload isn't complete yet");
      await rm(this.meta(id), { force: true });
      return { path: this.part(id), name: u.name, size: u.size };
    });
  }

  async cancel(id: string): Promise<void> {
    if (!UPLOAD_ID.test(id)) throw new UploadError(404, "Upload not found");
    await this.lock(id, () => this.remove(id));
  }

  private async remove(id: string) {
    await rm(this.part(id), { force: true });
    await rm(this.meta(id), { force: true });
  }

  private async entries() {
    try { return await readdir(this.dir); } catch (error) {
      if (missing(error)) return [];
      throw error;
    }
  }

  async list(): Promise<OpenUpload[]> {
    const out: OpenUpload[] = [];
    for (const f of await this.entries()) {
      if (!f.endsWith(".json")) continue;
      try { out.push(await this.status(f.slice(0, -5))); } catch (error) {
        if (!(error instanceof UploadError && error.status === 404)) throw error;
      }
    }
    return out;
  }

  async sweep(): Promise<number> {
    const old = (await this.list()).filter((u) => this.now() - u.startedAt > EXPIRY_MS);
    await Promise.all(old.map((u) => this.cancel(u.id)));
    // Orphans: a .part or .json with no valid metadata, left by a crash, corruption or an unfinished handover.
    const valid = new Set((await this.list()).map((u) => u.id));
    let files: string[] = [];
    try { files = await readdir(this.dir); } catch { /* no dir yet */ }
    const ids = new Set(files.map((f) => f.replace(/\.(part|json)$/, "")).filter((id) => UPLOAD_ID.test(id) && !valid.has(id)));
    let orphans = 0;
    for (const id of ids) {
      const ages = await Promise.all([this.part(id), this.meta(id)].map((f) => stat(f).then((s) => this.now() - s.mtimeMs, () => Infinity)));
      if (Math.min(...ages) > EXPIRY_MS) { await this.cancel(id); orphans++; }
    }
    return old.length + orphans;
  }
}
