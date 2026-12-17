import { promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";
import { buildApp, type PmsConfig } from "./app.js";
import { FiasAdapter } from "./fias/adapter.js";
import { OhipAdapter } from "./ohip/adapter.js";
import { Outbox } from "./outbox.js";
import type { Adapter, Emit } from "./types.js";

const socketPath = process.env.PMS_SERVICE_SOCKET_PATH ?? "/run/pms-service/pms.sock";
const stateDir = process.env.PMS_STATE_DIR ?? "/var/lib/pms-service";
// Development only, like portal-service: Docker Desktop can't bind-mount a host socket.
const tcpPort = Number(process.env.PMS_SERVICE_TCP_PORT) || 0;
const tcpHost = process.env.PMS_SERVICE_TCP_HOST ?? "127.0.0.1";

function makeAdapter(config: PmsConfig, emit: Emit): Adapter {
  if (config.adapter === "fias") return new FiasAdapter(config.fias, emit);
  if (config.adapter === "ohip") return new OhipAdapter(config.ohip, emit);
  throw new Error("no adapter for config 'none'");
}

async function main(): Promise<void> {
  await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
  const outbox = new Outbox(path.join(stateDir, "outbox.jsonl"));
  await outbox.load();

  const app = buildApp({ outbox, makeAdapter, stateDir });
  await fs.mkdir(path.dirname(socketPath), { recursive: true });
  await fs.unlink(socketPath).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  });
  await app.listen({ path: socketPath });
  await fs.chmod(socketPath, 0o600);
  // Same app (one adapter) behind a second plain-HTTP listener for the dev port.
  const tcpServer = tcpPort ? http.createServer((req, res) => app.routing(req, res)) : null;
  if (tcpServer) await new Promise<void>((resolve) => tcpServer.listen(tcpPort, tcpHost, resolve));

  const shutdown = async () => {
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
