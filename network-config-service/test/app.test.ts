import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { defaultPortsConfig } from "../src/types.js";
import { savePortsConfig } from "../src/store.js";
import type { CommandRunner } from "../src/apply.js";

let dir: string;
let app: FastifyInstance;
let runner: CommandRunner;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "ncs-app-"));
  runner = { run: vi.fn().mockResolvedValue({ stdout: "", stderr: "" }) };
  app = buildApp({
    paths: {
      networkdDir: path.join(dir, "systemd-network"),
      nftablesConfPath: path.join(dir, "nftables.conf"),
      portsConfigPath: path.join(dir, "ports.json"),
    },
    runner,
  });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("GET /health", () => {
  it("returns ok: true", async () => {
    const response = await app.inject({ method: "GET", url: "/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
  });
});

describe("GET /ports", () => {
  it("returns the default config on first call", async () => {
    const response = await app.inject({ method: "GET", url: "/ports" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(defaultPortsConfig());
  });
});

describe("PUT /ports/:portId", () => {
  it("updates a spare port to CORPORATE and applies it", async () => {
    // CORPORATE is now a unique role and the default config already has one
    // (port5). Seed a starting config with port5 demoted to SPARE so that
    // promoting port4 to CORPORATE results in exactly one CORPORATE port.
    const seeded = defaultPortsConfig();
    seeded.ports = seeded.ports.map((port) =>
      port.portId === "port5"
        ? { ...port, role: "SPARE" as const, mode: "ACCESS" as const, vlanIds: [] }
        : port,
    );
    await savePortsConfig(seeded, path.join(dir, "ports.json"));

    const response = await app.inject({
      method: "PUT",
      url: "/ports/port4",
      payload: { role: "CORPORATE", mode: "ACCESS", vlanIds: [50] },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    const updatedPort = body.ports.find((p: { portId: string }) => p.portId === "port4");
    expect(updatedPort).toEqual({
      portId: "port4",
      interfaceName: "eth3",
      role: "CORPORATE",
      mode: "ACCESS",
      vlanIds: [50],
    });
    expect(runner.run).toHaveBeenCalledWith("networkctl", ["reload"]);
  });

  it("returns 404 for an unknown portId", async () => {
    const response = await app.inject({
      method: "PUT",
      url: "/ports/port9",
      payload: { role: "SPARE", mode: "ACCESS", vlanIds: [] },
    });
    expect(response.statusCode).toBe(404);
  });

  it("returns 400 and does not call the runner when the resulting config is invalid", async () => {
    const response = await app.inject({
      method: "PUT",
      url: "/ports/port5",
      payload: { role: "CORPORATE", mode: "ACCESS", vlanIds: [20] },
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("assigned to more than one port");
    expect(runner.run).not.toHaveBeenCalled();
  });
});
