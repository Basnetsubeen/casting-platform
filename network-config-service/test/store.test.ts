import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadPortsConfig, savePortsConfig } from "../src/store.js";
import { defaultPortsConfig } from "../src/types.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "ncs-store-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("loadPortsConfig / savePortsConfig", () => {
  it("returns the default config when no file exists", async () => {
    const configPath = path.join(dir, "nested", "ports.json");
    const loaded = await loadPortsConfig(configPath);
    expect(loaded).toEqual(defaultPortsConfig());
  });

  it("round-trips a saved config", async () => {
    const configPath = path.join(dir, "ports.json");
    const config = defaultPortsConfig();
    config.ports[3] = { ...config.ports[3], role: "CORPORATE", mode: "ACCESS", vlanIds: [50] };

    await savePortsConfig(config, configPath);
    const loaded = await loadPortsConfig(configPath);

    expect(loaded).toEqual(config);
  });

  it("creates parent directories when saving", async () => {
    const configPath = path.join(dir, "a", "b", "ports.json");
    await savePortsConfig(defaultPortsConfig(), configPath);
    const loaded = await loadPortsConfig(configPath);
    expect(loaded).toEqual(defaultPortsConfig());
  });
});
