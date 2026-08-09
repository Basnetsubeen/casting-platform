import { promises as fs } from "node:fs";
import path from "node:path";
import { defaultPortsConfig, type PortsConfig } from "./types.js";

export async function loadPortsConfig(configPath: string): Promise<PortsConfig> {
  try {
    const raw = await fs.readFile(configPath, "utf8");
    return JSON.parse(raw) as PortsConfig;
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
  await fs.writeFile(configPath, JSON.stringify(config, null, 2), "utf8");
}
