import { keep, kept } from "./kept.js";
import { modern } from "./objects.js";
import { defaultPortsConfig, PHYSICAL_PORTS, type PortsConfig } from "./types.js";

export async function loadPortsConfig(configPath: string): Promise<PortsConfig> {
  return (await kept(configPath, (raw) => {
    const config = JSON.parse(raw, modern) as PortsConfig;
    // Interface names are derived from the port, never chosen; this also migrates configs
    // saved when NICs were eth0..eth5 in kernel probe order.
    for (const port of config.ports ?? []) {
      const physical = PHYSICAL_PORTS.find((p) => p.portId === port.portId);
      if (physical) port.interfaceName = port.pppoe ? "pppoe" + port.portId.slice(4) : physical.interfaceName;
    }
    return config;
  })) ?? defaultPortsConfig();
}

export async function savePortsConfig(
  config: PortsConfig,
  configPath: string,
): Promise<void> {
  // Reads don't wait for a save, so they must see the whole old file or the whole new one.
  await keep(configPath, JSON.stringify(config, null, 2));
}
