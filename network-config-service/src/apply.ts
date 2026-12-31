import { promises as fs } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { validatePortsConfig, validateZoneCompatibility } from "./validate.js";
import { BLOCKS, generateNetworkdFiles } from "./generators/networkd.js";
import { generateNftablesRuleset } from "./generators/nftables.js";
import { savePortsConfig } from "./store.js";
import type { PortsConfig, ZoneConfig } from "./types.js";

const execFileAsync = promisify(execFile);

// generateNetworkdFiles() only ever produces filenames matching these
// patterns (10-<interface>.network for access/trunk-parent ports,
// 15-lag<port>.netdev / .network for joined ports,
// 20-vlan<id>.netdev / 20-vlan<id>.network for per-VLAN files). The sweep
// below must only remove files this service actually owns, so it doesn't
// clobber unrelated units (e.g. a WiFi AP's .network file) that happen to
// live in the same directory.
const OWNED_NETWORKD_FILE_PATTERNS = [/^10-(port[1-8]|pppoe[1-6]|apps|lo)\.network$/, /^10-port8\.netdev$/, /^20-line[1-6]\.(network|netdev)$/, /^15-lag[1-6]\.(network|netdev)$/, /^20-vlan\d+\.(network|netdev)$/, /^30-wg-hotel\.(network|netdev)$/, /^35-ipsec\d+\.(network|netdev)$/];

function isOwnedNetworkdFile(filename: string): boolean {
  return OWNED_NETWORKD_FILE_PATTERNS.some((pattern) => pattern.test(filename));
}

export interface CommandRunner {
  run(command: string, args: string[], timeoutMs?: number): Promise<{ stdout: string; stderr: string }>;
}

export class SystemCommandRunner implements CommandRunner {
  async run(command: string, args: string[], timeoutMs = 20000) {
    return execFileAsync(command, args, {timeout: timeoutMs});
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
  scope: "full" | "firewall" = "full",
): Promise<void> {
  validatePortsConfig(config);
  validateZoneCompatibility(config, zones);

  const networkdFiles = generateNetworkdFiles(config, zones);
  const nftablesRuleset = generateNftablesRuleset(config, zones);

  const stagedNftPath = `${paths.nftablesConfPath}.staged`;
  await fs.mkdir(path.dirname(stagedNftPath), { recursive: true });
  await fs.writeFile(stagedNftPath, nftablesRuleset, { flush: true });

  try {
    await runner.run("nft", ["-c", "-f", stagedNftPath]);
  } catch (error) {
    await fs.unlink(stagedNftPath).catch(() => {});
    throw new Error(`nftables ruleset failed validation: ${(error as Error).message}`);
  }

  let unblock = false;
  if (scope === "full") {
    const was = await fs.readFile(path.join(paths.networkdDir, BLOCKS), "utf8").catch(() => null);
    unblock = was !== null && was !== networkdFiles.find((f) => f.filename === BLOCKS)?.content;
    await fs.mkdir(paths.networkdDir, { recursive: true });
    const existing = await fs.readdir(paths.networkdDir).catch(() => [] as string[]);
    for (const file of existing) {
      if (isOwnedNetworkdFile(file)) {
        await fs.unlink(path.join(paths.networkdDir, file));
      }
    }
    for (const file of networkdFiles) {
      await fs.writeFile(path.join(paths.networkdDir, file.filename), file.content, { flush: true });
    }
  }

  await fs.rename(stagedNftPath, paths.nftablesConfPath);

  await savePortsConfig(config, paths.portsConfigPath);

  // networkd 252 keeps a blocked route after it is taken out of its file. The reload puts back the ones that stay.
  if (unblock) await runner.run("ip", ["-4", "route", "flush", "type", "blackhole", "proto", "static"]);
  if (scope === "full") await runner.run("networkctl", ["reload"]);
  await runner.run("nft", ["-f", paths.nftablesConfPath]);
}
