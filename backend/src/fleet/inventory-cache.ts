import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Redis, RedisOptions } from "ioredis";
import type { FastifyInstance } from "fastify";

const TTL = 10_000;
const MAX_BYTES = 256 * 1024;
type Store = Pick<Redis, "getBuffer" | "set" | "status">;

// Only for read-only inventory pages. Authentication, scope, current site
// membership and target versions have already been read from PostgreSQL.
export class InventoryCache {
  private readonly key: Buffer;
  private readonly pending = new Map<string, Promise<unknown>>();
  private retryAt = 0;

  constructor(private readonly store: Store, secret: string) {
    this.key = Buffer.from(hkdfSync("sha256", secret, "", "aurora/fleet/device-page/v1", 32));
  }

  get available() {
    return this.store.status === "ready" && Date.now() >= this.retryAt;
  }

  async read<T>(scope: unknown, load: () => Promise<T>): Promise<T> {
    if (!this.available) return load();
    const id = "aurora:devices:v1:" + createHash("sha256").update(JSON.stringify(scope)).digest("hex");
    const current = this.pending.get(id);
    if (current) return current as Promise<T>;
    if (this.pending.size >= 128) return load();
    const pending = this.lookup(id, load);
    this.pending.set(id, pending);
    try { return await pending; }
    finally { this.pending.delete(id); }
  }

  private async lookup<T>(id: string, load: () => Promise<T>): Promise<T> {
    const aad = Buffer.from(id);
    let saved: Buffer | null;
    try { saved = await this.store.getBuffer(id); }
    catch {
      this.retryAt = Date.now() + 5_000;
      return load();
    }
    if (saved && saved.length > 28 && saved.length <= MAX_BYTES + 28) {
      try {
        const decoder = createDecipheriv("aes-256-gcm", this.key, saved.subarray(0, 12));
        decoder.setAAD(aad);
        decoder.setAuthTag(saved.subarray(12, 28));
        const { at, value } = JSON.parse(Buffer.concat([decoder.update(saved.subarray(28)), decoder.final()]).toString());
        if (at <= Date.now() && Date.now() - at < TTL) return value;
      } catch { /* Corrupt, swapped or from an older signing key. Refill from SQL. */ }
    }
    const at = Date.now();
    const value = await load();
    const bytes = Buffer.from(JSON.stringify({ at, value }));
    const remaining = TTL - (Date.now() - at);
    if (remaining > 0 && bytes.length <= MAX_BYTES) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", this.key, nonce);
      cipher.setAAD(aad);
      const body = Buffer.concat([cipher.update(bytes), cipher.final()]);
      try { await this.store.set(id, Buffer.concat([nonce, cipher.getAuthTag(), body]), "PX", remaining); }
      catch { this.retryAt = Date.now() + 5_000; }
    }
    return value;
  }
}

export async function inventoryCache(app: FastifyInstance, raw: string | undefined, secret: string) {
  if (!raw) return;
  let url: URL;
  try { url = new URL(raw); } catch { throw Error("Invalid Fleet Redis endpoint."); }
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (!(url.protocol === "rediss:" || (local && url.protocol === "redis:")) ||
      !url.password || url.search || url.hash || !/^\/(?:\d+)?$/.test(url.pathname || "/")) {
    throw Error("Use an authenticated rediss endpoint or a local Redis test socket.");
  }
  return connect(app, secret, {
    host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || 6379),
    username: decodeURIComponent(url.username) || undefined, password: decodeURIComponent(url.password),
    db: Number(url.pathname.slice(1)), tls: url.protocol === "rediss:" ? { rejectUnauthorized: true } : undefined,
  });
}

export function localInventoryCache(app: FastifyInstance, secret: string) {
  return connect(app, secret, {
    path: "/run/fleet-cache/redis.sock",
    password: readFileSync("/run/secrets/fleet-cache", "utf8").trim(),
  });
}

async function connect(app: FastifyInstance, secret: string, endpoint: RedisOptions) {
  const { Redis } = await import("ioredis");
  const store = new Redis({
    ...endpoint,
    connectTimeout: 500, commandTimeout: 80, maxRetriesPerRequest: 0,
    enableOfflineQueue: false, autoResendUnfulfilledCommands: false,
    retryStrategy: attempt => Math.min(30_000, 500 * 2 ** Math.min(6, attempt - 1)),
  });
  let warned = false;
  store.on("error", () => {
    if (!warned) app.log.warn("Fleet inventory cache unavailable, using PostgreSQL.");
    warned = true;
  });
  store.on("ready", () => { warned = false; });
  app.addHook("onClose", async () => { store.disconnect(); });
  return new InventoryCache(store, secret);
}
