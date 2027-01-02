import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { buildApp } from "./app.js";
import { detectEncoder } from "./encoder.js";
import { Pictures } from "./picture.js";
import { Recorder } from "./recorder.js";
import { Runner } from "./runner.js";

const socketPath = process.env.IPTV_HLS_SOCKET_PATH ?? "/run/iptv-hls/hls.sock";
// RuntimeDirectory= in the unit sets RUNTIME_DIRECTORY; it is tmpfs.
const root = path.join(process.env.RUNTIME_DIRECTORY ?? "/run/iptv-hls", "out");
// Development only: Docker Desktop can't bind-mount a host socket.
const tcpPort = Number(process.env.IPTV_HLS_TCP_PORT) || 0;
const tcpHost = process.env.IPTV_HLS_TCP_HOST ?? "127.0.0.1";
// Development only: no multicast in dev, so ffmpeg reads a lavfi test pattern.
const testInput = process.env.IPTV_HLS_TEST_INPUT === "1";

const ifaceAddress = (name: string) => os.networkInterfaces()[name]?.find((a) => a.family === "IPv4")?.address ?? null;

async function main(): Promise<void> {
  // Every PUT sets maxChannels; 16 is the spec default until then.
  const encoder = detectEncoder();
  console.error(`video encoder: ${encoder.encoder}${encoder.reason ? ` (${encoder.reason})` : ""}`);
  const maxStandbys = Number(process.env.IPTV_HLS_MAX_STANDBYS ?? 4);
  if (!Number.isInteger(maxStandbys) || maxStandbys < 0 || maxStandbys > 16) {
    throw new Error("IPTV_HLS_MAX_STANDBYS must be an integer from 0 to 16");
  }
  // Without a disk folder there is live TV only.
  const kept = process.env.STATE_DIRECTORY;
  const recorder = kept ? new Recorder(path.join(kept, "past")) : undefined;
  const runner = new Runner({ root, maxChannels: 16, maxStandbys, ifaceAddress, testInput, encoder, recorder });
  const app = buildApp(runner, recorder, new Pictures(kept ?? os.tmpdir()));
  await fs.rm(root, { recursive: true, force: true }); // leftovers from a crashed run
  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(path.dirname(socketPath), { recursive: true });
  await fs.unlink(socketPath).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  });
  await app.listen({ path: socketPath });
  await fs.chmod(socketPath, 0o600);
  const tcpServer = tcpPort ? http.createServer((req, res) => app.routing(req, res)) : null;
  if (tcpServer) await new Promise<void>((resolve) => tcpServer.listen(tcpPort, tcpHost, resolve));

  const shutdown = async () => {
    await runner.stopAll();
    tcpServer?.close();
    await app.close();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
