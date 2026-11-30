import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadPortsConfig, savePortsConfig } from "../src/store.js";
import { defaultPortsConfig } from "../src/types.js";

// store.ts imports `promises as fs` from "node:fs" (not "node:fs/promises"),
// so that's the specifier we intercept. Everything except `rename` passes
// straight through to the real implementation; `rename` is wrapped in a
// vi.fn() so individual tests can gate/observe it without affecting the
// other store tests (which never touch this mock's behavior since it
// defaults to a passthrough).
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    promises: {
      ...actual.promises,
      rename: vi.fn((...args: Parameters<typeof actual.promises.rename>) =>
        actual.promises.rename(...args),
      ),
    },
  };
});

const { promises: mockedFsPromises } = await import("node:fs");
const renameMock = mockedFsPromises.rename as unknown as ReturnType<typeof vi.fn>;

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "ncs-store-"));
  renameMock.mockClear();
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

  it("writes atomically: a concurrent reader never observes a partially-written file mid-save", async () => {
    const configPath = path.join(dir, "ports.json");
    const original = defaultPortsConfig();
    await savePortsConfig(original, configPath);

    const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
    const realRename = actual.promises.rename;

    let releaseRename!: () => void;
    const renameGate = new Promise<void>((resolve) => {
      releaseRename = resolve;
    });
    renameMock.mockImplementationOnce(
      async (...args: Parameters<typeof realRename>) => {
        await renameGate;
        return realRename(...args);
      },
    );

    const updated = defaultPortsConfig();
    updated.ports[3] = { ...updated.ports[3], role: "CORPORATE", mode: "ACCESS", vlanIds: [50] };
    const savePromise = savePortsConfig(updated, configPath);

    // While the rename is still gated, the live file must be untouched --
    // a concurrent GET /ports must see the complete old content, never a
    // truncated or half-written new one.
    const midWriteContent = await readFile(configPath, "utf8");
    expect(JSON.parse(midWriteContent)).toEqual(original);

    releaseRename();
    await savePromise;

    const finalContent = await readFile(configPath, "utf8");
    expect(JSON.parse(finalContent)).toEqual(updated);
  });

  it("leaves the previous valid config in place if the process is interrupted before the rename completes", async () => {
    const configPath = path.join(dir, "ports.json");
    const original = defaultPortsConfig();
    await savePortsConfig(original, configPath);

    // Simulate a crash between the staged write and the rename: the .tmp
    // file exists with new (bogus) content, but the rename never happened.
    await writeFile(`${configPath}.tmp`, "{ not valid json, abandoned mid-write", "utf8");

    const loaded = await loadPortsConfig(configPath);
    expect(loaded).toEqual(original);
  });
});

describe("loadPortsConfig interface-name migration", () => {
  it("rewrites interface names saved by older releases (eth0..eth5, kernel probe order) to the stable port names, keeping roles and VLANs", async () => {
    const configPath = path.join(dir, "ports.json");
    const legacy = defaultPortsConfig();
    legacy.ports.forEach((p, i) => (p.interfaceName = `eth${i}`));
    legacy.ports[1].vlanIds = [21];
    await writeFile(configPath, JSON.stringify(legacy), "utf8");

    const loaded = await loadPortsConfig(configPath);

    expect(loaded.ports.map((p) => p.interfaceName)).toEqual([
      "port1", "port2", "port3", "port4", "port5", "port6",
    ]);
    expect(loaded.ports[1]).toMatchObject({ portId: "port2", role: "HOTSPOT", vlanIds: [21] });
  });
});
