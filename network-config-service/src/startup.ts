import { existsSync } from "node:fs";
import { startRouting, stopRouting } from "./live-routing.js";
import { loadPortsConfig } from "./store.js";
import { applyPortsConfig, type CommandRunner, type ApplyPaths } from "./apply.js";
import type { ZoneConfig } from "./types.js";

export async function applyStartupPortsConfig(
  paths: ApplyPaths,
  zones: ZoneConfig,
  runner: CommandRunner,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  // The appliance is always Linux; on a dev machine /etc/nftables.conf etc. aren't writable.
  if (platform !== "linux") return false;
  const config = await loadPortsConfig(paths.portsConfigPath);
  if (existsSync("/run/aurora-routing")) await stopRouting(runner);
  await applyPortsConfig(config, zones, runner, paths);
  if (config.dynamic) {
    await startRouting(config,runner).catch(error=>console.error("Routing unavailable",error.message));
  }
  return true;
}
