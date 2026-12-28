import { provisionCapacity } from "./capacity.js";
import path from "node:path";
import { promises as fs } from "node:fs";
import { buildApp } from "./app.js";
import { applyStartupPortsConfig } from "./startup.js";
import { prepareSocketPath } from "./socket.js";
import { SystemCommandRunner } from "./apply.js";
import { DEFAULT_ZONE_CONFIG } from "./types.js";

const socketPath =
  process.env.NETWORK_CONFIG_SOCKET_PATH ?? "/tmp/network-config-service/network-config.sock";

const paths = {
  networkdDir: process.env.NETWORKD_DIR ?? "/etc/systemd/network",
  nftablesConfPath: process.env.NFTABLES_CONF_PATH ?? "/etc/nftables.conf",
  portsConfigPath: process.env.PORTS_CONFIG_PATH ?? "/etc/network-config-service/ports.json",
};
const zones = DEFAULT_ZONE_CONFIG;
const runner = new SystemCommandRunner();

async function main(): Promise<void> {
  const simulation = process.env.NETWORK_SIMULATION === "1";
  if (simulation && !Object.values(paths).every((p) => path.resolve(p).startsWith("/sandbox/")))
    throw Error("Simulation requires isolated /sandbox paths");
  if (!simulation && process.platform !== "linux")
    throw Error("Use the local gateway simulator outside Linux");
  const app = buildApp({
    paths,
    zones,
    runner: simulation ? { run: async () => ({ stdout: "", stderr: "" }) } : runner,
    gateway: { simulation, loopGuard: !simulation, guestPath: path.join(path.dirname(socketPath), "guest-network.json"), ...(simulation ? { vpnKeyPath: "/sandbox/vpn.key", tunnelKeysPath: "/sandbox/tunnel-keys.json" } : {}) },
  });
  await app.ready();
  if (!simulation) await applyStartupPortsConfig(paths, zones, runner);
  if (!simulation && process.env.AURORA_SIZE_CONNTRACK === "1") {
    try {
      const { current, target } = await provisionCapacity();
      if (current !== target) console.info("Firewall connection capacity raised", current, target);
    } catch { console.warn("Could not confirm firewall connection capacity. Check the kernel limits."); }
  }
  await prepareSocketPath(socketPath);
  await app.listen({ path: socketPath });
  await fs.chmod(socketPath, 0o600);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
