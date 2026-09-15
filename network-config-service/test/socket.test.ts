import { describe, it, expect, afterEach } from "vitest";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { prepareSocketPath } from "../src/socket.js";

let dir: string;

afterEach(async () => {
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});

describe("prepareSocketPath", () => {
  it("creates the parent directory if it doesn't exist yet", async () => {
    dir = await fs.mkdtemp(path.join(tmpdir(), "ncs-socket-"));
    const socketPath = path.join(dir, "nested", "network-config.sock");

    await prepareSocketPath(socketPath);

    const stat = await fs.stat(path.dirname(socketPath));
    expect(stat.isDirectory()).toBe(true);
  });

  it("removes a stale socket file left over from a previous run", async () => {
    dir = await fs.mkdtemp(path.join(tmpdir(), "ncs-socket-"));
    const socketPath = path.join(dir, "network-config.sock");
    await fs.writeFile(socketPath, "stale");

    await prepareSocketPath(socketPath);

    await expect(fs.stat(socketPath)).rejects.toThrow();
  });

  it("does nothing (and does not throw) if no file exists yet at the socket path", async () => {
    dir = await fs.mkdtemp(path.join(tmpdir(), "ncs-socket-"));
    const socketPath = path.join(dir, "network-config.sock");

    await expect(prepareSocketPath(socketPath)).resolves.toBeUndefined();
  });
});
