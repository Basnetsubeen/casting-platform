import { promises as fs } from "node:fs";
import path from "node:path";
import { defaultPortsConfig, PHYSICAL_PORTS, type PortsConfig } from "./types.js";

export async function loadPortsConfig(configPath: string): Promise<PortsConfig> {
  try {
    const raw = await fs.readFile(configPath, "utf8");
    const config = JSON.parse(raw) as PortsConfig;
    // Interface names are derived from the port, never chosen; this also migrates configs
    // saved when NICs were eth0..eth5 in kernel probe order.
    for (const port of config.ports ?? []) {
      const physical = PHYSICAL_PORTS.find((p) => p.portId === port.portId);
      if (physical) port.interfaceName = physical.interfaceName;
    }
    return config;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return defaultPortsConfig();
    }
    throw error;
  }
}

export async function savePortsConfig(
  config: PortsConfig,
  configPath: string,
): Promise<void> {
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  // Write to a staged temp file, then atomically rename it into place (same
  // idiom used for the nftables config in apply.ts). This ensures a
  // concurrent reader (loadPortsConfig is deliberately not behind the PUT
  // mutex) always sees either the complete old file or the complete new
  // one, never a torn write, and a crash mid-write leaves the previous
  // valid file untouched instead of a corrupt one.
  const tmpPath = `${configPath}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(config, null, 2), { mode: 0o600, flush: true });
  await fs.rename(tmpPath, configPath);
}
