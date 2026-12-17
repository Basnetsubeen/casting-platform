import { promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";
import { buildApp } from "./app.js";
import { Prober, dgramJoin } from "./probe.js";

const socketPath = process.env.IPTV_PROBE_SOCKET_PATH ?? "/run/iptv-probe/probe.sock";
// Development only: Docker Desktop can't bind-mount a host socket.
const tcpPort = Number(process.env.IPTV_PROBE_TCP_PORT) || 0;
const tcpHost = process.env.IPTV_PROBE_TCP_HOST ?? "127.0.0.1";

async function main(): Promise<void> {
  const prober = new Prober({ join: dgramJoin });
  const app = buildApp(prober);
  await fs.mkdir(path.dirname(socketPath), { recursive: true });
  await fs.unlink(socketPath).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  });
  await app.listen({ path: socketPath });
  await fs.chmod(socketPath, 0o600);
  const tcpServer = tcpPort ? http.createServer((req, res) => app.routing(req, res)) : null;
  if (tcpServer) await new Promise<void>((resolve) => tcpServer.listen(tcpPort, tcpHost, resolve));
  prober.start();

  const shutdown = async () => {
    prober.stop();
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
