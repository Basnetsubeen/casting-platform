// Opt-in, with ffmpeg and ffprobe installed. The worker generates both tracks locally.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { PrismaClient } from "@prisma/client";
import { buildApp } from "../../iptv-hls/src/app.js";
import { Runner } from "../../iptv-hls/src/runner.js";
import { HlsClient } from "../src/iptv/hls-client.js";
import { registerIptvHls } from "../src/iptv/hls-routes.js";
import { noHealth } from "../src/iptv/routes.js";
import { buildTestApp } from "./helpers.js";

test("a guest watch ticket survives a silent primary and delivers playable backup media", { timeout: 40_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "iptv-watch-"));
  const row = { id: "news", kind: "TV", isActive: true, source: "udp://239.1.1.1:1234", backupSource: "udp://239.1.1.2:1234" };
  const db = {
    iptvChannel: { findUnique: async () => row },
    siteConfig: { findUnique: async () => ({ payload: {} }) },
  } as unknown as PrismaClient;
  let launches = 0;
  const runner = new Runner({
    root, maxChannels: 1, testInput: true, ifaceAddress: () => null,
    spawn: (args) => ++launches === 1
      ? spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"])
      : spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] }),
  });
  const host = buildApp(runner);
  t.after(async () => {
    await host.close();
    await runner.stopAll();
    rmSync(root, { recursive: true, force: true });
  });
  const url = await host.listen({ host: "127.0.0.1", port: 0 });
  const hls = new HlsClient({ socketPath: "", url });
  const { app } = await buildTestApp((a) => registerIptvHls(a, db, {
    ...noHealth,
    outsideLg: () => ({ playsOn: "all", order: [row.source, row.backupSource], aac: () => true, convert: () => false }),
  }, hls));
  t.after(() => app.close());
  const remoteAddress = "10.20.0.5";
  const started = Date.now();
  const ticket = await app.inject({ method: "POST", url: "/api/iptv/watch", remoteAddress, payload: { channelId: row.id } });
  assert.equal(ticket.statusCode, 200);
  assert.doesNotMatch(ticket.body, /udp:|239\./);
  const { url: playlist, hasFallback } = ticket.json();
  assert.equal(hasFallback, true);
  const get = (url: string, ip = remoteAddress) => app.inject({ method: "GET", url, remoteAddress: ip });
  assert.equal((await get(playlist, "10.20.0.6")).statusCode, 403);
  let response = await get(playlist);
  assert.equal(response.statusCode, 503);
  while (response.statusCode === 503 && Date.now() - started < 32_000) {
    assert.equal(response.headers["retry-after"], "1");
    await delay(1000);
    response = await get(playlist);
  }
  const elapsed = Date.now() - started;
  assert.equal(response.statusCode, 200);
  assert.ok(elapsed >= 10_000 && elapsed < 32_000, `Backup took ${elapsed} ms`);
  assert.equal(launches, 2);
  assert.equal(runner.status().channels[0].failover, true);
  assert.doesNotMatch(response.body, /udp:|239\./);
  const segment = response.body.match(/^seg\d+\.ts$/m)?.[0];
  assert.ok(segment);
  const path = playlist.replace(/index\.m3u8$/, segment);
  assert.equal((await get(path, "10.20.0.6")).statusCode, 403);
  const media = await get(path);
  assert.equal(media.statusCode, 200);
  const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0", "pipe:0"],
    { input: media.rawPayload, timeout: 4000, encoding: "utf8" });
  assert.equal(probe.status, 0, probe.stderr);
  assert.match(probe.stdout, /h264/);
  assert.match(probe.stdout, /aac/);
  t.diagnostic(`Backup playlist ready in ${elapsed} ms, H.264 and AAC found through the guest proxy.`);
});
