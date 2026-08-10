import { promises as fs } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { validatePortsConfig, validateZoneCompatibility } from "./validate.js";
import { generateNetworkdFiles } from "./generators/networkd.js";
import { generateNftablesRuleset } from "./generators/nftables.js";
import { savePortsConfig } from "./store.js";
import type { PortsConfig, ZoneConfig } from "./types.js";

const execFileAsync = promisify(execFile);

export interface CommandRunner {
  run(command: string, args: string[]): Promise<{ stdout: string; stderr: string }>;
}

export class SystemCommandRunner implements CommandRunner {
  async run(command: string, args: string[]) {
    return execFileAsync(command, args);
  }
}

export interface ApplyPaths {
  networkdDir: string;
  nftablesConfPath: string;
  portsConfigPath: string;
}

export async function applyPortsConfig(
  config: PortsConfig,
  zones: ZoneConfig,
  runner: CommandRunner,
  paths: ApplyPaths,
): Promise<void> {
  validatePortsConfig(config);
  validateZoneCompatibility(config, zones);

  const networkdFiles = generateNetworkdFiles(config, zones);
  const nftablesRuleset = generateNftablesRuleset(config, zones);

  const stagedNftPath = `${paths.nftablesConfPath}.staged`;
  await fs.mkdir(path.dirname(stagedNftPath), { recursive: true });
  await fs.writeFile(stagedNftPath, nftablesRuleset, "utf8");

  try {
    await runner.run("nft", ["-c", "-f", stagedNftPath]);
  } catch (error) {
    await fs.unlink(stagedNftPath).catch(() => {});
    throw new Error(`nftables ruleset failed validation: ${(error as Error).message}`);
  }

  await fs.mkdir(paths.networkdDir, { recursive: true });
  const existing = await fs.readdir(paths.networkdDir).catch(() => [] as string[]);
  for (const file of existing) {
    if (file.endsWith(".network") || file.endsWith(".netdev")) {
      await fs.unlink(path.join(paths.networkdDir, file));
    }
  }
  for (const file of networkdFiles) {
    await fs.writeFile(path.join(paths.networkdDir, file.filename), file.content, "utf8");
  }

  await fs.rename(stagedNftPath, paths.nftablesConfPath);

  await savePortsConfig(config, paths.portsConfigPath);

  await runner.run("networkctl", ["reload"]);
  await runner.run("nft", ["-f", paths.nftablesConfPath]);
}
