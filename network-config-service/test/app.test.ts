import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { defaultPortsConfig } from "../src/types.js";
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
    // CORPORATE is a unique role and the default config already has one
    // (port5). Promoting port4 to CORPORATE should auto-swap: port4 becomes
    // CORPORATE and the previous holder (port5) is demoted to SPARE, all in
    // the same atomic apply.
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
      interfaceName: "port4",
      role: "CORPORATE",
      mode: "ACCESS",
      vlanIds: [50],
    });
    const previousHolder = body.ports.find((p: { portId: string }) => p.portId === "port5");
    expect(previousHolder).toEqual({
      portId: "port5",
      interfaceName: "port5",
      role: "SPARE",
      mode: "ACCESS",
      vlanIds: [],
    });
    expect(runner.run).toHaveBeenCalledWith("networkctl", ["reload"]);
  });

  it("auto-swaps HOTSPOT onto a spare port, demoting the previous holder", async () => {
    // HOTSPOT is a unique role held by port2 in the default config. Moving it
    // to port6 (currently SPARE) should demote port2 to SPARE in the same
    // atomic apply.
    const response = await app.inject({
      method: "PUT",
      url: "/ports/port6",
      payload: { role: "HOTSPOT", mode: "ACCESS", vlanIds: [20] },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    const updatedPort = body.ports.find((p: { portId: string }) => p.portId === "port6");
    expect(updatedPort).toEqual({
      portId: "port6",
      interfaceName: "port6",
      role: "HOTSPOT",
      mode: "ACCESS",
      vlanIds: [20],
    });
    const previousHolder = body.ports.find((p: { portId: string }) => p.portId === "port2");
    expect(previousHolder).toEqual({
      portId: "port2",
      interfaceName: "port2",
      role: "SPARE",
      mode: "ACCESS",
      vlanIds: [],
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

  it("serializes concurrent PUTs so a slow apply cannot lose another request's update", async () => {
    // Request A promotes the SPARE port4 to HOTSPOT (auto-swapping the
    // current HOTSPOT holder, port2, to SPARE). Request B promotes the
    // SPARE port6 to CORPORATE (auto-swapping the current CORPORATE holder,
    // port5, to SPARE). The two changes are independent of each other, so
    // if applied one after the other (in either order) both should survive.
    // Delay the first runner.run call (the "nft -c -f" validation inside
    // the first request's applyPortsConfig) so the second request's
    // read-modify-write can race against the first request's still
    // in-flight write if the handler is unprotected: an unprotected B would
    // read the config before A's write lands, then overwrite A's change
    // when B's write is persisted first.
    let releaseFirstRun!: () => void;
    const firstRunGate = new Promise<void>((resolve) => {
      releaseFirstRun = resolve;
    });
    let callCount = 0;
    runner.run = vi.fn(async () => {
      callCount++;
      if (callCount === 1) {
        await firstRunGate;
      }
      return { stdout: "", stderr: "" };
    });

    const putA = app.inject({
      method: "PUT",
      url: "/ports/port4",
      payload: { role: "HOTSPOT", mode: "ACCESS", vlanIds: [21] },
    });

    // Give request A a chance to start and block on the delayed first
    // runner.run call before firing request B.
    await new Promise((resolve) => setTimeout(resolve, 10));

    const putB = app.inject({
      method: "PUT",
      url: "/ports/port6",
      payload: { role: "CORPORATE", mode: "ACCESS", vlanIds: [41] },
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    releaseFirstRun();

    const [responseA, responseB] = await Promise.all([putA, putB]);

    expect(responseA.statusCode).toBe(200);
    expect(responseB.statusCode).toBe(200);

    const finalResponse = await app.inject({ method: "GET", url: "/ports" });
    const finalConfig = finalResponse.json();
    const byId = (id: string) =>
      finalConfig.ports.find((p: { portId: string }) => p.portId === id);

    expect(byId("port4")).toMatchObject({ role: "HOTSPOT", vlanIds: [21] });
    expect(byId("port2")).toMatchObject({ role: "SPARE", vlanIds: [] });
    expect(byId("port6")).toMatchObject({ role: "CORPORATE", vlanIds: [41] });
    expect(byId("port5")).toMatchObject({ role: "SPARE", vlanIds: [] });
  });
});
