import Fastify from "fastify";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { expect, it } from "vitest";
import { HlsClient } from "../src/iptv/hls-client.js";

const settings = { interfaceName: "eth1", maxChannels: 8, phoneLiveTv: true, maxConversions: "auto" as const, rewindMinutes: 15 };

async function fake() {
  const seen: unknown[] = [];
  const app = Fastify();
  app.put("/channels/:id", async (req) => { seen.push(req.body); return { result: "started" }; });
  app.get("/channels/:id/:file", async (_req, reply) => reply.code(503).header("Retry-After", "1").header("Content-Type", "video/mp2t").send(Buffer.from([1, 2, 3])));
  app.get("/status", async () => ({ running: 2, max: 8, channels: [] }));
  const socketPath = join(mkdtempSync(join(tmpdir(), "hls-")), "s.sock");
  await app.listen({ path: socketPath });
  return { app, seen, client: new HlsClient({ socketPath }) };
}

it("start sends sources in order with aac flags", async () => {
  const { app, seen, client } = await fake();
  const r = await client.start({ id: "c1", kind: "TV" }, ["udp://a", "udp://b"], (s) => s === "udp://b", settings, () => false);
  expect(r).toBe("started");
  expect(seen[0]).toEqual({ kind: "TV", sources: [{ url: "udp://a", audioIsAac: false, video: "copy" }, { url: "udp://b", audioIsAac: true, video: "copy" }], interfaceName: "eth1", maxChannels: 8, maxConversions: "auto", rewindMinutes: 15 });
  expect(await client.status()).toEqual({ running: 2, max: 8, channels: [] });
  await app.close();
});

it("start sends video per source and maxConversions", async () => {
  const { app, seen, client } = await fake();
  await client.start({ id: "c1", kind: "TV" }, ["udp://a"], () => true, { ...settings, maxConversions: 3 }, () => true);
  expect((seen[0] as { sources: unknown; maxConversions: unknown }).sources).toEqual([{ url: "udp://a", audioIsAac: true, video: "convert" }]);
  expect((seen[0] as { maxConversions: unknown }).maxConversions).toBe(3);
  await app.close();
});

it("down when unreachable; status null; stop does not throw", async () => {
  const client = new HlsClient({ socketPath: join(tmpdir(), "nope.sock") });
  expect(await client.start({ id: "c1", kind: "TV" }, ["udp://a"], () => false, settings, () => false)).toBe("down");
  expect(await client.status()).toBeNull();
  await expect(client.stop("c1")).resolves.toBeUndefined();
});

it("fetchFile passes status, headers and bytes through", async () => {
  const { app, client } = await fake();
  const r = await client.fetchFile("c1", "x.ts");
  expect(r.status).toBe(503);
  expect(r.headers["retry-after"]).toBe("1");
  expect(r.headers["content-type"]).toContain("video/mp2t");
  const chunks: Buffer[] = [];
  for await (const c of r.body!) chunks.push(Buffer.from(c));
  expect([...Buffer.concat(chunks)]).toEqual([1, 2, 3]);
  await app.close();
});

it("fetchFile body is a Node Readable; early destroy leaves the agent usable", async () => {
  const { app, client } = await fake();
  const r = await client.fetchFile("c1", "x.ts");
  expect(r.body).toBeInstanceOf(Readable);
  r.body!.destroy();
  const again = await client.fetchFile("c1", "y.ts");
  expect(again.status).toBe(503);
  again.body!.destroy();
  await app.close();
});

it("rejects dot segments", async () => {
  const { app, client } = await fake();
  await expect(client.fetchFile("c1", "..")).rejects.toThrow();
  await expect(client.fetchFile(".", "x.ts")).rejects.toThrow();
  await app.close();
});

it("fetchFile rejects when the service never sends headers", async () => {
  const socketPath = join(mkdtempSync(join(tmpdir(), "hls-")), "s.sock");
  const server = createServer(() => {}); // never answers
  await new Promise<void>((r) => server.listen(socketPath, r));
  await expect(new HlsClient({ socketPath, headersTimeoutMs: 50 }).fetchFile("c1", "x.ts")).rejects.toThrow();
  server.closeAllConnections();
  server.close();
});
