import { promises as fs } from "node:fs";
import path from "node:path";
import { buildApp } from "./app.js";
import { Monitor } from "./monitor.js";
import { SystemCommandRunner } from "./runner.js";
import { DeviceStore } from "./store.js";

const socketPath = process.env.DEVICE_MANAGER_SOCKET_PATH ?? "/tmp/device-manager/device-manager.sock";
const statePath = process.env.DEVICE_STATE_PATH ?? "/tmp/device-manager/devices.json";
const pollIntervalMs = Number(process.env.DEVICE_POLL_INTERVAL_MS) || 30_000;
const adbPath = process.env.ADB_PATH ?? "adb";
// Development only: Docker Desktop on macOS can't bind-mount a host Unix socket into a container,
// so the backend reaches the service over TCP instead. Never set on the appliance.
const tcpPort = Number(process.env.DEVICE_MANAGER_TCP_PORT) || 0;
const tcpHost = process.env.DEVICE_MANAGER_TCP_HOST ?? "127.0.0.1";

async function main(): Promise<void> {
  const store = new DeviceStore(statePath);
  await store.load();
  const monitor = new Monitor(store, { runner: new SystemCommandRunner(), adbPath });
  const app = buildApp({ store, monitor });

  await fs.mkdir(path.dirname(socketPath), { recursive: true });
  await fs.unlink(socketPath).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  });
  await app.listen({ path: socketPath });
  // Same policy as network-config-service: root only. The backend container runs as root and
  // reaches the socket through a bind mount; the CLI is run by root over SSH.
  await fs.chmod(socketPath, 0o600);
  const tcpApp = tcpPort ? buildApp({ store, monitor }) : null;
  if (tcpApp) await tcpApp.listen({ port: tcpPort, host: tcpHost });
  monitor.start(pollIntervalMs);

  const shutdown = async () => {
    monitor.stop();
    await app.close();
    await tcpApp?.close();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
