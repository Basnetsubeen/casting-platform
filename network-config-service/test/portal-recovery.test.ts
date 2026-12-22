import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { portalReady, probePortal } from "../src/gateway.js";

const subnet = "10.10.20.0/24";
afterEach(() => { vi.useRealTimers(); });

it("lets a cold portal finish starting before retrying the whole transaction", async () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  const probe = vi.fn(async () => performance.now() >= 45_000);
  const ready = portalReady(subnet, probe);
  await vi.advanceTimersByTimeAsync(50_000);
  await ready;
  expect(probe.mock.calls.length).toBeLessThan(30);
});

it("times out instead of accepting a missing policy", async () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  const failed = expect(portalReady(subnet, async () => false)).rejects.toThrow("guest policy");
  await vi.advanceTimersByTimeAsync(90_100);
  await failed;
});

it("requires a successful reply for the right subnet and bounds stalled responses", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gw-"));
  const socket = join(dir, "p.sock");
  let code = 200;
  const server = createServer((_req, res) => {
    if (!code) return;
    res.writeHead(code).end(JSON.stringify({ ready: true, subnet }));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socket, resolve);
    });
    expect(await probePortal(subnet, socket, 1000)).toBe(true);
    expect(await probePortal("10.10.30.0/24", socket, 1000)).toBe(false);
    code = 503;
    expect(await probePortal(subnet, socket, 1000)).toBe(false);
    code = 0;
    expect(await probePortal(subnet, socket, 100)).toBe(false);
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
