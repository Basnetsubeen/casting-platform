# Network Reachability & Baseline Firewall Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `network-config-service` reachable from the Dockerized `backend` on real Linux Docker (not just Docker Desktop), ensure a real `nftables` baseline ruleset is in effect from first boot, and stop publishing Postgres on `0.0.0.0`.

**Architecture:** Replace the TCP `host.docker.internal` path between `backend` and `network-config-service` with a Unix domain socket bind-mounted into the backend container (works identically on Docker Desktop and native Linux Docker). Make `network-config-service` apply its persisted-or-default ruleset on every startup, not only on the first operator `PUT`. Drop Postgres's host port publish since nothing needs it.

**Tech Stack:** Fastify 5, Node 20, `undici` (Unix-socket-capable `fetch` dispatcher), Vitest, Docker Compose, Debian `live-build`, QEMU.

## Global Constraints

- No new TCP port is exposed anywhere for backend↔network-config-service traffic — this whole fix exists to remove that dependency, not relocate it.
- `network-config-service`'s default (no env var set) socket path is `/tmp/network-config-service/network-config.sock`, so local dev keeps working with zero configuration — no new entries needed in `.env`/`.env.example`.
- The appliance overrides this to `/run/network-config-service/network-config.sock` — only in the systemd unit and in `os-image/build.sh`'s generated compose file, never in the repo's own `docker-compose.yml`.
- Every new/changed piece of logic gets a real test exercising it — no `fetch`/transport mocking where a real ephemeral Unix socket can be used instead (this is explicitly weaker coverage the spec calls out replacing).
- Full os-image build + QEMU boot verification (`os-image/qemu-test.sh`) must actually pass before Task 7 is considered done — do not claim it works from code review alone.

---

## Task 1: network-config-service — Unix domain socket listener

**Files:**
- Create: `network-config-service/src/socket.ts`
- Test: `network-config-service/test/socket.test.ts`
- Modify: `network-config-service/src/index.ts`
- Modify: `network-config-service/deploy/network-config-service.service`
- Modify: `os-image/live-build-config/config/includes.chroot/etc/systemd/system/network-config-service.service` (tracked copy `os-image/build.sh` overwrites at build time from the file above — keep it in sync so the repo never shows stale content between builds)
- Modify: `network-config-service/README.md`

**Interfaces:**
- Produces: `prepareSocketPath(socketPath: string): Promise<void>` — creates the socket's parent directory and removes any stale socket file left at that path from a previous run/crash. Used by `index.ts`; Task 2 does not depend on it.

- [ ] **Step 1: Write the failing test for `prepareSocketPath`**

Create `network-config-service/test/socket.test.ts`:

```typescript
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd network-config-service && npx vitest run test/socket.test.ts`
Expected: FAIL — `Cannot find module '../src/socket.js'`

- [ ] **Step 3: Write `prepareSocketPath`**

Create `network-config-service/src/socket.ts`:

```typescript
import { promises as fs } from "node:fs";
import path from "node:path";

export async function prepareSocketPath(socketPath: string): Promise<void> {
  await fs.mkdir(path.dirname(socketPath), { recursive: true });
  await fs.unlink(socketPath).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd network-config-service && npx vitest run test/socket.test.ts`
Expected: PASS (3 tests)

> **Amendment (post Task-1-review):** the socket permissions below were changed from `0o666`
> to `0o600` after the task reviewer flagged that `0666` leaves the socket reachable by any local
> unprivileged process (`/run` and its subdirectories are typically world-traversable), not just
> the intended Docker bind-mount. `0600` is sufficient because both `network-config-service` and
> the `backend` container connect as root (no `USER` directive in `backend/Dockerfile`, no Docker
> user-namespace remapping). Confirmed with the user before amending. The design spec was updated
> to match.

- [ ] **Step 5: Rewrite `index.ts` to listen on the socket**

Replace the full contents of `network-config-service/src/index.ts`:

```typescript
import { promises as fs } from "node:fs";
import { buildApp } from "./app.js";
import { applyStartupPortsConfig } from "./startup.js";
import { prepareSocketPath } from "./socket.js";
import { SystemCommandRunner } from "./apply.js";
import { DEFAULT_ZONE_CONFIG } from "./types.js";

const socketPath =
  process.env.NETWORK_CONFIG_SOCKET_PATH ?? "/tmp/network-config-service/network-config.sock";

const paths = {
  networkdDir: process.env.NETWORKD_DIR ?? "/etc/systemd/network",
  nftablesConfPath: process.env.NFTABLES_CONF_PATH ?? "/etc/nftables.conf",
  portsConfigPath: process.env.PORTS_CONFIG_PATH ?? "/etc/network-config-service/ports.json",
};
const zones = DEFAULT_ZONE_CONFIG;
const runner = new SystemCommandRunner();

async function main(): Promise<void> {
  await applyStartupPortsConfig(paths, zones, runner);

  const app = buildApp({ paths, zones, runner });
  await prepareSocketPath(socketPath);
  await app.listen({ path: socketPath });
  await fs.chmod(socketPath, 0o600);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
```

Note: this imports `applyStartupPortsConfig` from `./startup.js`, which doesn't exist until Task 2. That's expected — Task 2 creates it immediately after this task, and the two are meant to land together before either is runnable end-to-end. `npm run build`'s type-check will fail until Task 2 lands; do not run `npm run build` at the end of this task, only `npx vitest run test/socket.test.ts` (Step 4, already done) and the full suite check in Task 2's last step.

- [ ] **Step 6: Update the systemd unit for the socket path**

Replace the full contents of `network-config-service/deploy/network-config-service.service`:

```ini
[Unit]
Description=Hotel gateway network config service
After=network.target

[Service]
Type=simple
RuntimeDirectory=network-config-service
Environment=NETWORK_CONFIG_SOCKET_PATH=/run/network-config-service/network-config.sock
Environment=NETWORKD_DIR=/etc/systemd/network
Environment=NFTABLES_CONF_PATH=/etc/nftables.conf
Environment=PORTS_CONFIG_PATH=/etc/network-config-service/ports.json
ExecStart=/usr/bin/node /opt/network-config-service/dist/index.js
Restart=on-failure
RestartSec=2
User=root

[Install]
WantedBy=multi-user.target
```

Copy the identical content into
`os-image/live-build-config/config/includes.chroot/etc/systemd/system/network-config-service.service`
(this tracked copy is what `os-image/build.sh` overwrites from the file above at build time — keeping
both in sync avoids a stale, misleading version sitting in the repo between builds).

- [ ] **Step 7: Update the README's "Run locally" section**

In `network-config-service/README.md`, replace:

```markdown
Listens on `127.0.0.1:4200` by default. `GET /ports` and `PUT /ports/:portId` will fail on a
non-Linux dev machine once they try to call `nft`/`networkctl` — that's expected; the test
suite (`npm test`) covers the logic without touching the real system.
```

with:

```markdown
Listens on a Unix domain socket at `/tmp/network-config-service/network-config.sock` by default
(override with `NETWORK_CONFIG_SOCKET_PATH`). `GET /ports` and `PUT /ports/:portId` will fail on a
non-Linux dev machine once they try to call `nft`/`networkctl` — that's expected; the test
suite (`npm test`) covers the logic without touching the real system.

```bash
curl --unix-socket /tmp/network-config-service/network-config.sock http://localhost/health
```
```

- [ ] **Step 8: Commit**

```bash
git add network-config-service/src/socket.ts network-config-service/test/socket.test.ts \
  network-config-service/src/index.ts network-config-service/deploy/network-config-service.service \
  os-image/live-build-config/config/includes.chroot/etc/systemd/system/network-config-service.service \
  network-config-service/README.md
git commit -m "feat(network-config-service): listen on a Unix domain socket instead of TCP"
```

---

## Task 2: network-config-service — apply baseline firewall ruleset on startup

**Files:**
- Create: `network-config-service/src/startup.ts`
- Test: `network-config-service/test/startup.test.ts`

**Interfaces:**
- Consumes: `loadPortsConfig(configPath: string): Promise<PortsConfig>` from `./store.js`; `applyPortsConfig(config, zones, runner, paths): Promise<void>` and `type CommandRunner`/`type ApplyPaths` from `./apply.js`; `type ZoneConfig` from `./types.js`.
- Produces: `applyStartupPortsConfig(paths: ApplyPaths, zones: ZoneConfig, runner: CommandRunner): Promise<void>` — used by `index.ts` (Task 1, already wired) before `app.listen()`.

- [ ] **Step 1: Write the failing test**

Create `network-config-service/test/startup.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, readdir, readFile } from "node:fs/promises";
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

    await applyStartupPortsConfig(p, DEFAULT_ZONE_CONFIG, runner);

    const nftContent = await readFile(p.nftablesConfPath, "utf8");
    expect(nftContent).toContain("table inet hotelgw");
    const networkdFiles = await readdir(p.networkdDir);
    expect(networkdFiles).toContain("10-eth0.network");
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

    await applyStartupPortsConfig(p, DEFAULT_ZONE_CONFIG, runner);

    const networkdFiles = await readdir(p.networkdDir);
    expect(networkdFiles).toContain("20-vlan31.netdev");
    expect(networkdFiles).not.toContain("20-vlan30.netdev");
  });

  it("propagates a failure instead of silently starting with no ruleset applied", async () => {
    const runner: CommandRunner = {
      run: vi.fn().mockRejectedValue(new Error("syntax error in staged ruleset")),
    };
    const p = paths(dir);

    await expect(applyStartupPortsConfig(p, DEFAULT_ZONE_CONFIG, runner)).rejects.toThrow(
      /failed validation/,
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd network-config-service && npx vitest run test/startup.test.ts`
Expected: FAIL — `Cannot find module '../src/startup.js'`

> **Amendment (post Task-2 controller check):** `applyStartupPortsConfig` takes a fourth
> parameter `platform: NodeJS.Platform = process.platform` and returns `Promise<boolean>`. On any
> non-Linux platform it does nothing (no file access, no runner calls) and returns `false`;
> `index.ts` logs a one-line `console.warn` and still starts the server. Reason: the unconditional
> startup apply broke `npm run dev` on macOS with `EACCES ... /etc/nftables.conf.staged`, violating
> the "local dev works with zero configuration" constraint. On Linux behaviour is unchanged (apply
> failure still exits 1). The step 1/3 code below is the original version and predates this change.

- [ ] **Step 3: Write `applyStartupPortsConfig`**

Create `network-config-service/src/startup.ts`:

```typescript
import { loadPortsConfig } from "./store.js";
import { applyPortsConfig, type CommandRunner, type ApplyPaths } from "./apply.js";
import type { ZoneConfig } from "./types.js";

export async function applyStartupPortsConfig(
  paths: ApplyPaths,
  zones: ZoneConfig,
  runner: CommandRunner,
): Promise<void> {
  const config = await loadPortsConfig(paths.portsConfigPath);
  await applyPortsConfig(config, zones, runner, paths);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd network-config-service && npx vitest run test/startup.test.ts`
Expected: PASS (3 tests)

- [ ] **Step 5: Run the full network-config-service suite and build**

Run: `cd network-config-service && npm test && npm run build`
Expected: all tests pass (54 total: the existing 48 + 3 from Task 1 + 3 from this task), `tsc` exits 0 — this is the first point `index.ts` (which imports `./startup.js`) actually type-checks.

- [ ] **Step 6: Commit**

```bash
git add network-config-service/src/startup.ts network-config-service/test/startup.test.ts
git commit -m "feat(network-config-service): apply the persisted or default ruleset on every startup"
```

---

## Task 3: backend — Unix-socket-aware network-config-client

**Files:**
- Modify: `backend/package.json` (add `undici` dependency)
- Modify: `backend/src/network-config-client.ts`
- Modify: `backend/test/network-config-client.test.ts`

**Interfaces:**
- Produces: `fetchPorts(socketPath: string): Promise<UpstreamResponse>`, `putPort(socketPath: string, portId: string, update: unknown): Promise<UpstreamResponse>` — same names, same `UpstreamResponse` shape, first parameter's *meaning* changes from a base URL to a filesystem socket path. Consumed by `network-routes.ts` (Task 4).

- [ ] **Step 1: Add the `undici` dependency**

In `backend/package.json`, add to `"dependencies"` (alphabetical, matching the existing list):

```json
    "undici": "^7.16.0",
```

Run: `cd backend && npm install`
Expected: `undici` appears in `backend/node_modules/undici` and `backend/package-lock.json` is updated.

- [ ] **Step 2: Write the failing tests**

Replace the full contents of `backend/test/network-config-client.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fetchPorts, putPort } from "../src/network-config-client.js";

let dir: string;
let socketPath: string;
let server: Server;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "ncs-client-"));
  socketPath = path.join(dir, "network-config.sock");
});

afterEach(async () => {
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
    await listen((req, res) => {
      expect(req.url).toBe("/ports");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });

    const result = await fetchPorts(socketPath);

    expect(result).toEqual({ status: 200, body });
  });

  it("propagates a connection failure instead of swallowing it, when nothing is listening", async () => {
    server = createServer(() => {}); // never listens on socketPath

    await expect(fetchPorts(socketPath)).rejects.toThrow();
  });
});

describe("putPort", () => {
  it("sends the update to the right path and returns a 200 body verbatim", async () => {
    const update = { role: "CORPORATE", mode: "ACCESS", vlanIds: [50] };
    const responseBody = { ports: [] };
    let receivedBody = "";
    await listen((req, res) => {
      expect(req.method).toBe("PUT");
      expect(req.url).toBe("/ports/port4");
      expect(req.headers["content-type"]).toBe("application/json");
      req.on("data", (chunk) => (receivedBody += chunk));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(responseBody));
      });
    });

    const result = await putPort(socketPath, "port4", update);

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
    await listen((req, res) => {
      expect(req.url).toBe("/ports/port%204");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ports: [] }));
    });

    await putPort(socketPath, "port 4", { role: "SPARE", mode: "ACCESS", vlanIds: [] });
  });
});
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `cd backend && npx vitest run test/network-config-client.test.ts`
Expected: FAIL — current `fetchPorts`/`putPort` call `fetch(baseUrl + path)` against `socketPath` as if it were a URL, which throws (`Invalid URL`) rather than connecting to the test server.

- [ ] **Step 4: Rewrite `network-config-client.ts`**

Replace the full contents of `backend/src/network-config-client.ts`:

```typescript
import { Agent } from "undici";

export interface UpstreamResponse {
  status: number;
  body: unknown;
}

function dispatcherFor(socketPath: string): Agent {
  return new Agent({ connect: { socketPath } });
}

export async function fetchPorts(socketPath: string): Promise<UpstreamResponse> {
  const res = await fetch("http://localhost/ports", { dispatcher: dispatcherFor(socketPath) });
  const body = await res.json();
  return { status: res.status, body };
}

export async function putPort(
  socketPath: string,
  portId: string,
  update: unknown,
): Promise<UpstreamResponse> {
  const res = await fetch(`http://localhost/ports/${encodeURIComponent(portId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update),
    dispatcher: dispatcherFor(socketPath),
  });
  const body = await res.json();
  return { status: res.status, body };
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd backend && npx vitest run test/network-config-client.test.ts`
Expected: PASS (6 tests)

- [ ] **Step 6: Commit**

```bash
git add backend/package.json backend/package-lock.json backend/src/network-config-client.ts \
  backend/test/network-config-client.test.ts
git commit -m "feat(backend): talk to network-config-service over a Unix socket"
```

---

## Task 4: backend — wire the socket path through routes and startup

**Files:**
- Modify: `backend/src/network-routes.ts`
- Modify: `backend/src/index.ts:27-28,400`
- Modify: `backend/test/network-routes.test.ts`

**Interfaces:**
- Consumes: `fetchPorts`/`putPort` from `./network-config-client.js` (Task 3, unchanged names, socket-path argument).
- Produces: `registerNetworkRoutes(app: FastifyInstance, networkConfigSocketPath: string)` — same shape as before, parameter renamed to reflect its new meaning; no other module calls this besides `backend/src/index.ts`.

- [ ] **Step 1: Write the failing tests**

Replace the full contents of `backend/test/network-routes.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import sensible from "@fastify/sensible";
import jwt from "@fastify/jwt";
import { registerNetworkRoutes } from "../src/network-routes.js";

let dir: string;
let socketPath: string;
let server: Server | undefined;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "ncs-routes-"));
  socketPath = path.join(dir, "network-config.sock");
});

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

function buildTestApp() {
  const app = Fastify();
  app.register(sensible);
  app.register(jwt, { secret: "test-secret" });
  registerNetworkRoutes(app, socketPath);
  return app;
}

describe("network routes auth", () => {
  it("rejects GET /api/network/ports without a token", async () => {
    const app = buildTestApp();
    await app.ready();
    const res = await app.inject({ method: "GET", url: "/api/network/ports" });
    expect(res.statusCode).toBe(401);
  });

  it("rejects PUT /api/network/ports/:portId without a token", async () => {
    const app = buildTestApp();
    await app.ready();
    const res = await app.inject({
      method: "PUT",
      url: "/api/network/ports/port1",
      payload: {},
    });
    expect(res.statusCode).toBe(401);
  });

  it("rejects a token with a non-admin role", async () => {
    const app = buildTestApp();
    await app.ready();
    const token = app.jwt.sign({ sub: "guest", role: "guest" });

    const res = await app.inject({
      method: "GET",
      url: "/api/network/ports",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(403);
  });

  it("returns 502 when network-config-service isn't listening on the socket", async () => {
    const app = buildTestApp();
    await app.ready();
    const token = app.jwt.sign({ sub: "admin", role: "admin" });
    // socketPath's parent dir exists (mkdtemp) but nothing is listening on it.

    const res = await app.inject({
      method: "GET",
      url: "/api/network/ports",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(502);
  });

  it("allows a valid admin token through to a real network-config-service on the socket", async () => {
    server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ports: [] }));
    });
    await new Promise<void>((resolve) => server!.listen(socketPath, resolve));

    const app = buildTestApp();
    await app.ready();
    const token = app.jwt.sign({ sub: "admin", role: "admin" });

    const res = await app.inject({
      method: "GET",
      url: "/api/network/ports",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ports: [] });
  });
});
```

This drops the old test's `vi.spyOn(globalThis, "fetch")` 502 case in favor of a real absent-socket connection failure, and adds a real-socket 200 case — both exercise the actual `undici` dispatcher wiring end-to-end through `registerNetworkRoutes`, not a mocked transport.

- [ ] **Step 2: Run tests to verify the relevant ones fail**

Run: `cd backend && npx vitest run test/network-routes.test.ts`
Expected: the three auth-rejection tests still PASS (unaffected by the client transport); the 502 and 200 tests FAIL, because `registerNetworkRoutes(app, socketPath)` still calls `fetchPorts`/`putPort` with `networkConfigUrl` treated as a base URL (Task 3 already changed the client's behavior to expect a socket path, but `network-routes.ts` hasn't been updated to pass one through meaningfully — the parameter is still named/documented as a URL). Confirm the failure output shows a URL-parsing or wrong-status error, not a passing test.

- [ ] **Step 3: Rename the parameter in `network-routes.ts`**

In `backend/src/network-routes.ts`, change line 5:

```typescript
export function registerNetworkRoutes(app: FastifyInstance, networkConfigUrl: string) {
```

to:

```typescript
export function registerNetworkRoutes(app: FastifyInstance, networkConfigSocketPath: string) {
```

and update its two call sites in the same file (`fetchPorts(networkConfigUrl)` → `fetchPorts(networkConfigSocketPath)`, `putPort(networkConfigUrl, portId, req.body)` → `putPort(networkConfigSocketPath, portId, req.body)`). No other logic in this file changes — `fetchPorts`/`putPort` already do the right thing with a socket path since Task 3.

- [ ] **Step 4: Update `backend/src/index.ts`**

Change line 27-28:

```typescript
const networkConfigUrl =
  process.env.NETWORK_CONFIG_URL ?? "http://localhost:4200";
```

to:

```typescript
const networkConfigSocketPath =
  process.env.NETWORK_CONFIG_SOCKET_PATH ?? "/tmp/network-config-service/network-config.sock";
```

Change line 400:

```typescript
registerNetworkRoutes(app, networkConfigUrl);
```

to:

```typescript
registerNetworkRoutes(app, networkConfigSocketPath);
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd backend && npx vitest run test/network-routes.test.ts`
Expected: PASS (5 tests)

- [ ] **Step 6: Run the full backend suite**

Run: `cd backend && npm test`
Expected: all tests pass, including Task 3's `network-config-client.test.ts`.

- [ ] **Step 7: Commit**

```bash
git add backend/src/network-routes.ts backend/src/index.ts backend/test/network-routes.test.ts
git commit -m "feat(backend): thread the network-config-service socket path through routes and startup"
```

---

## Task 5: docker-compose.yml — socket bind-mount, drop Postgres's host port

**Files:**
- Modify: `docker-compose.yml`

- [ ] **Step 1: Edit the `db` service**

In `docker-compose.yml`, remove these two lines from `db`:

```yaml
    ports:
      - "5432:5432"
```

`db`'s block keeps its `image`, `restart`, `environment`, and `volumes` keys unchanged; `backend` continues reaching it via `db:5432` on the internal Compose network.

- [ ] **Step 2: Edit the `backend` service**

Replace:

```yaml
      NETWORK_CONFIG_URL: http://host.docker.internal:4200
    extra_hosts:
      - "host.docker.internal:host-gateway"
```

with:

```yaml
      NETWORK_CONFIG_SOCKET_PATH: /run/network-config-service/network-config.sock
    volumes:
      - ${NETWORK_CONFIG_SOCKET_DIR:-/tmp/network-config-service}:/run/network-config-service
```

`backend`'s in-container path is always `/run/network-config-service/network-config.sock`; only the
host-side bind-mount source varies (defaults to `/tmp/network-config-service`, matching
`network-config-service`'s own local-dev default from Task 1 — no `.env` changes needed for local
dev). `os-image/build.sh` overrides the host-side default to the real `/run/network-config-service`
for the appliance in Task 6.

- [ ] **Step 3: Validate the compose file parses**

Run: `docker compose config --quiet`
Expected: exits 0 with no output (confirms valid YAML/schema; this doesn't require Docker to be running any app, just installed).

- [ ] **Step 4: Manually verify end-to-end locally**

```bash
cd network-config-service && npm run dev &
cd .. && docker compose up --build -d backend
sleep 3
curl -sf http://localhost:4000/health
docker exec "$(docker compose ps -q backend)" sh -c 'ls -la /run/network-config-service'
```

Expected: `backend`'s `/health` returns `{"ok":true}`, and the `ls` shows the bind-mounted
`network-config.sock`. Then, from the CMS (`docker compose up -d cms`, open
`http://localhost:3000/config` → Network), confirm the port-role table loads real data — this is
the same manual check `docs/RUNNING_AND_TESTING.md` already documents, now proving it over the
socket instead of `host.docker.internal`. Stop the background `npm run dev` afterward.

- [ ] **Step 5: Commit**

```bash
git add docker-compose.yml
git commit -m "fix(docker-compose): reach network-config-service over a bind-mounted socket, stop publishing postgres"
```

---

## Task 6: os-image — appliance socket path, QEMU boot verification

**Files:**
- Modify: `os-image/build.sh`
- Modify: `os-image/qemu-test.sh`

- [ ] **Step 1: Override the socket bind-mount source for the appliance**

In `os-image/build.sh`, in the "Generating appliance docker-compose.yml" section, add one more
`sed -e` line to the existing pipe (after the four `image:` substitutions), so the block reads:

```bash
{
  echo 'version: "3.8"'
  sed \
    -e 's#build: \./backend#image: casting-platform/backend:appliance#' \
    -e 's#build: \./cms#image: casting-platform/cms:appliance#' \
    -e 's#build: \./tv-landing#image: casting-platform/tv-landing:appliance#' \
    -e 's#build: \./casting-proxy#image: casting-platform/casting-proxy:appliance#' \
    -e 's#\${NETWORK_CONFIG_SOCKET_DIR:-/tmp/network-config-service}#/run/network-config-service#' \
    "$REPO_ROOT/docker-compose.yml"
} > "$LB_DIR/config/includes.chroot/opt/casting-platform/docker-compose.yml"
```

This bakes the appliance's compose file to the real `/run/network-config-service` — matching where
`network-config-service.service` (Task 1) actually creates its socket via `RuntimeDirectory` — with
no environment variable indirection needed on the appliance itself.

- [ ] **Step 2: Update the QEMU health check to use the socket**

In `os-image/qemu-test.sh`, find the health-check loop currently running
`curl -sf localhost:4200/health` (around line 96) and change it to:

```bash
  NCS_HEALTH=$(ssh "${SSH_OPTS[@]}" root@localhost "curl -sf --unix-socket /run/network-config-service/network-config.sock http://localhost/health" 2>/dev/null || true)
```

Leave the surrounding retry loop, success/failure messages, and the failing-diagnostics block
(`ss -tlnp | grep 4200` → change to `ss -xlnp | grep network-config.sock`, since it's no longer a
TCP port) unchanged in structure.

- [ ] **Step 3: Add a baseline-ruleset-at-boot check**

Immediately after the existing "network-config-service is active and serving" check block (the one
ending with the `PASS: network-config-service active` / `FAIL` lines) and before the "Waiting for
app containers" section, insert:

```bash
echo "==> Checking a baseline nftables ruleset is applied before any operator configuration"
BASELINE_RULESET=$(ssh "${SSH_OPTS[@]}" root@localhost "nft list ruleset" 2>/dev/null || true)
if echo "$BASELINE_RULESET" | grep -q "table inet hotelgw"; then
  echo "PASS: baseline nftables ruleset (hotelgw) present at boot"
else
  echo "FAIL: no hotelgw nftables table found before any CMS interaction" >&2
  echo "$BASELINE_RULESET" >&2
  exit 1
fi
```

- [ ] **Step 4: Run the full build + boot verification**

```bash
ssh-keygen -t ed25519 -f /tmp/appliance-key -N "" -q -y > /dev/null 2>&1 || true
ssh-keygen -t ed25519 -f /tmp/appliance-key -N "" 2>/dev/null || true
cd "/Users/subinbasnet/Desktop/casting platform"
./os-image/build.sh --authorized-keys /tmp/appliance-key.pub --env-file .env.example
./os-image/qemu-test.sh /tmp/appliance-key
```

Expected: `==> ALL CHECKS PASSED` at the end, including the new baseline-ruleset check and the
socket-based health check. This is slow (60-90+ minutes) — do not skip it or infer success from the
script's contents alone; this is the same discipline the original os-image work used throughout
(rebuild and reboot to prove a fix, not just read the code).

If the SSH key already exists from a prior run, skip the `ssh-keygen` lines and reuse it.

- [ ] **Step 5: Mutation-test the baseline-ruleset check**

In a scratch copy of `network-config-service/src/index.ts`, comment out the
`await applyStartupPortsConfig(paths, zones, runner);` line, rebuild just that package
(`npm run build`), re-stage it into the image (re-run `os-image/build.sh` with the same flags), and
re-run `os-image/qemu-test.sh`. Confirm the new baseline-ruleset check now fails with
`FAIL: no hotelgw nftables table found before any CMS interaction` — proving the check actually
detects the regression it's meant to catch. Then restore the real `index.ts` (undo the comment,
rebuild, done — no need to re-run the full QEMU cycle again since Step 4 already proved the real
code passes).

- [ ] **Step 6: Commit**

```bash
git add os-image/build.sh os-image/qemu-test.sh
git commit -m "fix(os-image): reach network-config-service over its socket, verify baseline firewall at boot"
```

---

## Task 7: docs — update the running/testing runbook

**Files:**
- Modify: `docs/RUNNING_AND_TESTING.md`

- [ ] **Step 1: Update the architecture diagram and wiring description**

In `docs/RUNNING_AND_TESTING.md`, change the architecture diagram's `network-config-service` line
from:

```
│   network-config-service    │
│   (:4200, host-only)        │
```

to:

```
│   network-config-service    │
│   (Unix socket, host-only)  │
```

Replace the "Wiring it into the CMS locally" paragraph:

```markdown
The Docker Compose `backend` service already points at
`NETWORK_CONFIG_URL=http://host.docker.internal:4200` with the matching `extra_hosts` entry —
this works out of the box on Docker Desktop (macOS/Windows). Just start
`network-config-service` (above) alongside `docker compose up`, then open CMS → `/config` →
Network: you'll see the live 6-port table, backed by the real service.
```

with:

```markdown
The Docker Compose `backend` service reaches `network-config-service` over a Unix domain socket,
bind-mounted from the host into the container — this works identically whether you're on Docker
Desktop (macOS/Windows) or real Linux Docker, unlike the old `host.docker.internal` TCP path. Just
start `network-config-service` (above, listening at `/tmp/network-config-service/network-config.sock`
by default) alongside `docker compose up`, then open CMS → `/config` → Network: you'll see the live
6-port table, backed by the real service.
```

- [ ] **Step 2: Update the direct-curl example**

Replace:

```markdown
```bash
curl http://localhost:4200/health          # {"ok":true}
curl http://localhost:4200/ports           # the 6-port default config
```
```

with:

```markdown
```bash
curl --unix-socket /tmp/network-config-service/network-config.sock http://localhost/health
curl --unix-socket /tmp/network-config-service/network-config.sock http://localhost/ports
```
```

- [ ] **Step 3: Remove the now-fixed items from "Documented blockers"**

In the "Documented blockers before any real hardware/network deployment" section, remove finding
1 (network-config-service TCP/host.docker.internal reachability) and the firewall-baseline half of
finding 2 entirely — both are fixed by this plan. Keep a trimmed note about the still-open Postgres
sentence being resolved too, and retain the Docker-NAT-vs-nftables open item verbatim (still
unresolved — this plan's Non-goals deliberately left it alone):

```markdown
### Known limitation: Docker port-publishing vs. nftables VLAN isolation

Docker's own NAT/forwarding rules for published container ports (`backend:4000`, `cms:3000`,
`tv-landing:5173`, `casting-proxy:4100`) run at a different point in the kernel's packet path than
the `nftables` `forward`/`input` chains `network-config-service` generates, and can bypass them.
Whether this undermines VLAN isolation for those ports even after an operator configures the
appliance is unresolved and needs its own design pass — see
`docs/superpowers/specs/2026-09-07-network-config-reachability-and-baseline-firewall-design.md`'s
Open Items.
```

- [ ] **Step 4: Commit**

```bash
git add docs/RUNNING_AND_TESTING.md
git commit -m "docs: update runbook for the Unix-socket network-config-service wiring"
```

---

## Self-review notes

- **Spec coverage:** Unix socket (Tasks 1, 3, 4, 5, 6) ✓; baseline firewall apply-on-startup (Task
  2, verified live in Task 6) ✓; Postgres port removal (Task 5) ✓; testing approach — real sockets
  over mocked `fetch` (Tasks 3, 4) ✓; QEMU verification of both fixes together (Task 6) ✓; docs
  updated, deferred Docker-NAT item carried forward, not silently dropped (Task 7) ✓.
- **Placeholder scan:** none found — every step has complete, copy-pasteable code or an exact
  command with expected output.
- **Type consistency:** `applyStartupPortsConfig(paths: ApplyPaths, zones: ZoneConfig, runner: CommandRunner)` (Task 2) matches its only call site in `index.ts` (Task 1) exactly; `registerNetworkRoutes(app, networkConfigSocketPath)` (Task 4) matches its only call site in `backend/src/index.ts` (Task 4) exactly; `fetchPorts`/`putPort`'s new socket-path-first-argument signature (Task 3) matches how `network-routes.ts` calls them (Task 4) exactly.

---

## Execution deviations (recorded after implementation)

Each was confirmed with the user or forced by evidence from real execution; none were made silently.

- **Task 1:** socket mode `0600` instead of `0666` (reviewer finding; user-approved).
- **Task 2 follow-up:** startup-apply is skipped on non-Linux, otherwise `npm run dev` exits with
  `EACCES` on `/etc/nftables.conf.staged` on a dev Mac (user-approved).
- **Task 3:** one undici `Agent` cached per socket path instead of one per call, plus an exported
  `closeNetworkConfigAgents()` for tests; `engines.node` raised to `>=20.18.1` to match undici 7
  (reviewer finding; user-approved).
- **Task 5:** the planned local `docker compose up` end-to-end could not work on macOS — Docker
  Desktop cannot connect to a host-created Unix socket through a bind mount (`ECONNREFUSED`,
  verified). Decision (user): document it and verify on Linux instead.
- **New Task 5b (not in the original plan):** the baseline ruleset applied at every boot would have
  locked out SSH and dropped Docker bridge traffic. Added WAN `tcp/22` and `docker0`/`br-*` forward
  accepts (validated with real `nft` on Debian 12), and `RuntimeDirectoryPreserve=yes`. The proper
  per-VLAN published-port rules stay an open item (user-approved scope).
- **Task 6 (QEMU verification), findings that changed the work:** `systemd-networkd` was never
  enabled (new hook `0015-enable-networkd`); NICs were `ens3` (added `net.ifnames=0
  biosdevname=0`); the backend's HTTP login route cannot be used for the backend->daemon check
  because the appliance never applies the Prisma schema (the backend crashes on a missing table), so
  the check calls the real client code inside the backend container instead; added a Docker-disk
  preflight to `build.sh`. Mutation testing by a second full rebuild was replaced by: the earlier
  image (without the networkd hook) demonstrably had no `hotelgw` tables, and the delete-baseline +
  restart check proves apply-on-startup directly.
- **Local environment only (not in the repo):** this Mac has no Rosetta, so QEMU ran in an arm64
  Linux container behind a `qemu-system-x86_64` wrapper, and `PATH` had to prefer native `ssh`.
