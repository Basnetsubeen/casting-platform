import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:https";
import { once } from "node:events";
import Fastify from "fastify";
import { Agent, fetch } from "undici";
import { afterEach, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { authorize, authorized, pqKey } from "../src/fleet/pq.js";
import { issue, validate, storeGrant, pin, localPermission } from "../src/fleet/licensing.js";
import { reportListener, fleetAgent } from "../src/fleet/transport.js";
import { reporterConfig } from "../src/fleet/reporter.js";
afterEach(() => vi.unstubAllEnvs());

it("requires both exact signatures and binds the purpose and both keys", () => {
  const ed = generateKeyPairSync("ed25519");
  const pq = generateKeyPairSync("ml-dsa-65");
  const data = Buffer.from("test");
  const dual = authorize("site-license", data, ed.privateKey, pq.privateKey);
  const legacy = authorize("site-license", data, ed.privateKey);
  const test = (signature: string) => authorized("site-license", data, signature, ed.publicKey, pq.publicKey);
  expect(test(dual)).toBe(true);
  expect(test(legacy)).toBe(false);
  expect(test(dual.replace(dual.split(".")[1], legacy))).toBe(false);
  expect(test(dual + ".")).toBe(false);
  expect(authorized("controller-reset", data, dual, ed.publicKey, pq.publicKey)).toBe(false);
  expect(authorized("site-license", data, dual.split(".")[1], ed.publicKey)).toBe(false);
  expect(test(dual.slice(0, -2) + "!!")).toBe(false);
  expect(() => pqKey("bad", "public")).toThrow();
  expect(() => pqKey(ed.publicKey.export({ type: "spki", format: "der" }).toString("base64"), "public")).toThrow();
});

it("rejects silent downgrade, invalid policy and plaintext in strict mode", () => {
  const config = { FLEET_REPORT_KEY: "d".repeat(64), FLEET_HOTEL_ID: "syd", FLEET_TLS_MODE: "require" };
  expect(() => reporterConfig({ ...config, FLEET_URL: "http://127.0.0.1" })).toThrow();
  expect(() =>
    reporterConfig({ ...config, FLEET_URL: "https://central.invalid", FLEET_TLS_MODE: "off" }),
  ).toThrow();
});

it("uses real hybrid TLS for reporting, rejects classical peers in strict mode and keeps staff routes private", async () => {
  const dir = mkdtempSync(join(tmpdir(), "report-tls-"));
  const app = Fastify();
  app.post("/api/fleet/report/:id", async (req, reply) => reply.code(204).send());
  app.post("/api/auth/login", async () => "never");
  await app.ready();
  const servers: ReturnType<typeof createServer>[] = [];
  const agents: Agent[] = [];
  try {
    writeFileSync(
      join(dir, "config"),
      "[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n",
    );
    execFileSync(
      process.platform === "darwin" ? "/usr/bin/openssl" : "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-days",
        "1",
        "-config",
        "config",
        "-keyout",
        "key",
        "-out",
        "cert",
      ],
      { cwd: dir, stdio: "pipe" },
    );
    const cert = readFileSync(join(dir, "cert")),
      key = readFileSync(join(dir, "key"));
    const strict = fleetAgent("require", cert),
      compat = fleetAgent("prefer", cert);
    const classical = new Agent({ connect: { ca: cert, ecdhCurve: "X25519" } }),
      untrusted = fleetAgent("require");
    agents.push(strict, compat, classical, untrusted);
    const pq = reportListener(app, cert, key);
    const old = createServer({ cert, key, ecdhCurve: "X25519" }, (req, res) => res.writeHead(204).end());
    servers.push(pq, old);
    for (const server of servers) {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
    }
    const send = async (server: typeof pq, dispatcher: Agent, path = "/api/fleet/report/apac") => {
      const address = server.address();
      if (!address || typeof address === "string") throw Error();
      const res = await fetch("https://127.0.0.1:" + address.port + path, {
        method: "POST",
        dispatcher,
        signal: AbortSignal.timeout(3000),
      });
      await res.body?.cancel();
      return res.status;
    };
    expect(await send(pq, strict)).toBe(204);
    expect(await send(pq, compat)).toBe(204);
    expect(await send(pq, strict, "/api/auth/login")).toBe(404);
    await expect(send(pq, untrusted)).rejects.toThrow();
    await expect(send(pq, classical)).rejects.toThrow();
    await expect(send(old, strict)).rejects.toThrow();
    expect(await send(old, compat)).toBe(204);
  } finally {
    await Promise.all(agents.map((a) => a.destroy()));
    for (const server of servers) server.close();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

const url = process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)("upgrades a cached grant, accepts re-signing and rejects rollback and substitution", async () => {
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/fleet_scope_test");
  const db = new PrismaClient({ datasourceUrl: url });
  const hotelId = randomUUID(),
    where = { id: "license:" + hotelId };
  const grant = {
    hotelId,
    term: "annual",
    revision: 2,
    expires: new Date(Date.now() + 600000),
    acknowledged: 0,
  } as Parameters<typeof issue>[0];
  vi.stubEnv("FLEET_LICENSE_SECRET", randomUUID());
  vi.stubEnv("FLEET_LICENSE_PIN", pin());
  const legacy = issue(grant);
  const pq = generateKeyPairSync("ml-dsa-65");
  try {
    await storeGrant(db, hotelId, legacy, pin());
    vi.stubEnv(
      "FLEET_LICENSE_MLDSA_PRIVATE_KEY",
      pq.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
    ).stubEnv(
      "FLEET_LICENSE_MLDSA_PUBLIC_KEY",
      pq.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    );
    expect(() => validate(legacy, hotelId, pin())).toThrow();
    const first = issue(grant, true);
    expect(await storeGrant(db, hotelId, first, pin())).toBe(2);
    expect(await storeGrant(db, hotelId, issue(grant, true), pin())).toBe(2);
    expect(await localPermission(db, hotelId)).toBe(true);
    await expect(storeGrant(db, hotelId, issue({ ...grant, revision: 1 }, true), pin())).rejects.toThrow();
    await expect(storeGrant(db, hotelId, issue({ ...grant, term: "temporary" }, true), pin())).rejects.toThrow();
  } finally {
    await db.siteConfig.deleteMany({ where });
    await db.$disconnect();
  }
});
