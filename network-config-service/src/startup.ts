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
  await applyPortsConfig(config, zones, runner, paths);
  return true;
}
