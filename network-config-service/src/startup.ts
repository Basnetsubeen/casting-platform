import { loadPortsConfig } from "./store.js";
import { applyPortsConfig, type CommandRunner, type ApplyPaths } from "./apply.js";
import type { ZoneConfig } from "./types.js";

export async function applyStartupPortsConfig(
  paths: ApplyPaths,
  zones: ZoneConfig,
  runner: CommandRunner,
): Promise<void> {
  const config = await loadPortsConfig(paths.portsConfigPath);
  await applyPortsConfig(config, zones, runner, paths);
}
