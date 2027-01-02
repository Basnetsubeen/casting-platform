import { promises as fs } from "node:fs";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { Air } from "./air.js";
import { buildApp } from "./app.js";
import { CastLive, dayOf } from "./cast-live.js";
import { CastQuality } from "./cast-quality.js";
import { discoverCastDevices } from "./discovery.js";
import { Equipment } from "./equipment.js";
import { identify } from "./identify.js";
import { Places } from "./places.js";
import { Monitor } from "./monitor.js";
import { SystemCommandRunner } from "./runner.js";
import { readArp, readGuestNetworks, Setup } from "./setup.js";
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
  const setup = new Setup(store, monitor, {
    sightings: async () => {
      const [arp, cast] = await Promise.all([readArp(), discoverCastDevices().catch(() => [])]);
      const extra = cast.filter((c) => !arp.some((a) => a.ip === c.ip)).map(({ ip, castId }) => ({ ip, castId }));
      return [...arp.map((a) => ({ ...a, castId: cast.find((c) => c.ip === a.ip)?.castId })), ...extra];
    },
    identify: (ip) => identify(ip),
    guestNetworks: () => readGuestNetworks(process.env.GUEST_POLICY_PATH),
  });
  const quality = new CastQuality(path.join(path.dirname(statePath), "cast-quality.json"), dayOf);
  await quality.load();
  // The TV page's own server has the clip. The Chromecast gets it from the address it already reached us on.
  const clip = (server: string) => `http://${process.env.CAST_TEST_HOST || server}:${Number(process.env.TV_PAGE_PORT) || 5173}/cast-test.mp4`;
  const pages = (server: string) => `http://${process.env.CAST_TEST_HOST || server}:${Number(process.env.BACKEND_PORT) || 4000}`;
  const casting = new CastLive(store, path.join(path.dirname(statePath), "casting.json"), { quality, clip, pages });
  await casting.load();
  const equipment = new Equipment(path.join(path.dirname(statePath), "equipment.json"), { guestNetworks: () => readGuestNetworks(process.env.GUEST_POLICY_PATH), macs: () => store.devices().flatMap((d) => (d.mac ? [d.mac] : [])),
    self: () => Object.values(networkInterfaces()).flatMap((all) => (all ?? []).filter((a) => !a.internal).map((a) => a.mac)), own: (vlan) => networkInterfaces()["vlan" + vlan]?.[0]?.mac ?? null });
  await equipment.load();
  const places = new Places(path.join(path.dirname(statePath), "places.json"), store, monitor, equipment);
  await places.load();
  const air = new Air(path.join(path.dirname(statePath), "air.json"));
  await air.load();
  const app = buildApp({ store, monitor, setup, casting, equipment, places, air });

  await fs.mkdir(path.dirname(socketPath), { recursive: true });
  await fs.unlink(socketPath).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  });
  await app.listen({ path: socketPath });
  // Same policy as network-config-service: root only. The backend container runs as root and
  // reaches the socket through a bind mount; the CLI is run by root over SSH.
  await fs.chmod(socketPath, 0o600);
  const tcpApp = tcpPort ? buildApp({ store, monitor, setup, casting, equipment, places, air }) : null;
  if (tcpApp) await tcpApp.listen({ port: tcpPort, host: tcpHost });
  monitor.start(pollIntervalMs);
  setup.start(60_000);
  casting.start();
  equipment.start();
  places.start();
  air.start();

  const shutdown = async () => {
    monitor.stop();
    setup.stop();
    await casting.stop();
    places.stop();
    await equipment.stop();
    await air.stop();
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
