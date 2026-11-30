import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { applyStartupPortsConfig } from "../src/startup.js";
import { type CommandRunner } from "../src/apply.js";
import { defaultPortsConfig, DEFAULT_ZONE_CONFIG } from "../src/types.js";
import { loadPortsConfig, savePortsConfig } from "../src/store.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "ncs-startup-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function paths(baseDir: string) {
  return {
    networkdDir: path.join(baseDir, "systemd-network"),
    nftablesConfPath: path.join(baseDir, "nftables.conf"),
    portsConfigPath: path.join(baseDir, "ports.json"),
  };
}

describe("applyStartupPortsConfig", () => {
  it("applies the real default ruleset on a genuine first boot (no ports.json yet)", async () => {
    const runner: CommandRunner = { run: vi.fn().mockResolvedValue({ stdout: "", stderr: "" }) };
    const p = paths(dir);

    await applyStartupPortsConfig(p, DEFAULT_ZONE_CONFIG, runner, "linux");

    const nftContent = await readFile(p.nftablesConfPath, "utf8");
    expect(nftContent).toContain("table inet hotelgw");
    const networkdFiles = await readdir(p.networkdDir);
    expect(networkdFiles).toContain("10-port1.network");
    // loadPortsConfig() falls back to the default on ENOENT, so asserting only on its
    // result can never fail; prove the file was actually written.
    await expect(stat(p.portsConfigPath)).resolves.toBeDefined();
    const saved = await loadPortsConfig(p.portsConfigPath);
    expect(saved).toEqual(defaultPortsConfig());
  });

  it("re-applies whatever was already persisted, not the default, on a later boot", async () => {
    const runner: CommandRunner = { run: vi.fn().mockResolvedValue({ stdout: "", stderr: "" }) };
    const p = paths(dir);
    const persisted = defaultPortsConfig();
    const trunk = persisted.ports.find((port) => port.role === "VLAN_TRUNK")!;
    trunk.vlanIds = [31];
    await savePortsConfig(persisted, p.portsConfigPath);

    await applyStartupPortsConfig(p, DEFAULT_ZONE_CONFIG, runner, "linux");

    const networkdFiles = await readdir(p.networkdDir);
    expect(networkdFiles).toContain("20-vlan31.netdev");
    expect(networkdFiles).not.toContain("20-vlan30.netdev");
  });

  it("propagates a failure instead of silently starting with no ruleset applied", async () => {
    const runner: CommandRunner = {
      run: vi.fn().mockRejectedValue(new Error("syntax error in staged ruleset")),
    };
    const p = paths(dir);

    await expect(
      applyStartupPortsConfig(p, DEFAULT_ZONE_CONFIG, runner, "linux"),
    ).rejects.toThrow(/failed validation/);
  });

  it("returns true after applying on linux", async () => {
    const runner: CommandRunner = { run: vi.fn().mockResolvedValue({ stdout: "", stderr: "" }) };

    const applied = await applyStartupPortsConfig(paths(dir), DEFAULT_ZONE_CONFIG, runner, "linux");

    expect(applied).toBe(true);
    expect(runner.run).toHaveBeenCalled();
  });

  it("does nothing and returns false on a non-Linux platform (dev machine)", async () => {
    const runner: CommandRunner = { run: vi.fn().mockResolvedValue({ stdout: "", stderr: "" }) };
    const p = paths(dir);

    const applied = await applyStartupPortsConfig(p, DEFAULT_ZONE_CONFIG, runner, "darwin");

    expect(applied).toBe(false);
    expect(runner.run).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual([]);
  });

  it("fails loudly on a corrupt ports.json and applies nothing, rather than starting with a guessed config", async () => {
    const runner: CommandRunner = { run: vi.fn().mockResolvedValue({ stdout: "", stderr: "" }) };
    const p = paths(dir);
    await writeFile(p.portsConfigPath, "{ this is not json", "utf8");

    await expect(applyStartupPortsConfig(p, DEFAULT_ZONE_CONFIG, runner, "linux")).rejects.toThrow();

    expect(runner.run).not.toHaveBeenCalled();
    await expect(readFile(p.nftablesConfPath, "utf8")).rejects.toThrow();
  });
});
