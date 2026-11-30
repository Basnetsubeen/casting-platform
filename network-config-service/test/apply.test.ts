import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { applyPortsConfig, type CommandRunner } from "../src/apply.js";
import { defaultPortsConfig, DEFAULT_ZONE_CONFIG } from "../src/types.js";
import { loadPortsConfig } from "../src/store.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "ncs-apply-"));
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

describe("applyPortsConfig", () => {
  it("writes networkd files, the nftables ruleset, and persists the config on success", async () => {
    const runner: CommandRunner = {
      run: vi.fn().mockResolvedValue({ stdout: "", stderr: "" }),
    };
    const p = paths(dir);

    await applyPortsConfig(defaultPortsConfig(), DEFAULT_ZONE_CONFIG, runner, p);

    const networkdFiles = await readdir(p.networkdDir);
    expect(networkdFiles).toContain("10-port1.network");

    const nftContent = await readFile(p.nftablesConfPath, "utf8");
    expect(nftContent).toContain("table inet hotelgw");

    const savedConfig = await loadPortsConfig(p.portsConfigPath);
    expect(savedConfig).toEqual(defaultPortsConfig());

    expect(runner.run).toHaveBeenCalledWith("nft", ["-c", "-f", `${p.nftablesConfPath}.staged`]);
    expect(runner.run).toHaveBeenCalledWith("networkctl", ["reload"]);
    expect(runner.run).toHaveBeenCalledWith("nft", ["-f", p.nftablesConfPath]);
  });

  it("throws and does not write any files when the config is invalid", async () => {
    const runner: CommandRunner = { run: vi.fn() };
    const p = paths(dir);
    const invalid = defaultPortsConfig();
    invalid.ports[0] = { ...invalid.ports[0], role: "SPARE", mode: "ACCESS", vlanIds: [] };

    await expect(applyPortsConfig(invalid, DEFAULT_ZONE_CONFIG, runner, p)).rejects.toThrow();
    await expect(readdir(p.networkdDir)).rejects.toThrow();
    expect(runner.run).not.toHaveBeenCalled();
  });

  it("throws and does not write any files when the config is zone-incompatible", async () => {
    const runner: CommandRunner = { run: vi.fn() };
    const p = paths(dir);
    const incompatible = defaultPortsConfig();
    const hotspot = incompatible.ports.find((port) => port.role === "HOTSPOT")!;
    hotspot.vlanIds = [21]; // free up VLAN ID 20 so only the zone collision trips
    const trunk = incompatible.ports.find((port) => port.role === "VLAN_TRUNK")!;
    trunk.vlanIds = [20]; // collides with the default guest subnet octet

    await expect(applyPortsConfig(incompatible, DEFAULT_ZONE_CONFIG, runner, p)).rejects.toThrow(
      /collides with the Guest subnet/,
    );
    await expect(readdir(p.networkdDir)).rejects.toThrow();
    expect(runner.run).not.toHaveBeenCalled();
  });

  it("throws and leaves the live nftables config untouched when the nft check fails", async () => {
    const runner: CommandRunner = {
      run: vi.fn().mockRejectedValue(new Error("syntax error in staged ruleset")),
    };
    const p = paths(dir);

    await expect(
      applyPortsConfig(defaultPortsConfig(), DEFAULT_ZONE_CONFIG, runner, p),
    ).rejects.toThrow(/failed validation/);

    await expect(readFile(p.nftablesConfPath, "utf8")).rejects.toThrow();
  });

  it("persists the new config even when networkctl reload fails after the live files are committed", async () => {
    const p = paths(dir);
    const runner: CommandRunner = {
      run: vi.fn(async (command: string) => {
        if (command === "networkctl") {
          throw new Error("reload failed");
        }
        return { stdout: "", stderr: "" };
      }),
    };

    // Use a non-default config: loadPortsConfig() falls back to
    // defaultPortsConfig() when the file is missing (ENOENT), so asserting
    // against the plain default would pass even if savePortsConfig() were
    // never called. VLAN ID 31 doesn't collide with the guest/corporate
    // subnet octets, so it stays valid while differing from the default
    // VLAN_TRUNK vlanIds ([30]).
    const config = defaultPortsConfig();
    const trunk = config.ports.find((port) => port.role === "VLAN_TRUNK")!;
    trunk.vlanIds = [31];

    await expect(applyPortsConfig(config, DEFAULT_ZONE_CONFIG, runner, p)).rejects.toThrow(
      /reload failed/,
    );

    const savedConfig = await loadPortsConfig(p.portsConfigPath);
    expect(savedConfig).toEqual(config);
  });

  it("does not touch unrelated .network files in networkdDir, but replaces its own", async () => {
    const runner: CommandRunner = {
      run: vi.fn().mockResolvedValue({ stdout: "", stderr: "" }),
    };
    const p = paths(dir);

    // Pre-seed networkdDir with a file this service didn't generate, plus a
    // prior apply's own output that a second apply with different VLAN IDs
    // should remove.
    await mkdir(p.networkdDir, { recursive: true });
    const unrelatedPath = path.join(p.networkdDir, "30-wlan0.network");
    const unrelatedContent = "# managed by some other unit, do not touch\n[Match]\nName=wlan0\n";
    await writeFile(unrelatedPath, unrelatedContent, "utf8");

    const firstConfig = defaultPortsConfig();
    await applyPortsConfig(firstConfig, DEFAULT_ZONE_CONFIG, runner, p);

    const afterFirst = await readdir(p.networkdDir);
    expect(afterFirst).toContain("20-vlan30.netdev");
    expect(afterFirst).toContain("30-wlan0.network");

    const secondConfig = defaultPortsConfig();
    const trunk = secondConfig.ports.find((port) => port.role === "VLAN_TRUNK")!;
    trunk.vlanIds = [31];
    await applyPortsConfig(secondConfig, DEFAULT_ZONE_CONFIG, runner, p);

    const afterSecond = await readdir(p.networkdDir);
    expect(afterSecond).not.toContain("20-vlan30.netdev");
    expect(afterSecond).not.toContain("20-vlan30.network");
    expect(afterSecond).toContain("20-vlan31.netdev");
    expect(afterSecond).toContain("20-vlan31.network");

    expect(afterSecond).toContain("30-wlan0.network");
    const unrelatedAfter = await readFile(unrelatedPath, "utf8");
    expect(unrelatedAfter).toBe(unrelatedContent);
  });
});
