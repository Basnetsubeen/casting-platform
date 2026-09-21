import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fetchPorts, putPort, closeNetworkConfigAgents } from "../src/network-config-client.js";

let dir: string;
let socketPath: string;
let server: Server;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "ncs-client-"));
  socketPath = path.join(dir, "network-config.sock");
});

afterEach(async () => {
  await closeNetworkConfigAgents();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

function listen(handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void) {
  server = createServer(handler);
  return new Promise<void>((resolve) => server.listen(socketPath, resolve));
}

describe("fetchPorts", () => {
  it("returns the upstream status and JSON body on success", async () => {
    const body = { ports: [{ portId: "port1", interfaceName: "eth0", role: "WAN", mode: "ACCESS", vlanIds: [] }] };
    let seenUrl: string | undefined;
    await listen((req, res) => {
      seenUrl = req.url;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });

    const result = await fetchPorts(socketPath);

    expect(seenUrl).toBe("/ports");
    expect(result).toEqual({ status: 200, body });
  });

  it("reuses pooled connections across consecutive calls to the same socket", async () => {
    let requests = 0;
    let connections = 0;
    await listen((_req, res) => {
      requests += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ports: [] }));
    });
    server.on("connection", () => {
      connections += 1;
    });

    const calls = 5;
    for (let i = 0; i < calls; i += 1) {
      const result = await fetchPorts(socketPath);
      expect(result.status).toBe(200);
    }

    expect(requests).toBe(calls);
    // A fresh Agent per call would open one connection per call. Back-to-back calls can race
    // undici's socket release (one extra connection), so assert "fewer than calls", not "exactly 1".
    expect(connections).toBeLessThan(calls);
  });

  it("propagates a connection failure instead of swallowing it, when nothing is listening", async () => {
    server = createServer(() => {}); // never listens on socketPath

    // undici surfaces a connect failure as TypeError("fetch failed") whose cause carries the errno.
    await expect(fetchPorts(socketPath)).rejects.toMatchObject({
      message: "fetch failed",
      cause: { code: "ENOENT", syscall: "connect" },
    });
  });
});

describe("putPort", () => {
  it("sends the update to the right path and returns a 200 body verbatim", async () => {
    const update = { role: "CORPORATE", mode: "ACCESS", vlanIds: [50] };
    const responseBody = { ports: [] };
    let receivedBody = "";
    let seenMethod: string | undefined;
    let seenUrl: string | undefined;
    let seenContentType: string | undefined;
    await listen((req, res) => {
      seenMethod = req.method;
      seenUrl = req.url;
      seenContentType = req.headers["content-type"];
      req.on("data", (chunk) => (receivedBody += chunk));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(responseBody));
      });
    });

    const result = await putPort(socketPath, "port4", update);

    expect(seenMethod).toBe("PUT");
    expect(seenUrl).toBe("/ports/port4");
    expect(seenContentType).toBe("application/json");
    expect(result).toEqual({ status: 200, body: responseBody });
    expect(JSON.parse(receivedBody)).toEqual(update);
  });

  it("passes through a 400 validation error verbatim", async () => {
    const errorBody = { statusCode: 400, error: "Bad Request", message: "VLAN ID 20 is assigned to more than one port" };
    await listen((req, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify(errorBody));
    });

    const result = await putPort(socketPath, "port5", { role: "CORPORATE", mode: "ACCESS", vlanIds: [20] });

    expect(result).toEqual({ status: 400, body: errorBody });
  });

  it("passes through a 404 for an unknown portId verbatim", async () => {
    const errorBody = { statusCode: 404, error: "Not Found", message: "Unknown portId: port9" };
    await listen((req, res) => {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify(errorBody));
    });

    const result = await putPort(socketPath, "port9", { role: "SPARE", mode: "ACCESS", vlanIds: [] });

    expect(result).toEqual({ status: 404, body: errorBody });
  });

  it("URL-encodes the portId", async () => {
    let seenUrl: string | undefined;
    await listen((req, res) => {
      seenUrl = req.url;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ports: [] }));
    });

    await putPort(socketPath, "port 4", { role: "SPARE", mode: "ACCESS", vlanIds: [] });

    expect(seenUrl).toBe("/ports/port%204");
  });
});
