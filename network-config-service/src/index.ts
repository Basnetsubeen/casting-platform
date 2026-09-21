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
  const applied = await applyStartupPortsConfig(paths, zones, runner);
  if (!applied) {
    console.warn(
      `network-config-service: skipping startup ruleset apply on non-Linux platform (${process.platform}) — dev mode, no firewall is being applied`,
    );
  }

  const app = buildApp({ paths, zones, runner });
  await prepareSocketPath(socketPath);
  await app.listen({ path: socketPath });
  await fs.chmod(socketPath, 0o600);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
