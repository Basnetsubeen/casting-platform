import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";

const MAX_SIZE = 4 * 1024 ** 3;
export const MAX_CHUNK = 8 * 1024 ** 2;
const MARGIN = 2 * 1024 ** 3;
const EXPIRY_MS = 24 * 3600_000;
const NO_SPACE = "Not enough free space on the server for this file.";
export const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class UploadError extends Error {
  constructor(public status: number, message: string, public received?: number) {
    super(message);
  }
}

export type OpenUpload = { id: string; name: string; size: number; received: number; startedAt: number };
type CompletedUpload = Pick<OpenUpload, "name" | "size"> & { path: string };
type Options = { now?: () => number; freeBytes?: () => Promise<number> };
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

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

  initialize() { return mkdir(this.dir, { recursive: true }); }

  diskFree() { return this.freeBytes(); }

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
    if (size > MAX_SIZE) throw new UploadError(400, "Files can be up to 4 GiB.");
    return this.lock("reservations", async () => {
      if (!(await this.hasRoom(size))) throw new UploadError(507, NO_SPACE);
      await this.initialize();
      const id = randomUUID();
      const startedAt = this.now();
      const temp = this.meta(id) + ".tmp";
      try {
        await writeFile(this.part(id), "", { flag: "wx", mode: 0o600 });
        const metadata = await open(temp, "wx", 0o600);
        try {
          await metadata.writeFile(JSON.stringify({ name, size, startedAt }));
          await metadata.sync();
        } finally {
          await metadata.close();
        }
        await rename(temp, this.meta(id));
        const directory = await open(this.dir, "r");
        try { await directory.sync(); } finally { await directory.close(); }
      } catch (error) {
        await Promise.allSettled([rm(temp, { force: true }), rm(this.part(id), { force: true }), rm(this.meta(id), { force: true })]);
        throw error;
      }
      return { id, name, size, received: 0, startedAt };
    });
  }

  async status(id: string): Promise<OpenUpload> {
    if (!UPLOAD_ID.test(id)) throw new UploadError(404, "Upload not found");
    try {
      const m = JSON.parse(await readFile(this.meta(id), "utf8"));
      if (typeof m?.name !== "string" || !Number.isFinite(m.size) || !Number.isFinite(m.startedAt)) throw new UploadError(404, "Upload not found");
      const received = (await stat(this.part(id))).size;
      return { id, name: m.name, size: m.size, received, startedAt: m.startedAt };
    } catch (error) {
      if (missing(error) || error instanceof SyntaxError) throw new UploadError(404, "Upload not found");
      throw error;
    }
  }

  async verify(id: string) {
    return this.lock(id, async () => {
      const upload = await this.status(id);
      const hash = createHash("sha256");
      if (upload.received) {
        for await (const data of createReadStream(this.part(id), { end: upload.received - 1 })) hash.update(data);
      }
      return { ...upload, sha256: hash.digest("hex") };
    });
  }

  async append(id: string, offset: number, chunk: Buffer): Promise<number> {
    return this.lock(id, async () => {
      const u = await this.status(id);
      if (offset !== u.received) throw new UploadError(409, "Offset mismatch", u.received);
      if (!chunk.length || chunk.length > MAX_CHUNK) throw new UploadError(400, "Send a non-empty chunk of up to 8 MiB");
      if (u.received + chunk.length > u.size) throw new UploadError(400, "More data than the declared size");
      if (!(await this.hasRoom(u.size - u.received, id))) throw new UploadError(507, NO_SPACE);
      const file = await open(this.part(id), "a");
      try {
        await file.writeFile(chunk);
        await file.datasync();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOSPC") throw new UploadError(507, NO_SPACE);
        throw error;
      } finally {
        await file.close();
      }
      return u.received + chunk.length;
    });
  }

  async finish<T>(id: string, finalize: (file: CompletedUpload) => Promise<T>): Promise<T> {
    return this.lock(id, async () => {
      const u = await this.status(id);
      if (u.received !== u.size) throw new UploadError(400, "Upload isn't complete yet");
      const result = await finalize({ path: this.part(id), name: u.name, size: u.size });
      await this.remove(id);
      return result;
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
