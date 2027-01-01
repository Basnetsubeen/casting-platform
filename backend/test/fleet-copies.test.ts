import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { ask, link, type Bucket } from "../src/fleet/bucket.js";
import { registerFleet } from "../src/fleet/routes.js";
import { reportListener } from "../src/fleet/transport.js";
import { bearer, buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL, sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
type Body = Record<string, unknown>;
type Hub = (body: Body) => Promise<Record<string, any>>;
type Device = {
  hub(env: object, tls: object): Hub; copy(ask: Hub, dir: string, o?: object): Promise<string>;
  bring(ask: Hub, chosen: object, dir: string, pause?: number): Promise<string>; adopt(settings: object, dir: string, agree?: () => Promise<boolean>): Promise<string>;
};
type Pairing = { pair(url: string, mac: string, code: string, key: string, tls: object): Promise<void>; target(origin: string, id: string, mac: string): string };
// The gateway's own programs have no file ending, so Node loads them and not the test runner.
const program = (name: string): unknown => createRequire(import.meta.url)(resolve("../os-image/live-build-config/config/includes.chroot/usr/local/sbin", name));

/** Speaks the part of S3 the hub and gateways use, and refuses what a real one refuses. */
async function store(own: Bucket) {
  const objects = new Map<string, Buffer>(), uploads = new Map<string, Map<number, Buffer>>(), seen: string[] = [];
  const server = createServer((req, res) => void (async () => {
    const at = new URL(req.url!, own.url), q = Object.fromEntries(at.searchParams), name = at.pathname.split("/").slice(2).join("/");
    const d = q["X-Amz-Date"], now = new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${d.slice(9, 11)}:${d.slice(11, 13)}:${d.slice(13, 15)}Z`);
    const wanted = Object.fromEntries(Object.entries(q).filter(([k]) => !k.startsWith("X-Amz-"))), chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks), say = (status: number, text: string | Buffer = "", headers = {}) => res.writeHead(status, { "content-length": Buffer.byteLength(text), ...headers }).end(req.method === "HEAD" ? "" : text);
    seen.push(`${req.method} ${q.uploads !== undefined ? "begin" : q.partNumber ? "piece" : q.uploadId ? "upload" : "object"}`);
    if (link(own, req.method!, name, wanted, Number(q["X-Amz-Expires"]), now) !== own.url.replace(/\/[^/]*$/, "") + req.url) return say(403, "<Code>SignatureDoesNotMatch</Code>");
    const upload = uploads.get(q.uploadId ?? "");
    if (q.uploads !== undefined) { const id = randomUUID(); uploads.set(id, new Map()); return say(200, `<UploadId>${id}</UploadId>`); }
    if (q.uploadId && !upload) return say(404, "<Code>NoSuchUpload</Code>");
    if (q.partNumber) { upload!.set(Number(q.partNumber), body); return say(200, "", { etag: `"${createHash("md5").update(body).digest("hex")}"` }); }
    if (q.uploadId && req.method === "DELETE") { uploads.delete(q.uploadId); return say(204); }
    if (q.uploadId) {
      const tags = [...body.toString().matchAll(/<ETag>"(\w+)"<\/ETag>/g)].map((m) => m[1]), parts = [...upload!.values()];
      if (tags.join() !== parts.map((p) => createHash("md5").update(p).digest("hex")).join()) return say(400, "<Code>InvalidPart</Code>");
      objects.set(name, Buffer.concat(parts)); uploads.delete(q.uploadId); return say(200, "<ok/>");
    }
    const object = objects.get(name);
    if (req.method === "DELETE") { objects.delete(name); return say(204); }
    if (!object) return say(404, "<Code>NoSuchKey</Code>");
    if (req.method === "HEAD") { res.writeHead(200, { "content-length": object.length }).end(); return; }
    const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? "")?.[1] ?? 0);
    return say(from ? 206 : 200, object.subarray(from));
  })());
  server.listen(Number(new URL(own.url).port), "127.0.0.1");
  await once(server, "listening");
  return { server, objects, uploads, seen };
}

it.skipIf(!url)("copies a hotel's backup outside it and brings it back to a new gateway, and no other hotel's", async () => {
  // COPY_TEST_BUCKET points this at a real store, such as MinIO. Without it a small one runs here.
  const real = process.env.COPY_TEST_BUCKET, bucket: Bucket = { url: real ?? "http://127.0.0.1:55480/backups", region: "us-east-1", key: process.env.COPY_TEST_KEY ?? "test-id", secret: process.env.COPY_TEST_SECRET ?? "test-value" };
  const recipient = "age1" + "q".repeat(58), before = { ...process.env };
  Object.assign(process.env, { FLEET_BACKUP_BUCKET: bucket.url, FLEET_BACKUP_REGION: bucket.region, FLEET_BACKUP_KEY: bucket.key, FLEET_BACKUP_SECRET: bucket.secret, FLEET_BACKUP_RECIPIENT: recipient });
  const db = new PrismaClient({ datasourceUrl: url }), fake = real ? null : await store(bucket);
  const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db));
  const dir = mkdtempSync(join(tmpdir(), "copies-test-")), admin = bearer((await tokenFor("ADMINISTRATOR")).token), viewer = bearer((await tokenFor("VIEWER")).token);
  writeFileSync(join(dir, "tls.conf"), "[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\n");
  execFileSync(process.platform === "darwin" ? "/usr/bin/openssl" : "openssl", ["req", "-new", "-x509", "-newkey", "rsa:3072", "-nodes", "-keyout", "key", "-out", "cert", "-config", "tls.conf", "-days", "1"], { cwd: dir, stdio: "pipe" });
  const ca = readFileSync(join(dir, "cert")), listener = reportListener(app, ca, readFileSync(join(dir, "key")));
  const ids = ["copy-aa", "copy-bb"], keys = Object.fromEntries(ids.map((id) => [id, randomBytes(32).toString("hex")]));
  try {
    const device = program("aurora") as Device, pairing = program("aurora-enroll") as Pairing;
    await db.fleetHotel.createMany({ data: ids.map((id) => ({ id, region: "Lab", name: id, keyHash: sha(keys[id]), received: new Date() })) });
    listener.listen(0, "127.0.0.1");
    await once(listener, "listening");
    const origin = "https://127.0.0.1:" + (listener.address() as AddressInfo).port;
    const gateway = (id: string, key = keys[id]) => device.hub({ FLEET_URL: origin, FLEET_HOTEL_ID: id, FLEET_REPORT_KEY: key, FLEET_TLS_MODE: "require" }, { ca });
    const aa = gateway("copy-aa"), bb = gateway("copy-bb"), old = join(dir, "old");
    mkdirSync(old);

    // The company's recovery key arrives from the hub, and is never swapped without someone agreeing.
    expect(await device.adopt(await aa({ do: "settings" }), old)).toContain("Backups are on");
    const kept = JSON.parse(readFileSync(join(old, "backup.json"), "utf8"));
    expect(kept).toMatchObject({ recipient, require_mount: false, keep: 2 });
    const other = { on: true, recipient: "age1" + "p".repeat(58), days: 1 };
    expect(await device.adopt(other, old)).toContain("not changed");
    expect(JSON.parse(readFileSync(join(old, "backup.json"), "utf8")).recipient).toBe(recipient);

    // Two pieces, and the line drops before the last word. The next try sends nothing again.
    const backup = randomBytes(70 * 1024 ** 2), stamp = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().replace(/[-:]|\.\d{3}/g, "");
    const file = (bytes: Buffer, days: number) => {
      const path = join(old, `casting-${stamp(days)}-abcdef123456.tar.age`);
      writeFileSync(path, bytes);
      writeFileSync(join(old, "archive-receipt.json"), JSON.stringify({ path, sha256: sha(bytes) }));
    };
    const quick = { speed: 1e10, pause: 1, release: "1.2.3" };
    file(backup, 0);
    await expect(device.copy(async (b) => { if (b.do === "finish") throw Error("line down"); return aa(b); }, old, quick)).rejects.toThrow("line down");
    expect((await aa({ do: "list" })).copies).toEqual([]);
    expect(await device.copy(aa, old, quick)).toContain("Copied the backup");
    if (fake) expect(fake.seen.filter((s) => s === "PUT piece")).toHaveLength(2);
    expect(await device.copy(aa, old, quick)).toContain("already copied");
    file(randomBytes(1000), 0);
    expect(await device.copy(aa, old, quick)).toContain("recent enough");
    writeFileSync(join(old, "awaiting-restore"), "");
    expect(await device.copy(aa, old, quick)).toContain("This gateway is empty");
    rmSync(join(old, "awaiting-restore"));

    const [copy] = (await aa({ do: "list" })).copies;
    expect(copy).toMatchObject({ size: backup.length, sha256: sha(backup), release: "1.2.3", key: sha(recipient).slice(0, 16) });
    // Another hotel sees nothing of it, by its list, by its number, or at its address.
    expect((await bb({ do: "list" })).copies).toEqual([]);
    for (const body of [{ do: "open", id: copy.id }, { do: "pieces", id: copy.id, from: 1 }, { do: "finish", id: copy.id, pieces: ["a"] }]) await expect(bb(body)).rejects.toThrow("gone");
    await expect(gateway("copy-aa", keys["copy-bb"])({ do: "list" })).rejects.toThrow("no longer accepts");
    expect((await app.inject({ method: "POST", url: "/api/fleet/report/copy-aa/copies", headers: bearer(keys["copy-aa"]), payload: { do: "open", id: "../copy-bb" } })).statusCode).toBe(400);

    // A file of another size than promised is not kept as a backup, and not left in the bucket either.
    const lie = await bb({ do: "start", sha256: sha("lie"), size: 500, taken: new Date().toISOString(), key: "0".repeat(16), release: null });
    const { links } = await bb({ do: "pieces", id: lie.id, from: 1 });
    expect(links).toHaveLength(1);
    const sent = await fetch(links[0], { method: "PUT", body: "short" }), { object } = await db.fleetCopy.findUniqueOrThrow({ where: { id: lie.id } });
    await expect(bb({ do: "finish", id: lie.id, pieces: [sent.headers.get("etag")] })).rejects.toThrow("did not arrive whole");
    expect((await ask(bucket, "HEAD", object)).status).toBe(404);
    expect(await db.fleetCopy.count({ where: { hotelId: "copy-bb" } })).toBe(0);

    // The console names late hotels and never shows where a copy lies.
    const late = await app.inject({ url: "/api/fleet/hotels/portfolio/copies", headers: admin }), shown = await app.inject({ url: "/api/fleet/hotels/copy-aa/copies", headers: admin });
    expect(late.json().late.map((h: { id: string }) => h.id)).toContain("copy-bb");
    expect(late.json().late.map((h: { id: string }) => h.id)).not.toContain("copy-aa");
    expect(shown.json().copies).toHaveLength(1);
    for (const secret of [bucket.key, bucket.secret, ".tar.age", sha(backup)]) expect(shown.body).not.toContain(secret);
    for (const at of ["/api/fleet/hotels/portfolio/copies", "/api/fleet/hotels/copy-aa/copies"]) expect((await app.inject({ url: at, headers: viewer })).statusCode).toBe(403);

    // The gateway is lost. Its replacement takes over with a code, and only then does the old one stop.
    const mac = "02:00:00:00:07:01", issue = (payload: object) => app.inject({ method: "POST", url: "/api/fleet/hotels/copy-aa/enrollment", headers: admin, payload });
    expect((await issue({ mac })).statusCode).toBe(409);
    const { code } = (await issue({ mac, replace: true })).json(), fresh = randomBytes(32).toString("hex");
    expect((await app.inject({ url: "/api/fleet/hotels/copy-aa/enrollment", headers: admin })).json()).toMatchObject({ state: "pending", replace: true });
    expect((await aa({ do: "list" })).copies).toHaveLength(1);
    await pairing.pair(pairing.target(origin, "copy-aa", mac), mac, code, fresh, { ca });
    await expect(aa({ do: "list" })).rejects.toThrow("no longer accepts");
    await expect(pairing.pair(pairing.target(origin, "copy-aa", mac), mac, code, fresh, { ca })).rejects.toThrow("refused");

    // What tells an empty gateway from one that holds a hotel, asked of the real tables.
    const used = /USED_SQL = """\n([\s\S]*?);\n"""/.exec(readFileSync(resolve("../os-image/live-build-config/config/includes.chroot/usr/local/sbin/casting-backup"), "utf8"))![1];
    const holds = async () => Object.values((await db.$queryRawUnsafe<Record<string, boolean>[]>(used))[0])[0];
    await db.user.deleteMany(); await db.siteConfig.deleteMany({ where: { id: { not: "default" } } });
    await db.user.create({ data: { username: "admin", displayName: "Administrator", passwordHash: "x", role: "ADMINISTRATOR" } });
    // The migrations put an empty row there, so the row alone is not a hotel.
    expect((await db.siteConfig.findUniqueOrThrow({ where: { id: "default" } })).payload).toEqual({});
    expect(await holds()).toBe(false);
    await db.siteConfig.update({ where: { id: "default" }, data: { payload: { hotspot: {} } } });
    expect(await holds()).toBe(true);

    const now = gateway("copy-aa", fresh), next = join(dir, "new"), part = join(next, copy.sha256 + ".restore");
    mkdirSync(next);
    // The download stopped earlier at a third, and goes on from there.
    writeFileSync(part, backup.subarray(0, 25_000_000));
    expect(sha(readFileSync(await device.bring(now, copy, next, 1)))).toBe(copy.sha256);
    // One changed byte, and nothing is restored from it.
    writeFileSync(part, Buffer.concat([Buffer.from([backup[0] ^ 1]), backup.subarray(1)]));
    await expect(device.bring(now, copy, next, 1)).rejects.toThrow("not the one this hotel made");
    expect(existsSync(part)).toBe(false);
    expect(sha(readFileSync(await device.bring(now, copy, next, 1)))).toBe(copy.sha256);
    expect(statSync(part).mode & 0o777).toBe(0o600);
    const events = await db.auditEvent.findMany({ where: { target: { contains: "copy-aa" } } });
    expect(events.map((e) => e.target).join()).toMatch(/Gateway replaced[\s\S]*Backup copy downloaded/);

    // Old copies go from the bucket too.
    const aged = Array.from({ length: 40 }, (_, i) => ({ id: randomUUID(), hotelId: "copy-aa", sha256: sha("old" + i), size: 3, taken: new Date(Date.now() - (i + 2) * 86_400_000), key: copy.key, object: `copy-aa/old-${i}.tar.age` }));
    await db.fleetCopy.createMany({ data: aged });
    await fetch(link(bucket, "PUT", aged[12].object), { method: "PUT", body: "old" });
    await db.fleetCopy.update({ where: { id: copy.id }, data: { taken: new Date(Date.now() - 1.5 * 86_400_000) } });
    file(Buffer.from("the next backup"), 0);
    expect(await device.copy(now, old, quick)).toContain("Copied");
    const left = new Set((await now({ do: "list" })).copies.map((c: { id: string }) => c.id));
    expect(left.size).toBeGreaterThanOrEqual(10);
    expect(left.size).toBeLessThanOrEqual(14);
    expect(left.has(copy.id)).toBe(true);
    for (const a of aged.filter((a) => !left.has(a.id)).slice(0, 20)) expect((await ask(bucket, "HEAD", a.object)).status).toBe(404);
  } finally {
    listener.close(); listener.closeAllConnections?.(); fake?.server.close();
    for (const k of Object.keys(process.env)) if (k.startsWith("FLEET_BACKUP_") && !(k in before)) delete process.env[k];
    await db.fleetHotel.deleteMany({ where: { id: { in: ids } } });
    await db.auditEvent.deleteMany({ where: { target: { contains: "copy-" } } });
    await db.user.deleteMany(); await db.siteConfig.updateMany({ data: { payload: {} } });
    await app.close(); await db.$disconnect(); rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
