# Network Config Service Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `network-config-service`, a standalone Node/TypeScript daemon that stores a
6-port role/VLAN configuration for the hotel gateway appliance, validates it, generates the
`systemd-networkd` and `nftables` config that implements it, and applies it via a local HTTP
API — the foundation the CMS admin UI and OS image (later plans) build on.

**Architecture:** A Fastify service with pure, unit-testable generator functions
(`PortsConfig` → networkd file contents / nftables ruleset text) separated from a thin
"apply" orchestration layer that shells out to `nft`/`networkctl` through an injectable
`CommandRunner`. This keeps the entire test suite runnable on a normal dev machine — no real
6-NIC hardware, root access, or live network stack required.

**Tech Stack:** Node.js 20+, TypeScript (ESM/NodeNext, matching `backend`), Fastify 5,
`@fastify/sensible`, Zod, Vitest (new to this repo — no test runner exists yet in
`backend`/`casting-proxy`).

## Global Constraints

- Follow the existing repo's package conventions exactly (see `backend/package.json`,
  `backend/tsconfig.json`): `"type": "module"`, `target: ES2022`, `module`/`moduleResolution:
  NodeNext`, `strict: true`.
- No test may require root privileges, real network interfaces, or a real `nft`/`networkctl`
  binary. All system calls go through the injectable `CommandRunner`; all filesystem paths used
  in tests are temp directories, never real system paths like `/etc/nftables.conf`.
- New package lives at `network-config-service/` at the repo root, sibling to `backend`, `cms`,
  `tv-landing`, `casting-proxy`.
- Every VLAN ID must be assigned to at most one port — this is the single invariant that keeps
  zones (Guest/TV/Corporate) from overlapping.
- Commit after every task.

---

### Task 1: Project scaffold + health check

**Files:**
- Create: `network-config-service/package.json`
- Create: `network-config-service/tsconfig.json`
- Create: `network-config-service/vitest.config.ts`
- Create: `network-config-service/.gitignore`
- Create: `network-config-service/src/app.ts`
- Create: `network-config-service/src/index.ts`
- Test: `network-config-service/test/app.test.ts`

**Interfaces:**
- Produces: `buildApp(): FastifyInstance` (no options yet — extended in Task 7)

- [ ] **Step 1: Create the package files**

`network-config-service/package.json`:
```json
{
  "name": "network-config-service",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": {
    "node": ">=20.0.0"
  },
  "scripts": {
    "dev": "tsx watch src/index.ts",
    "build": "tsc -p tsconfig.json",
    "start": "node dist/index.js",
    "test": "vitest run"
  },
  "dependencies": {
    "@fastify/sensible": "^6.0.3",
    "fastify": "^5.0.0",
    "zod": "^3.23.8"
  },
  "devDependencies": {
    "@types/node": "^22.7.5",
    "tsx": "^4.19.1",
    "typescript": "^5.6.2",
    "vitest": "^2.1.2"
  }
}
```

`network-config-service/tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "outDir": "dist",
    "rootDir": "src",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true
  },
  "include": ["src"]
}
```

`network-config-service/vitest.config.ts`:
```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
});
```

`network-config-service/.gitignore`:
```
node_modules
dist
```

- [ ] **Step 2: Install dependencies**

Run: `cd network-config-service && npm install`
Expected: `node_modules` created, no errors.

- [ ] **Step 3: Write the failing test**

`network-config-service/test/app.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { buildApp } from "../src/app.js";

describe("GET /health", () => {
  it("returns ok: true", async () => {
    const app = buildApp();
    const response = await app.inject({ method: "GET", url: "/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
  });
});
```

- [ ] **Step 4: Run test to verify it fails**

Run: `cd network-config-service && npx vitest run test/app.test.ts`
Expected: FAIL — `Cannot find module '../src/app.js'` (file doesn't exist yet).

- [ ] **Step 5: Implement the minimal app**

`network-config-service/src/app.ts`:
```ts
import Fastify, { type FastifyInstance } from "fastify";
import sensible from "@fastify/sensible";

export function buildApp(): FastifyInstance {
  const app = Fastify({ logger: true });
  app.register(sensible);

  app.get("/health", async () => ({ ok: true }));

  return app;
}
```

`network-config-service/src/index.ts`:
```ts
import { buildApp } from "./app.js";

const port = Number(process.env.NETWORK_CONFIG_PORT ?? 4200);
const host = process.env.NETWORK_CONFIG_HOST ?? "127.0.0.1";

const app = buildApp();

app.listen({ port, host }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
```

- [ ] **Step 6: Run test to verify it passes**

Run: `cd network-config-service && npx vitest run test/app.test.ts`
Expected: PASS (1 test).

- [ ] **Step 7: Commit**

```bash
cd network-config-service && git add -A
git commit -m "feat(network-config-service): scaffold Fastify service with health check"
```

---

### Task 2: Port config types and validation

**Files:**
- Create: `network-config-service/src/types.ts`
- Create: `network-config-service/src/validate.ts`
- Test: `network-config-service/test/validate.test.ts`

**Interfaces:**
- Consumes: nothing new
- Produces:
  - `type PortRole = "WAN" | "HOTSPOT" | "VLAN_TRUNK" | "CORPORATE" | "SPARE"`
  - `type PortMode = "ACCESS" | "TRUNK"`
  - `interface PortConfig { portId: string; interfaceName: string; role: PortRole; mode: PortMode; vlanIds: number[] }`
  - `interface PortsConfig { ports: PortConfig[] }`
  - `interface ZoneConfig { guestSubnet: string; tvSubnetOctetPrefix: string; corporateSubnet: string; gatewayOpsIp: string }`
  - `PHYSICAL_PORTS: { portId: string; interfaceName: string }[]` (6 entries, port1/eth0 .. port6/eth5)
  - `DEFAULT_ZONE_CONFIG: ZoneConfig`
  - `defaultPortsConfig(): PortsConfig`
  - `class PortsConfigValidationError extends Error { issues: string[] }`
  - `validatePortsConfig(config: PortsConfig): void` — throws `PortsConfigValidationError` if invalid

- [ ] **Step 1: Write the failing tests**

`network-config-service/test/validate.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { defaultPortsConfig } from "../src/types.js";
import { validatePortsConfig, PortsConfigValidationError } from "../src/validate.js";
import type { PortsConfig } from "../src/types.js";

describe("validatePortsConfig", () => {
  it("accepts the default config", () => {
    expect(() => validatePortsConfig(defaultPortsConfig())).not.toThrow();
  });

  it("rejects a config with zero WAN ports", () => {
    const config = defaultPortsConfig();
    config.ports[0] = { ...config.ports[0], role: "SPARE", mode: "ACCESS", vlanIds: [] };
    expect(() => validatePortsConfig(config)).toThrow(PortsConfigValidationError);
  });

  it("rejects a config with two WAN ports", () => {
    const config = defaultPortsConfig();
    config.ports[3] = { ...config.ports[3], role: "WAN", mode: "ACCESS", vlanIds: [] };
    expect(() => validatePortsConfig(config)).toThrow(/exactly 1 port with role WAN/);
  });

  it("rejects an ACCESS-mode HOTSPOT port with zero VLAN IDs", () => {
    const config = defaultPortsConfig();
    const hotspot = config.ports.find((p) => p.role === "HOTSPOT")!;
    hotspot.vlanIds = [];
    expect(() => validatePortsConfig(config)).toThrow(/requires between 1 and 1 VLAN/);
  });

  it("rejects a VLAN_TRUNK port in ACCESS mode", () => {
    const config = defaultPortsConfig();
    const trunk = config.ports.find((p) => p.role === "VLAN_TRUNK")!;
    trunk.mode = "ACCESS";
    expect(() => validatePortsConfig(config)).toThrow(/requires mode TRUNK/);
  });

  it("rejects the same VLAN ID assigned to two different ports", () => {
    const config = defaultPortsConfig();
    const hotspot = config.ports.find((p) => p.role === "HOTSPOT")!;
    const corporate = config.ports.find((p) => p.role === "CORPORATE")!;
    corporate.vlanIds = [...hotspot.vlanIds];
    expect(() => validatePortsConfig(config)).toThrow(/assigned to more than one port/);
  });

  it("rejects duplicate VLAN IDs within the same port", () => {
    const config = defaultPortsConfig();
    const trunk = config.ports.find((p) => p.role === "VLAN_TRUNK")!;
    trunk.vlanIds = [30, 30];
    expect(() => validatePortsConfig(config)).toThrow(/duplicate VLAN IDs within the same port/);
  });

  it("rejects a config that does not have exactly 6 ports", () => {
    const config: PortsConfig = { ports: defaultPortsConfig().ports.slice(0, 5) };
    expect(() => validatePortsConfig(config)).toThrow(/exactly 6 ports/);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd network-config-service && npx vitest run test/validate.test.ts`
Expected: FAIL — `Cannot find module '../src/types.js'`.

- [ ] **Step 3: Implement types**

`network-config-service/src/types.ts`:
```ts
export const PORT_ROLES = ["WAN", "HOTSPOT", "VLAN_TRUNK", "CORPORATE", "SPARE"] as const;
export type PortRole = (typeof PORT_ROLES)[number];

export const PORT_MODES = ["ACCESS", "TRUNK"] as const;
export type PortMode = (typeof PORT_MODES)[number];

export interface PortConfig {
  portId: string;
  interfaceName: string;
  role: PortRole;
  mode: PortMode;
  vlanIds: number[];
}

export interface PortsConfig {
  ports: PortConfig[];
}

export interface ZoneConfig {
  guestSubnet: string;
  tvSubnetOctetPrefix: string;
  corporateSubnet: string;
  gatewayOpsIp: string;
}

export const PHYSICAL_PORTS: { portId: string; interfaceName: string }[] = [
  { portId: "port1", interfaceName: "eth0" },
  { portId: "port2", interfaceName: "eth1" },
  { portId: "port3", interfaceName: "eth2" },
  { portId: "port4", interfaceName: "eth3" },
  { portId: "port5", interfaceName: "eth4" },
  { portId: "port6", interfaceName: "eth5" },
];

export const DEFAULT_ZONE_CONFIG: ZoneConfig = {
  guestSubnet: "10.10.20.0/24",
  tvSubnetOctetPrefix: "10.10",
  corporateSubnet: "10.10.40.0/24",
  gatewayOpsIp: "10.10.40.10",
};

export function defaultPortsConfig(): PortsConfig {
  return {
    ports: [
      { portId: "port1", interfaceName: "eth0", role: "WAN", mode: "ACCESS", vlanIds: [] },
      { portId: "port2", interfaceName: "eth1", role: "HOTSPOT", mode: "ACCESS", vlanIds: [20] },
      { portId: "port3", interfaceName: "eth2", role: "VLAN_TRUNK", mode: "TRUNK", vlanIds: [30] },
      { portId: "port4", interfaceName: "eth3", role: "SPARE", mode: "ACCESS", vlanIds: [] },
      { portId: "port5", interfaceName: "eth4", role: "CORPORATE", mode: "ACCESS", vlanIds: [40] },
      { portId: "port6", interfaceName: "eth5", role: "SPARE", mode: "ACCESS", vlanIds: [] },
    ],
  };
}
```

- [ ] **Step 4: Implement validation**

`network-config-service/src/validate.ts`:
```ts
import type { PortConfig, PortsConfig } from "./types.js";

export class PortsConfigValidationError extends Error {
  public readonly issues: string[];

  constructor(issues: string[]) {
    super(`Invalid ports config: ${issues.join("; ")}`);
    this.name = "PortsConfigValidationError";
    this.issues = issues;
  }
}

const EXPECTED_MODE: Record<PortConfig["role"], PortConfig["mode"]> = {
  WAN: "ACCESS",
  HOTSPOT: "ACCESS",
  CORPORATE: "ACCESS",
  SPARE: "ACCESS",
  VLAN_TRUNK: "TRUNK",
};

function expectedVlanCount(role: PortConfig["role"]): { min: number; max: number } {
  switch (role) {
    case "WAN":
    case "SPARE":
      return { min: 0, max: 0 };
    case "HOTSPOT":
    case "CORPORATE":
      return { min: 1, max: 1 };
    case "VLAN_TRUNK":
      return { min: 1, max: Infinity };
  }
}

export function validatePortsConfig(config: PortsConfig): void {
  const issues: string[] = [];

  if (config.ports.length !== 6) {
    issues.push(`expected exactly 6 ports, got ${config.ports.length}`);
  }

  const seenPortIds = new Set<string>();
  const seenInterfaces = new Set<string>();
  const seenVlanIds = new Set<number>();
  let wanCount = 0;

  for (const port of config.ports) {
    if (seenPortIds.has(port.portId)) issues.push(`duplicate portId: ${port.portId}`);
    seenPortIds.add(port.portId);

    if (seenInterfaces.has(port.interfaceName)) {
      issues.push(`duplicate interfaceName: ${port.interfaceName}`);
    }
    seenInterfaces.add(port.interfaceName);

    if (port.role === "WAN") wanCount++;

    const expectedMode = EXPECTED_MODE[port.role];
    if (port.mode !== expectedMode) {
      issues.push(
        `${port.portId}: role ${port.role} requires mode ${expectedMode}, got ${port.mode}`,
      );
    }

    const { min, max } = expectedVlanCount(port.role);
    if (port.vlanIds.length < min || port.vlanIds.length > max) {
      issues.push(
        `${port.portId}: role ${port.role} requires between ${min} and ${
          max === Infinity ? "unlimited" : max
        } VLAN ID(s), got ${port.vlanIds.length}`,
      );
    }

    const uniqueOwnVlans = new Set(port.vlanIds);
    if (uniqueOwnVlans.size !== port.vlanIds.length) {
      issues.push(`${port.portId}: duplicate VLAN IDs within the same port`);
    }

    for (const vlanId of port.vlanIds) {
      if (seenVlanIds.has(vlanId)) {
        issues.push(`VLAN ID ${vlanId} is assigned to more than one port`);
      }
      seenVlanIds.add(vlanId);
    }
  }

  if (wanCount !== 1) {
    issues.push(`expected exactly 1 port with role WAN, got ${wanCount}`);
  }

  if (issues.length > 0) {
    throw new PortsConfigValidationError(issues);
  }
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd network-config-service && npx vitest run test/validate.test.ts`
Expected: PASS (8 tests).

- [ ] **Step 6: Commit**

```bash
cd network-config-service && git add -A
git commit -m "feat(network-config-service): add port config types and validation"
```

---

### Task 3: Config store (load/save)

**Files:**
- Create: `network-config-service/src/store.ts`
- Test: `network-config-service/test/store.test.ts`

**Interfaces:**
- Consumes: `PortsConfig`, `defaultPortsConfig()` from `./types.js` (Task 2)
- Produces:
  - `loadPortsConfig(configPath: string): Promise<PortsConfig>` — returns `defaultPortsConfig()` if the file doesn't exist yet
  - `savePortsConfig(config: PortsConfig, configPath: string): Promise<void>`

- [ ] **Step 1: Write the failing tests**

`network-config-service/test/store.test.ts`:
```ts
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd network-config-service && npx vitest run test/store.test.ts`
Expected: FAIL — `Cannot find module '../src/store.js'`.

- [ ] **Step 3: Implement the store**

`network-config-service/src/store.ts`:
```ts
import { promises as fs } from "node:fs";
import path from "node:path";
import { defaultPortsConfig, type PortsConfig } from "./types.js";

export async function loadPortsConfig(configPath: string): Promise<PortsConfig> {
  try {
    const raw = await fs.readFile(configPath, "utf8");
    return JSON.parse(raw) as PortsConfig;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return defaultPortsConfig();
    }
    throw error;
  }
}

export async function savePortsConfig(
  config: PortsConfig,
  configPath: string,
): Promise<void> {
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  await fs.writeFile(configPath, JSON.stringify(config, null, 2), "utf8");
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd network-config-service && npx vitest run test/store.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
cd network-config-service && git add -A
git commit -m "feat(network-config-service): add ports config file store"
```

---

### Task 4: systemd-networkd file generator

**Files:**
- Create: `network-config-service/src/generators/networkd.ts`
- Test: `network-config-service/test/generators/networkd.test.ts`

**Interfaces:**
- Consumes: `PortsConfig`, `ZoneConfig`, `DEFAULT_ZONE_CONFIG`, `defaultPortsConfig()` from `../types.js` (Task 2)
- Produces:
  - `interface NetworkdFile { filename: string; content: string }`
  - `generateNetworkdFiles(config: PortsConfig, zones: ZoneConfig): NetworkdFile[]`

- [ ] **Step 1: Write the failing tests**

`network-config-service/test/generators/networkd.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { generateNetworkdFiles } from "../../src/generators/networkd.js";
import { defaultPortsConfig, DEFAULT_ZONE_CONFIG } from "../../src/types.js";

describe("generateNetworkdFiles", () => {
  it("gives the WAN port a DHCP .network file", () => {
    const files = generateNetworkdFiles(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    const wanFile = files.find((f) => f.filename === "10-eth0.network");
    expect(wanFile).toBeDefined();
    expect(wanFile!.content).toContain("Name=eth0");
    expect(wanFile!.content).toContain("DHCP=yes");
  });

  it("gives an ACCESS port (HOTSPOT) a static address in its zone subnet", () => {
    const files = generateNetworkdFiles(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    const hotspotFile = files.find((f) => f.filename === "10-eth1.network");
    expect(hotspotFile).toBeDefined();
    expect(hotspotFile!.content).toContain("Address=10.10.20.1/24");
  });

  it("creates a VLAN netdev + network pair for each VLAN on a TRUNK port", () => {
    const config = defaultPortsConfig();
    const trunk = config.ports.find((p) => p.role === "VLAN_TRUNK")!;
    trunk.vlanIds = [30, 31];

    const files = generateNetworkdFiles(config, DEFAULT_ZONE_CONFIG);

    const netdev30 = files.find((f) => f.filename === "20-vlan30.netdev");
    expect(netdev30!.content).toContain("Kind=vlan");
    expect(netdev30!.content).toContain("Id=30");

    const network30 = files.find((f) => f.filename === "20-vlan30.network");
    expect(network30!.content).toContain("Address=10.10.30.1/24");

    const netdev31 = files.find((f) => f.filename === "20-vlan31.netdev");
    expect(netdev31!.content).toContain("Id=31");

    const network31 = files.find((f) => f.filename === "20-vlan31.network");
    expect(network31!.content).toContain("Address=10.10.31.1/24");

    const trunkParentFile = files.find((f) => f.filename === "10-eth2.network");
    expect(trunkParentFile!.content).toContain("VLAN=vlan30");
    expect(trunkParentFile!.content).toContain("VLAN=vlan31");
  });

  it("brings up a SPARE port with no address", () => {
    const files = generateNetworkdFiles(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    const spareFile = files.find((f) => f.filename === "10-eth3.network");
    expect(spareFile).toBeDefined();
    expect(spareFile!.content).not.toContain("Address=");
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd network-config-service && npx vitest run test/generators/networkd.test.ts`
Expected: FAIL — `Cannot find module '../../src/generators/networkd.js'`.

- [ ] **Step 3: Implement the generator**

`network-config-service/src/generators/networkd.ts`:
```ts
import type { PortConfig, PortsConfig, ZoneConfig } from "../types.js";

export interface NetworkdFile {
  filename: string;
  content: string;
}

function firstHostAddress(subnetCidr: string): string {
  const [network, prefix] = subnetCidr.split("/");
  const octets = network.split(".");
  octets[3] = "1";
  return `${octets.join(".")}/${prefix}`;
}

function tvSubnetForVlan(zones: ZoneConfig, vlanId: number): string {
  return `${zones.tvSubnetOctetPrefix}.${vlanId}.0/24`;
}

function accessPortNetworkFile(port: PortConfig, zones: ZoneConfig): NetworkdFile {
  const lines = ["[Match]", `Name=${port.interfaceName}`, "", "[Network]"];

  if (port.role === "WAN") {
    lines.push("DHCP=yes");
  } else if (port.role === "SPARE") {
    lines.push("# Spare port: link brought up, no address until a role is chosen");
    lines.push("LinkLocalAddressing=no");
  } else {
    const subnet = port.role === "HOTSPOT" ? zones.guestSubnet : zones.corporateSubnet;
    lines.push(`Address=${firstHostAddress(subnet)}`);
  }

  lines.push("");
  return { filename: `10-${port.interfaceName}.network`, content: lines.join("\n") };
}

function trunkPortFiles(port: PortConfig, zones: ZoneConfig): NetworkdFile[] {
  const files: NetworkdFile[] = [];
  const vlanNames = port.vlanIds.map((id) => `vlan${id}`);

  files.push({
    filename: `10-${port.interfaceName}.network`,
    content: [
      "[Match]",
      `Name=${port.interfaceName}`,
      "",
      "[Network]",
      ...vlanNames.map((name) => `VLAN=${name}`),
      "",
    ].join("\n"),
  });

  for (const vlanId of port.vlanIds) {
    const name = `vlan${vlanId}`;
    files.push({
      filename: `20-${name}.netdev`,
      content: ["[NetDev]", `Name=${name}`, "Kind=vlan", "", "[VLAN]", `Id=${vlanId}`, ""].join(
        "\n",
      ),
    });
    files.push({
      filename: `20-${name}.network`,
      content: [
        "[Match]",
        `Name=${name}`,
        "",
        "[Network]",
        `Address=${firstHostAddress(tvSubnetForVlan(zones, vlanId))}`,
        "",
      ].join("\n"),
    });
  }

  return files;
}

export function generateNetworkdFiles(
  config: PortsConfig,
  zones: ZoneConfig,
): NetworkdFile[] {
  const files: NetworkdFile[] = [];

  for (const port of config.ports) {
    if (port.role === "VLAN_TRUNK") {
      files.push(...trunkPortFiles(port, zones));
    } else {
      files.push(accessPortNetworkFile(port, zones));
    }
  }

  return files;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd network-config-service && npx vitest run test/generators/networkd.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
cd network-config-service && git add -A
git commit -m "feat(network-config-service): generate systemd-networkd files from port config"
```

---

### Task 5: nftables ruleset generator

**Files:**
- Create: `network-config-service/src/generators/nftables.ts`
- Test: `network-config-service/test/generators/nftables.test.ts`

**Interfaces:**
- Consumes: `PortsConfig`, `ZoneConfig`, `defaultPortsConfig()`, `DEFAULT_ZONE_CONFIG` from `../types.js` (Task 2)
- Produces: `generateNftablesRuleset(config: PortsConfig, zones: ZoneConfig): string`

- [ ] **Step 1: Write the failing tests**

`network-config-service/test/generators/nftables.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { generateNftablesRuleset } from "../../src/generators/nftables.js";
import { defaultPortsConfig, DEFAULT_ZONE_CONFIG } from "../../src/types.js";

describe("generateNftablesRuleset", () => {
  it("defaults forward and input chains to drop", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).toContain("type filter hook input priority 0; policy drop;");
    expect(ruleset).toContain("type filter hook forward priority 0; policy drop;");
  });

  it("allows Guest -> Ops IP on ports 4000 and 4100 only", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).toContain(
      'iif eth1 ip daddr 10.10.40.10 tcp dport { 4000, 4100 } accept comment "Guest -> backend pair API + casting proxy"',
    );
  });

  it("allows each TV VLAN interface -> Ops IP on port 4000", () => {
    const config = defaultPortsConfig();
    const trunk = config.ports.find((p) => p.role === "VLAN_TRUNK")!;
    trunk.vlanIds = [30, 31];

    const ruleset = generateNftablesRuleset(config, DEFAULT_ZONE_CONFIG);

    expect(ruleset).toContain(
      'iif vlan30 ip daddr 10.10.40.10 tcp dport 4000 accept comment "TV -> backend pairing API"',
    );
    expect(ruleset).toContain(
      'iif vlan31 ip daddr 10.10.40.10 tcp dport 4000 accept comment "TV -> backend pairing API"',
    );
  });

  it("allows Corporate -> Ops IP on CMS, backend, and Postgres ports", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).toContain(
      'iif eth4 ip daddr 10.10.40.10 tcp dport { 3000, 4000, 5432 } accept comment "Corporate -> CMS + backend + DB"',
    );
  });

  it("masquerades outbound traffic on the WAN interface", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).toContain("oif eth0 masquerade;");
  });

  it("throws if a required role is missing", () => {
    const config = defaultPortsConfig();
    const wan = config.ports.find((p) => p.role === "WAN")!;
    wan.role = "SPARE";
    wan.vlanIds = [];
    expect(() => generateNftablesRuleset(config, DEFAULT_ZONE_CONFIG)).toThrow(
      /requires WAN, HOTSPOT, VLAN_TRUNK, and CORPORATE/,
    );
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd network-config-service && npx vitest run test/generators/nftables.test.ts`
Expected: FAIL — `Cannot find module '../../src/generators/nftables.js'`.

- [ ] **Step 3: Implement the generator**

`network-config-service/src/generators/nftables.ts`:
```ts
import type { PortsConfig, ZoneConfig } from "../types.js";

export function generateNftablesRuleset(config: PortsConfig, zones: ZoneConfig): string {
  const wanPort = config.ports.find((p) => p.role === "WAN");
  const hotspotPort = config.ports.find((p) => p.role === "HOTSPOT");
  const trunkPort = config.ports.find((p) => p.role === "VLAN_TRUNK");
  const corporatePort = config.ports.find((p) => p.role === "CORPORATE");

  if (!wanPort || !hotspotPort || !trunkPort || !corporatePort) {
    throw new Error(
      "nftables ruleset requires WAN, HOTSPOT, VLAN_TRUNK, and CORPORATE roles to be assigned",
    );
  }

  const tvInterfaces = trunkPort.vlanIds.map((id) => `vlan${id}`);
  const opsIp = zones.gatewayOpsIp;

  const lines: string[] = [];
  lines.push("table inet filter {");
  lines.push("  chain input {");
  lines.push("    type filter hook input priority 0; policy drop;");
  lines.push("    ct state established,related accept;");
  lines.push("    iif lo accept;");
  lines.push(`    iif ${corporatePort.interfaceName} accept;`);
  lines.push(
    `    iif ${hotspotPort.interfaceName} udp dport 5353 accept comment "mDNS to Avahi reflector"`,
  );
  lines.push(`    iif ${hotspotPort.interfaceName} udp dport 67 accept comment "DHCP"`);
  for (const tvIf of tvInterfaces) {
    lines.push(`    iif ${tvIf} udp dport 5353 accept comment "mDNS to Avahi reflector"`);
    lines.push(`    iif ${tvIf} udp dport 67 accept comment "DHCP"`);
  }
  lines.push("  }");
  lines.push("");
  lines.push("  chain forward {");
  lines.push("    type filter hook forward priority 0; policy drop;");
  lines.push("    ct state established,related accept;");
  lines.push(
    `    iif ${hotspotPort.interfaceName} ip daddr ${opsIp} tcp dport { 4000, 4100 } accept comment "Guest -> backend pair API + casting proxy"`,
  );
  for (const tvIf of tvInterfaces) {
    lines.push(
      `    iif ${tvIf} ip daddr ${opsIp} tcp dport 4000 accept comment "TV -> backend pairing API"`,
    );
  }
  lines.push(
    `    iif ${corporatePort.interfaceName} ip daddr ${opsIp} tcp dport { 3000, 4000, 5432 } accept comment "Corporate -> CMS + backend + DB"`,
  );
  lines.push(
    `    iif ${corporatePort.interfaceName} oif ${wanPort.interfaceName} accept comment "Corporate -> internet"`,
  );
  lines.push(
    `    iif ${hotspotPort.interfaceName} oif ${wanPort.interfaceName} accept comment "Guest -> internet"`,
  );
  lines.push("  }");
  lines.push("");
  lines.push("  chain output {");
  lines.push("    type filter hook output priority 0; policy accept;");
  lines.push("  }");
  lines.push("}");
  lines.push("");
  lines.push("table ip nat {");
  lines.push("  chain postrouting {");
  lines.push("    type nat hook postrouting priority 100;");
  lines.push(`    oif ${wanPort.interfaceName} masquerade;`);
  lines.push("  }");
  lines.push("}");
  lines.push("");

  return lines.join("\n");
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd network-config-service && npx vitest run test/generators/nftables.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
cd network-config-service && git add -A
git commit -m "feat(network-config-service): generate nftables ruleset from port config"
```

---

### Task 6: CommandRunner + apply orchestration

**Files:**
- Create: `network-config-service/src/apply.ts`
- Test: `network-config-service/test/apply.test.ts`

**Interfaces:**
- Consumes:
  - `validatePortsConfig`, `PortsConfigValidationError` from `./validate.js` (Task 2)
  - `generateNetworkdFiles` from `./generators/networkd.js` (Task 4)
  - `generateNftablesRuleset` from `./generators/nftables.js` (Task 5)
  - `savePortsConfig` from `./store.js` (Task 3)
  - `PortsConfig`, `ZoneConfig` from `./types.js` (Task 2)
- Produces:
  - `interface CommandRunner { run(command: string, args: string[]): Promise<{ stdout: string; stderr: string }> }`
  - `class SystemCommandRunner implements CommandRunner`
  - `interface ApplyPaths { networkdDir: string; nftablesConfPath: string; portsConfigPath: string }`
  - `applyPortsConfig(config: PortsConfig, zones: ZoneConfig, runner: CommandRunner, paths: ApplyPaths): Promise<void>` — validates, stages nftables ruleset, runs `nft -c -f` to check it, writes networkd files, commits the ruleset, runs `networkctl reload` + `nft -f`, persists the config. Throws without touching live files if validation or the `nft -c` check fails.

- [ ] **Step 1: Write the failing tests**

`network-config-service/test/apply.test.ts`:
```ts
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, readFile, readdir } from "node:fs/promises";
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
    expect(networkdFiles).toContain("10-eth0.network");

    const nftContent = await readFile(p.nftablesConfPath, "utf8");
    expect(nftContent).toContain("table inet filter");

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
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd network-config-service && npx vitest run test/apply.test.ts`
Expected: FAIL — `Cannot find module '../src/apply.js'`.

- [ ] **Step 3: Implement apply orchestration**

`network-config-service/src/apply.ts`:
```ts
import { promises as fs } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { validatePortsConfig } from "./validate.js";
import { generateNetworkdFiles } from "./generators/networkd.js";
import { generateNftablesRuleset } from "./generators/nftables.js";
import { savePortsConfig } from "./store.js";
import type { PortsConfig, ZoneConfig } from "./types.js";

const execFileAsync = promisify(execFile);

export interface CommandRunner {
  run(command: string, args: string[]): Promise<{ stdout: string; stderr: string }>;
}

export class SystemCommandRunner implements CommandRunner {
  async run(command: string, args: string[]) {
    return execFileAsync(command, args);
  }
}

export interface ApplyPaths {
  networkdDir: string;
  nftablesConfPath: string;
  portsConfigPath: string;
}

export async function applyPortsConfig(
  config: PortsConfig,
  zones: ZoneConfig,
  runner: CommandRunner,
  paths: ApplyPaths,
): Promise<void> {
  validatePortsConfig(config);

  const networkdFiles = generateNetworkdFiles(config, zones);
  const nftablesRuleset = generateNftablesRuleset(config, zones);

  const stagedNftPath = `${paths.nftablesConfPath}.staged`;
  await fs.mkdir(path.dirname(stagedNftPath), { recursive: true });
  await fs.writeFile(stagedNftPath, nftablesRuleset, "utf8");

  try {
    await runner.run("nft", ["-c", "-f", stagedNftPath]);
  } catch (error) {
    await fs.unlink(stagedNftPath).catch(() => {});
    throw new Error(`nftables ruleset failed validation: ${(error as Error).message}`);
  }

  await fs.mkdir(paths.networkdDir, { recursive: true });
  const existing = await fs.readdir(paths.networkdDir).catch(() => [] as string[]);
  for (const file of existing) {
    if (file.endsWith(".network") || file.endsWith(".netdev")) {
      await fs.unlink(path.join(paths.networkdDir, file));
    }
  }
  for (const file of networkdFiles) {
    await fs.writeFile(path.join(paths.networkdDir, file.filename), file.content, "utf8");
  }

  await fs.rename(stagedNftPath, paths.nftablesConfPath);

  await runner.run("networkctl", ["reload"]);
  await runner.run("nft", ["-f", paths.nftablesConfPath]);

  await savePortsConfig(config, paths.portsConfigPath);
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd network-config-service && npx vitest run test/apply.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
cd network-config-service && git add -A
git commit -m "feat(network-config-service): add apply orchestration with injectable CommandRunner"
```

---

### Task 7: HTTP API — GET/PUT /ports

**Files:**
- Modify: `network-config-service/src/app.ts`
- Modify: `network-config-service/src/index.ts`
- Test: `network-config-service/test/app.test.ts`

**Interfaces:**
- Consumes:
  - `loadPortsConfig` from `./store.js` (Task 3)
  - `applyPortsConfig`, `SystemCommandRunner`, `CommandRunner`, `ApplyPaths` from `./apply.js` (Task 6)
  - `PortsConfigValidationError` from `./validate.js` (Task 2)
  - `PHYSICAL_PORTS`, `DEFAULT_ZONE_CONFIG`, `ZoneConfig` from `./types.js` (Task 2)
- Produces:
  - `interface BuildAppOptions { paths: ApplyPaths; zones?: ZoneConfig; runner?: CommandRunner }`
  - `buildApp(options: BuildAppOptions): FastifyInstance` (signature change from Task 1 — now requires `paths`)
  - Routes: `GET /health`, `GET /ports`, `PUT /ports/:portId`

- [ ] **Step 1: Write the failing tests**

Replace the contents of `network-config-service/test/app.test.ts`:
```ts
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd network-config-service && npx vitest run test/app.test.ts`
Expected: FAIL — `buildApp()` called with an argument doesn't match the current no-argument
signature, and `/ports` routes don't exist (404/type errors).

- [ ] **Step 3: Implement the updated app**

Replace `network-config-service/src/app.ts`:
```ts
import Fastify, { type FastifyInstance } from "fastify";
import sensible from "@fastify/sensible";
import { z } from "zod";
import { loadPortsConfig } from "./store.js";
import {
  applyPortsConfig,
  SystemCommandRunner,
  type CommandRunner,
  type ApplyPaths,
} from "./apply.js";
import { PortsConfigValidationError } from "./validate.js";
import { PHYSICAL_PORTS, DEFAULT_ZONE_CONFIG, type ZoneConfig } from "./types.js";

export interface BuildAppOptions {
  paths: ApplyPaths;
  zones?: ZoneConfig;
  runner?: CommandRunner;
}

const portUpdateSchema = z.object({
  role: z.enum(["WAN", "HOTSPOT", "VLAN_TRUNK", "CORPORATE", "SPARE"]),
  mode: z.enum(["ACCESS", "TRUNK"]),
  vlanIds: z.array(z.number().int().min(1).max(4094)),
});

export function buildApp(options: BuildAppOptions): FastifyInstance {
  const app = Fastify({ logger: true });
  app.register(sensible);

  const zones = options.zones ?? DEFAULT_ZONE_CONFIG;
  const runner = options.runner ?? new SystemCommandRunner();

  app.get("/health", async () => ({ ok: true }));

  app.get("/ports", async () => loadPortsConfig(options.paths.portsConfigPath));

  app.put("/ports/:portId", async (req, reply) => {
    const portId = (req.params as { portId: string }).portId;
    if (!PHYSICAL_PORTS.some((p) => p.portId === portId)) {
      return reply.notFound(`Unknown portId: ${portId}`);
    }

    const parsed = portUpdateSchema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(parsed.error.flatten());

    const current = await loadPortsConfig(options.paths.portsConfigPath);
    const nextConfig = {
      ports: current.ports.map((port) =>
        port.portId === portId ? { ...port, ...parsed.data } : port,
      ),
    };

    try {
      await applyPortsConfig(nextConfig, zones, runner, options.paths);
    } catch (error) {
      if (error instanceof PortsConfigValidationError) {
        return reply.badRequest(error.issues.join("; "));
      }
      req.log.error({ error }, "Failed to apply ports config");
      return reply.internalServerError((error as Error).message);
    }

    return nextConfig;
  });

  return app;
}
```

Replace `network-config-service/src/index.ts`:
```ts
import { buildApp } from "./app.js";
import { DEFAULT_ZONE_CONFIG } from "./types.js";

const port = Number(process.env.NETWORK_CONFIG_PORT ?? 4200);
const host = process.env.NETWORK_CONFIG_HOST ?? "127.0.0.1";

const app = buildApp({
  paths: {
    networkdDir: process.env.NETWORKD_DIR ?? "/etc/systemd/network",
    nftablesConfPath: process.env.NFTABLES_CONF_PATH ?? "/etc/nftables.conf",
    portsConfigPath: process.env.PORTS_CONFIG_PATH ?? "/etc/network-config-service/ports.json",
  },
  zones: DEFAULT_ZONE_CONFIG,
});

app.listen({ port, host }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd network-config-service && npx vitest run test/app.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Run the full test suite**

Run: `cd network-config-service && npm test`
Expected: PASS (all tests across all files, ~26 tests).

- [ ] **Step 6: Commit**

```bash
cd network-config-service && git add -A
git commit -m "feat(network-config-service): add GET/PUT /ports HTTP API"
```

---

### Task 8: systemd unit + operator docs

**Files:**
- Create: `network-config-service/deploy/network-config-service.service`
- Create: `network-config-service/README.md`

**Interfaces:**
- Consumes: nothing new (packaging/docs only)
- Produces: nothing consumed by other tasks — this is the terminal task for this plan

- [ ] **Step 1: Write the systemd unit file**

`network-config-service/deploy/network-config-service.service`:
```ini
[Unit]
Description=Hotel gateway network config service
After=network.target

[Service]
Type=simple
Environment=NETWORK_CONFIG_PORT=4200
Environment=NETWORK_CONFIG_HOST=127.0.0.1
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

(Runs as root because it writes to `/etc/systemd/network` and `/etc/nftables.conf` and calls
`networkctl`/`nft`. This is acceptable for a single-purpose gateway appliance; revisit with
capability-based privilege dropping if this becomes a concern.)

- [ ] **Step 2: Write the README**

`network-config-service/README.md`:
```markdown
# network-config-service

Applies the hotel gateway's 6-port role/VLAN configuration (WAN / Hotspot / VLAN Trunk /
Corporate / Spare) to `systemd-networkd` and `nftables`, via a local-only HTTP API.

## Run locally (dev)

```bash
npm install
npm run dev
```

Listens on `127.0.0.1:4200` by default. `GET /ports` and `PUT /ports/:portId` will fail on a
non-Linux dev machine once they try to call `nft`/`networkctl` — that's expected; the test
suite (`npm test`) covers the logic without touching the real system.

## API

- `GET /health` → `{ ok: true }`
- `GET /ports` → current `PortsConfig`
- `PUT /ports/:portId` → body `{ role, mode, vlanIds }`, applies and returns the updated
  `PortsConfig`, or `400` with a validation message if the resulting config is invalid (e.g. a
  VLAN ID reused across two ports).

## Deploy

Build and install onto the gateway appliance:

```bash
npm run build
sudo mkdir -p /opt/network-config-service
sudo cp -r dist node_modules package.json /opt/network-config-service/
sudo cp deploy/network-config-service.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now network-config-service
```

Packaging this into the OS image (rather than a manual copy) is covered by a later plan.
```

- [ ] **Step 3: Verify the full test suite still passes**

Run: `cd network-config-service && npm test`
Expected: PASS (all tests, unchanged from Task 7 — this task added no source code).

- [ ] **Step 4: Commit**

```bash
cd network-config-service && git add -A
git commit -m "docs(network-config-service): add systemd unit and operator README"
```

---

## Manual verification (not automatable without real hardware)

After all tasks are merged, on an actual Linux box/VM with root access before it's ever
connected to hotel infrastructure:

1. Install and start the service per Task 8's README.
2. `curl http://127.0.0.1:4200/ports` — confirm it returns the default 6-port config.
3. `curl -X PUT http://127.0.0.1:4200/ports/port4 -d '{"role":"CORPORATE","mode":"ACCESS","vlanIds":[50]}' -H 'Content-Type: application/json'` — confirm `200`, and that `/etc/systemd/network/10-eth3.network` and `/etc/nftables.conf` were actually updated.
4. `sudo nft list ruleset` — confirm the live ruleset matches what was generated.
5. `networkctl status` — confirm interfaces picked up the new config without a reboot.
