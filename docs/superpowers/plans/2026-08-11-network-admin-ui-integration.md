# Network Admin UI + Backend API Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a hotel installer assign each of the appliance's 6 physical ports a role/VLAN from
the CMS, by wiring the already-built `network-config-service` into `backend` and `cms`.

**Architecture:** `backend` gets a small, independently-tested HTTP client module
(`network-config-client.ts`) plus two thin route handlers (`/api/network/ports`,
`/api/network/ports/:portId`) that use it to proxy to `network-config-service`, passing its
responses through verbatim. `cms`'s existing `/config` → "Network" sidebar section (in
`ConfigApp.tsx`) gets a new live port-role table backed by a new `useNetworkPorts` hook.

**Tech Stack:** Fastify 5 + Zod (backend, existing), Next.js 14 App Router (cms, existing),
Vitest (new to `backend` — first test runner in this package, matching how
`network-config-service` introduced it to this repo).

## Global Constraints

- Follow existing conventions exactly: `backend/src/index.ts` stays a single file (routes added
  inline, matching every other route group there); `cms` gets no new test infrastructure (none
  exists there today — verify manually in the browser instead, per the approved spec).
- Auth: every new backend route uses the existing `verifyAdmin` preHandler — no new auth
  mechanism.
- `backend` never rewrites or reinterprets `network-config-service`'s response bodies — status
  and body are relayed verbatim on every path (200/400/404/500); `backend` only originates a
  response itself for `502` (connection failure — `network-config-service` unreachable).
- `cms` does no client-side replication of port/VLAN validation rules — the server's error
  message, surfaced verbatim, is the only validation feedback shown.
- New env var `NETWORK_CONFIG_URL` on `backend`, default `http://localhost:4200`.
- Spec: `docs/superpowers/specs/2026-08-11-network-admin-ui-integration-design.md`.

---

### Task 1: Backend — network-config-service HTTP client module

**Files:**
- Create: `backend/src/network-config-client.ts`
- Test: `backend/test/network-config-client.test.ts`
- Create: `backend/vitest.config.ts`
- Modify: `backend/package.json`

**Interfaces:**
- Consumes: nothing new (uses global `fetch`/`Response`, already used elsewhere in `backend`)
- Produces:
  - `interface UpstreamResponse { status: number; body: unknown }`
  - `fetchPorts(baseUrl: string): Promise<UpstreamResponse>`
  - `putPort(baseUrl: string, portId: string, update: unknown): Promise<UpstreamResponse>`
  - Both reject (propagate the underlying error) if the `fetch` call itself fails
    (connection refused/timeout) — they do NOT catch that case; the caller (Task 2) does.

- [ ] **Step 1: Add Vitest to backend's package.json**

Edit `backend/package.json` — add a `"test"` script and `vitest` devDependency:

```json
{
  "name": "casting-backend",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": {
    "node": ">=20.0.0"
  },
  "scripts": {
    "dev": "node scripts/ensure-node.mjs && tsx watch src/index.ts",
    "build": "tsc -p tsconfig.json",
    "start": "node scripts/ensure-node.mjs && node dist/index.js",
    "test": "vitest run",
    "prisma:generate": "prisma generate",
    "prisma:migrate": "prisma migrate dev",
    "db:seed": "prisma db seed"
  },
  "prisma": {
    "seed": "node prisma/seed.mjs"
  },
  "dependencies": {
    "@fastify/cors": "^10.0.1",
    "@fastify/jwt": "^9.0.1",
    "@fastify/sensible": "^6.0.3",
    "@prisma/client": "^5.20.0",
    "fastify": "^5.0.0",
    "nanoid": "^5.0.7",
    "zod": "^3.23.8"
  },
  "devDependencies": {
    "@types/node": "^22.7.5",
    "prisma": "^5.20.0",
    "tsx": "^4.19.1",
    "typescript": "^5.6.2",
    "vitest": "^2.1.2"
  }
}
```

Run: `cd backend && npm install`
Expected: `vitest` added to `node_modules`, no errors.

- [ ] **Step 2: Create the Vitest config**

`backend/vitest.config.ts`:
```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
});
```

- [ ] **Step 3: Write the failing tests**

`backend/test/network-config-client.test.ts`:
```ts
import { describe, it, expect, vi, afterEach } from "vitest";
import { fetchPorts, putPort } from "../src/network-config-client.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fetchPorts", () => {
  it("returns the upstream status and JSON body on success", async () => {
    const body = { ports: [{ portId: "port1", interfaceName: "eth0", role: "WAN", mode: "ACCESS", vlanIds: [] }] };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(body), { status: 200 }),
    );

    const result = await fetchPorts("http://localhost:4200");

    expect(result).toEqual({ status: 200, body });
    expect(fetch).toHaveBeenCalledWith("http://localhost:4200/ports");
  });

  it("propagates a connection failure instead of swallowing it", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("connect ECONNREFUSED"));

    await expect(fetchPorts("http://localhost:4200")).rejects.toThrow("connect ECONNREFUSED");
  });
});

describe("putPort", () => {
  it("sends the update to the right URL and returns a 200 body verbatim", async () => {
    const update = { role: "CORPORATE", mode: "ACCESS", vlanIds: [50] };
    const responseBody = { ports: [] };
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify(responseBody), { status: 200 }));

    const result = await putPort("http://localhost:4200", "port4", update);

    expect(result).toEqual({ status: 200, body: responseBody });
    expect(fetchSpy).toHaveBeenCalledWith("http://localhost:4200/ports/port4", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(update),
    });
  });

  it("passes through a 400 validation error verbatim", async () => {
    const errorBody = { statusCode: 400, error: "Bad Request", message: "VLAN ID 20 is assigned to more than one port" };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(errorBody), { status: 400 }),
    );

    const result = await putPort("http://localhost:4200", "port5", { role: "CORPORATE", mode: "ACCESS", vlanIds: [20] });

    expect(result).toEqual({ status: 400, body: errorBody });
  });

  it("passes through a 404 for an unknown portId verbatim", async () => {
    const errorBody = { statusCode: 404, error: "Not Found", message: "Unknown portId: port9" };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(errorBody), { status: 404 }),
    );

    const result = await putPort("http://localhost:4200", "port9", { role: "SPARE", mode: "ACCESS", vlanIds: [] });

    expect(result).toEqual({ status: 404, body: errorBody });
  });

  it("URL-encodes the portId", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ ports: [] }), { status: 200 }));

    await putPort("http://localhost:4200", "port 4", { role: "SPARE", mode: "ACCESS", vlanIds: [] });

    expect(fetchSpy).toHaveBeenCalledWith(
      "http://localhost:4200/ports/port%204",
      expect.anything(),
    );
  });
});
```

- [ ] **Step 4: Run tests to verify they fail**

Run: `cd backend && npx vitest run test/network-config-client.test.ts`
Expected: FAIL — `Cannot find module '../src/network-config-client.js'`.

- [ ] **Step 5: Implement the client module**

`backend/src/network-config-client.ts`:
```ts
export interface UpstreamResponse {
  status: number;
  body: unknown;
}

export async function fetchPorts(baseUrl: string): Promise<UpstreamResponse> {
  const res = await fetch(`${baseUrl}/ports`);
  const body = await res.json();
  return { status: res.status, body };
}

export async function putPort(
  baseUrl: string,
  portId: string,
  update: unknown,
): Promise<UpstreamResponse> {
  const res = await fetch(`${baseUrl}/ports/${encodeURIComponent(portId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update),
  });
  const body = await res.json();
  return { status: res.status, body };
}
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `cd backend && npx vitest run test/network-config-client.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 7: Commit**

```bash
cd backend && git add package.json package-lock.json vitest.config.ts src/network-config-client.ts test/network-config-client.test.ts
git commit -m "feat(backend): add network-config-service HTTP client with tests"
```

---

### Task 2: Backend — wire `/api/network/*` routes + docker-compose networking

**Files:**
- Modify: `backend/src/index.ts`
- Modify: `docker-compose.yml`

**Interfaces:**
- Consumes: `fetchPorts`, `putPort`, `UpstreamResponse` from `./network-config-client.js` (Task 1)
- Consumes: `verifyAdmin` (already defined in this file)
- Produces: routes `GET /api/network/ports`, `PUT /api/network/ports/:portId` — no other task
  depends on these programmatically (Task 3 calls them over HTTP from `cms`, not as a code import)

- [ ] **Step 1: Add the env var and import**

In `backend/src/index.ts`, near the other `process.env` reads (after the `proxySharedSecret`
line, around line 24):

```ts
const proxySharedSecret = process.env.PROXY_SHARED_SECRET ?? "proxy-secret";
const networkConfigUrl =
  process.env.NETWORK_CONFIG_URL ?? "http://localhost:4200";
```

Add the import at the top of the file, alongside the other local imports:
```ts
import { prisma } from "./db.js";
import { fetchPorts, putPort } from "./network-config-client.js";
```

- [ ] **Step 2: Add the two routes**

Insert immediately after the existing `app.put("/api/admin/site-config", ...)` block (after the
closing `});` that currently precedes `app.get("/api/sessions/:guestSessionId", ...)`):

```ts
app.get("/api/network/ports", { preHandler: verifyAdmin }, async (req, reply) => {
  try {
    const { status, body } = await fetchPorts(networkConfigUrl);
    return reply.code(status).send(body);
  } catch (error) {
    req.log.error({ error }, "network-config-service unreachable");
    return reply.badGateway("Network configuration service unavailable");
  }
});

app.put(
  "/api/network/ports/:portId",
  { preHandler: verifyAdmin },
  async (req, reply) => {
    const portId = (req.params as { portId: string }).portId;
    try {
      const { status, body } = await putPort(networkConfigUrl, portId, req.body);
      return reply.code(status).send(body);
    } catch (error) {
      req.log.error({ error }, "network-config-service unreachable");
      return reply.badGateway("Network configuration service unavailable");
    }
  },
);
```

- [ ] **Step 3: Update docker-compose.yml**

In `docker-compose.yml`, under the `backend` service, add the new env var and host-gateway entry:

```yaml
  backend:
    build: ./backend
    depends_on:
      - db
    environment:
      DATABASE_URL: ${DATABASE_URL}
      BACKEND_PORT: ${BACKEND_PORT:-4000}
      PAIRING_CODE_TTL_SECONDS: ${PAIRING_CODE_TTL_SECONDS:-300}
      SESSION_TTL_MINUTES: ${SESSION_TTL_MINUTES:-720}
      SESSION_CLEANUP_INTERVAL_SECONDS: ${SESSION_CLEANUP_INTERVAL_SECONDS:-60}
      JWT_SECRET: ${JWT_SECRET}
      ADMIN_USERNAME: ${ADMIN_USERNAME:-admin}
      ADMIN_PASSWORD: ${ADMIN_PASSWORD}
      NETWORK_CONFIG_URL: http://host.docker.internal:4200
    extra_hosts:
      - "host.docker.internal:host-gateway"
    ports:
      - "4000:4000"
```

(Only the `NETWORK_CONFIG_URL` line and the `extra_hosts` block are new; every other line in
this block is unchanged from the current file — copy it verbatim so nothing else regresses.)

- [ ] **Step 4: Run backend's existing test suite to confirm no regression**

Run: `cd backend && npm test`
Expected: PASS (the Task 1 suite, unaffected by this task's changes — Task 2 adds no new test
file, since its logic is a thin pass-through of already-tested functions).

- [ ] **Step 5: Manually verify the routes end-to-end**

Terminal 1 — start `network-config-service` in dev mode:
```bash
cd network-config-service && npm run dev
```

Terminal 2 — start `backend` in dev mode (needs a running Postgres per its existing `.env`; if
one isn't available locally, this step still confirms the route wiring compiles and the
`network-config` calls work — the other routes needing Postgres are unaffected by this task):
```bash
cd backend && NETWORK_CONFIG_URL=http://localhost:4200 npm run dev
```

Terminal 3 — exercise the new routes:
```bash
TOKEN=$(curl -s -X POST http://localhost:4000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"admin123"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
curl -s http://localhost:4000/api/network/ports -H "Authorization: Bearer $TOKEN"
curl -s -X PUT http://localhost:4000/api/network/ports/port4 \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"role":"CORPORATE","mode":"ACCESS","vlanIds":[50]}'
```
Expected: the `GET` returns the 6-port `PortsConfig` JSON; the `PUT` either returns `200` with
the updated config (if `nft`/`networkctl` are available and permitted in this shell — unlikely
on macOS) or a `400`/`500` from `network-config-service` itself, passed through verbatim by
`backend` — NOT a generic `502`, which would indicate the proxy wiring itself is broken rather
than the underlying command failing. Confirm the JSON structure matches what `network-config-service`
returns directly (`curl http://localhost:4200/ports`) to prove nothing is being reshaped in transit.

Then stop `network-config-service` (Ctrl-C in Terminal 1) and repeat the `GET` from Terminal 3:
Expected: `502` with body containing `"Network configuration service unavailable"`, confirming
the connection-failure path.

- [ ] **Step 6: Commit**

```bash
git add backend/src/index.ts docker-compose.yml
git commit -m "feat(backend): expose /api/network/ports proxying to network-config-service"
```

---

### Task 3: CMS — Network ports UI in the existing Network section

**Files:**
- Create: `cms/app/hooks/useNetworkPorts.ts`
- Create: `cms/app/components/NetworkPortRow.tsx`
- Modify: `cms/app/components/ConfigApp.tsx`

**Interfaces:**
- Consumes: `backendUrl` from `../lib/cms-config` (existing), `GET /api/network/ports` and
  `PUT /api/network/ports/:portId` (Task 2, called over HTTP — not a code import)
- Produces:
  - `type PortRole = "WAN" | "HOTSPOT" | "VLAN_TRUNK" | "CORPORATE" | "SPARE"`
  - `type PortMode = "ACCESS" | "TRUNK"`
  - `type PortConfig = { portId: string; interfaceName: string; role: PortRole; mode: PortMode; vlanIds: number[] }`
  - `useNetworkPorts(token: string | null): { ports: PortConfig[]; loaded: boolean; loadError: string | null; savingPortId: string | null; rowErrors: Record<string, string>; savePort: (portId: string, update: { role: PortRole; mode: PortMode; vlanIds: number[] }) => Promise<boolean> }`
  - `NetworkPortRow` component consuming that hook's per-row pieces

- [ ] **Step 1: Create the hook**

`cms/app/hooks/useNetworkPorts.ts`:
```ts
"use client";

import { useCallback, useEffect, useState } from "react";
import { backendUrl } from "../lib/cms-config";

export type PortRole = "WAN" | "HOTSPOT" | "VLAN_TRUNK" | "CORPORATE" | "SPARE";
export type PortMode = "ACCESS" | "TRUNK";

export type PortConfig = {
  portId: string;
  interfaceName: string;
  role: PortRole;
  mode: PortMode;
  vlanIds: number[];
};

type PortsConfig = { ports: PortConfig[] };

export function useNetworkPorts(token: string | null) {
  const [ports, setPorts] = useState<PortConfig[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingPortId, setSavingPortId] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!token) return;
    setLoadError(null);
    try {
      const res = await fetch(`${backendUrl}/api/network/ports`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Load failed");
      const data: PortsConfig = await res.json();
      setPorts(data.ports);
    } catch {
      setLoadError("Network configuration service unavailable.");
    } finally {
      setLoaded(true);
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  const savePort = useCallback(
    async (
      portId: string,
      update: { role: PortRole; mode: PortMode; vlanIds: number[] },
    ): Promise<boolean> => {
      if (!token) return false;
      setSavingPortId(portId);
      setRowErrors((prev) => ({ ...prev, [portId]: "" }));
      try {
        const res = await fetch(`${backendUrl}/api/network/ports/${portId}`, {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(update),
        });
        const data = await res.json();
        if (!res.ok) {
          const message =
            typeof data?.message === "string" ? data.message : "Could not save port.";
          setRowErrors((prev) => ({ ...prev, [portId]: message }));
          return false;
        }
        setPorts((data as PortsConfig).ports);
        return true;
      } catch {
        setRowErrors((prev) => ({
          ...prev,
          [portId]: "Network configuration service unavailable.",
        }));
        return false;
      } finally {
        setSavingPortId(null);
      }
    },
    [token],
  );

  return { ports, loaded, loadError, savingPortId, rowErrors, savePort };
}
```

- [ ] **Step 2: Create the row component**

`cms/app/components/NetworkPortRow.tsx`:
```tsx
"use client";

import { useState } from "react";
import type { PortConfig, PortMode, PortRole } from "../hooks/useNetworkPorts";

const ROLES: PortRole[] = ["WAN", "HOTSPOT", "VLAN_TRUNK", "CORPORATE", "SPARE"];

const MODE_FOR_ROLE: Record<PortRole, PortMode> = {
  WAN: "ACCESS",
  HOTSPOT: "ACCESS",
  CORPORATE: "ACCESS",
  SPARE: "ACCESS",
  VLAN_TRUNK: "TRUNK",
};

function roleTakesVlans(role: PortRole): boolean {
  return role === "HOTSPOT" || role === "CORPORATE" || role === "VLAN_TRUNK";
}

function parseVlanIds(text: string): number[] {
  return text
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n));
}

export default function NetworkPortRow({
  port,
  onSave,
  saving,
  error,
}: {
  port: PortConfig;
  onSave: (
    portId: string,
    update: { role: PortRole; mode: PortMode; vlanIds: number[] },
  ) => Promise<boolean>;
  saving: boolean;
  error?: string;
}) {
  const [role, setRole] = useState<PortRole>(port.role);
  const [vlanText, setVlanText] = useState(port.vlanIds.join(", "));

  const handleSave = () => {
    onSave(port.portId, {
      role,
      mode: MODE_FOR_ROLE[role],
      vlanIds: roleTakesVlans(role) ? parseVlanIds(vlanText) : [],
    });
  };

  return (
    <tr style={{ borderTop: "1px solid #e2e8f0" }}>
      <td style={{ padding: "10px", fontWeight: 600 }}>{port.portId}</td>
      <td style={{ padding: "10px", fontFamily: "monospace" }}>{port.interfaceName}</td>
      <td style={{ padding: "8px" }}>
        <select
          value={role}
          onChange={(e) => setRole(e.target.value as PortRole)}
          style={{ width: "100%", padding: "6px" }}
        >
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
      </td>
      <td style={{ padding: "8px" }}>
        {roleTakesVlans(role) ? (
          <input
            style={{ width: "100%", padding: "6px" }}
            value={vlanText}
            placeholder="e.g. 30, 31"
            onChange={(e) => setVlanText(e.target.value)}
          />
        ) : (
          <span style={{ color: "#94a3b8" }}>—</span>
        )}
      </td>
      <td style={{ padding: "8px" }}>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          style={{
            padding: "6px 14px",
            background: "#0f766e",
            color: "white",
            border: "none",
            borderRadius: "4px",
            cursor: saving ? "wait" : "pointer",
            fontWeight: 600,
          }}
        >
          {saving ? "Saving…" : "Save"}
        </button>
        {error && (
          <div style={{ color: "#b91c1c", fontSize: "12px", marginTop: "4px" }}>{error}</div>
        )}
      </td>
    </tr>
  );
}
```

- [ ] **Step 3: Wire the hook and row into `ConfigApp.tsx`**

In `cms/app/components/ConfigApp.tsx`:

Add imports near the top, alongside the existing hook imports:
```tsx
import { useNetworkPorts } from "../hooks/useNetworkPorts";
import NetworkPortRow from "./NetworkPortRow";
```

Inside `ConfigApp()`, alongside the existing `site`/`sys`/`cast` hook calls:
```tsx
const netPorts = useNetworkPorts(token);
```

Find this exact block in `ConfigApp.tsx` (it starts with `{section === "network" && site.loaded
&& (` and ends with the `)}` that closes it, currently the first `section === "..."` block in the
file):

```tsx
          {section === "network" && site.loaded && (
            <div style={{ maxWidth: "900px" }}>
              <h2 style={{ marginTop: 0 }}>Management network</h2>
              <p style={{ color: "#64748b", marginBottom: "20px" }}>
                Stored on the API for your records (stored as the record of intent for this property).
                Apply network changes on the host OS separately.
              </p>
              <div style={{ display: "grid", gap: "14px", marginBottom: "28px" }}>
                {(
                  [
                    ["address", "Management address"],
                    ["netmask", "Netmask"],
                    ["gateway", "Gateway"],
                    ["dnsPrimary", "Primary DNS"],
                    ["dnsSecondary", "Secondary DNS"],
                  ] as const
                ).map(([key, lab]) => (
                  <div key={key}>
                    <label style={labelStyle}>{lab}</label>
                    <input
                      style={fieldStyle}
                      value={p.managementNetwork?.[key] ?? ""}
                      onChange={(e) =>
                        updatePayload({
                          managementNetwork: {
                            ...p.managementNetwork,
                            [key]: e.target.value,
                          },
                        })
                      }
                    />
                  </div>
                ))}
              </div>

              <h2>IPTV / guest subnet</h2>
              <div style={{ display: "grid", gap: "14px", marginBottom: "16px" }}>
                {(
                  [
                    ["address", "IPTV interface address"],
                    ["netmask", "Netmask"],
                    ["gateway", "Gateway"],
                    ["dhcpMin", "Address range (min)"],
                    ["dhcpMax", "Address range (max)"],
                  ] as const
                ).map(([key, lab]) => (
                  <div key={key}>
                    <label style={labelStyle}>{lab}</label>
                    <input
                      style={fieldStyle}
                      value={p.iptvNetwork?.[key] ?? ""}
                      onChange={(e) =>
                        updatePayload({
                          iptvNetwork: {
                            ...p.iptvNetwork,
                            [key]: e.target.value,
                          },
                        })
                      }
                    />
                  </div>
                ))}
                <div>
                  <label style={labelStyle}>Lease time (seconds)</label>
                  <input
                    type="number"
                    style={fieldStyle}
                    value={p.iptvNetwork?.leaseSeconds ?? 86400}
                    onChange={(e) =>
                      updatePayload({
                        iptvNetwork: {
                          ...p.iptvNetwork,
                          leaseSeconds: Number(e.target.value) || 0,
                        },
                      })
                    }
                  />
                </div>
                <label style={{ display: "flex", alignItems: "center", gap: "8px", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={p.iptvNetwork?.dhcpEnabled ?? true}
                    onChange={(e) =>
                      updatePayload({
                        iptvNetwork: {
                          ...p.iptvNetwork,
                          dhcpEnabled: e.target.checked,
                        },
                      })
                    }
                  />
                  <span style={{ fontSize: "14px" }}>DHCP enabled for IPTV range</span>
                </label>
              </div>

              <button
                type="button"
                onClick={() => site.save()}
                disabled={site.saving}
                style={{
                  padding: "12px 22px",
                  background: teal,
                  color: "white",
                  border: "none",
                  borderRadius: "6px",
                  cursor: site.saving ? "wait" : "pointer",
                  fontWeight: 700,
                }}
              >
                {site.saving ? "Saving…" : "Apply"}
              </button>
              {site.saveMessage && (
                <span style={{ marginLeft: "12px", fontSize: "14px", color: "#64748b" }}>
                  {site.saveMessage}
                </span>
              )}
            </div>
          )}
```

Replace that entire block with:

```tsx
          {section === "network" && (
            <div style={{ maxWidth: "900px" }}>
              <h2 style={{ marginTop: 0 }}>Physical port roles</h2>
              <p style={{ color: "#64748b", marginBottom: "20px" }}>
                Assigns each of the appliance's 6 physical ports live — applied immediately via
                systemd-networkd + nftables on the gateway.
              </p>
              {netPorts.loadError && (
                <p style={{ color: "#b91c1c" }}>{netPorts.loadError}</p>
              )}
              {netPorts.loaded && !netPorts.loadError && (
                <table
                  style={{
                    width: "100%",
                    borderCollapse: "collapse",
                    background: "white",
                    marginBottom: "28px",
                  }}
                >
                  <thead>
                    <tr style={{ background: "#e2e8f0", textAlign: "left" }}>
                      <th style={{ padding: "10px" }}>Port</th>
                      <th style={{ padding: "10px" }}>Interface</th>
                      <th style={{ padding: "10px" }}>Role</th>
                      <th style={{ padding: "10px" }}>VLAN ID(s)</th>
                      <th style={{ padding: "10px", width: "100px" }} />
                    </tr>
                  </thead>
                  <tbody>
                    {netPorts.ports.map((portRow) => (
                      <NetworkPortRow
                        key={portRow.portId}
                        port={portRow}
                        onSave={netPorts.savePort}
                        saving={netPorts.savingPortId === portRow.portId}
                        error={netPorts.rowErrors[portRow.portId]}
                      />
                    ))}
                  </tbody>
                </table>
              )}

              {site.loaded && (
                <>
                  <h2 style={{ marginTop: 0 }}>Management network</h2>
                  <p style={{ color: "#64748b", marginBottom: "20px" }}>
                    Stored on the API for your records (stored as the record of intent for this property).
                    Apply network changes on the host OS separately.
                  </p>
                  <div style={{ display: "grid", gap: "14px", marginBottom: "28px" }}>
                    {(
                      [
                        ["address", "Management address"],
                        ["netmask", "Netmask"],
                        ["gateway", "Gateway"],
                        ["dnsPrimary", "Primary DNS"],
                        ["dnsSecondary", "Secondary DNS"],
                      ] as const
                    ).map(([key, lab]) => (
                      <div key={key}>
                        <label style={labelStyle}>{lab}</label>
                        <input
                          style={fieldStyle}
                          value={p.managementNetwork?.[key] ?? ""}
                          onChange={(e) =>
                            updatePayload({
                              managementNetwork: {
                                ...p.managementNetwork,
                                [key]: e.target.value,
                              },
                            })
                          }
                        />
                      </div>
                    ))}
                  </div>

                  <h2>IPTV / guest subnet</h2>
                  <div style={{ display: "grid", gap: "14px", marginBottom: "16px" }}>
                    {(
                      [
                        ["address", "IPTV interface address"],
                        ["netmask", "Netmask"],
                        ["gateway", "Gateway"],
                        ["dhcpMin", "Address range (min)"],
                        ["dhcpMax", "Address range (max)"],
                      ] as const
                    ).map(([key, lab]) => (
                      <div key={key}>
                        <label style={labelStyle}>{lab}</label>
                        <input
                          style={fieldStyle}
                          value={p.iptvNetwork?.[key] ?? ""}
                          onChange={(e) =>
                            updatePayload({
                              iptvNetwork: {
                                ...p.iptvNetwork,
                                [key]: e.target.value,
                              },
                            })
                          }
                        />
                      </div>
                    ))}
                    <div>
                      <label style={labelStyle}>Lease time (seconds)</label>
                      <input
                        type="number"
                        style={fieldStyle}
                        value={p.iptvNetwork?.leaseSeconds ?? 86400}
                        onChange={(e) =>
                          updatePayload({
                            iptvNetwork: {
                              ...p.iptvNetwork,
                              leaseSeconds: Number(e.target.value) || 0,
                            },
                          })
                        }
                      />
                    </div>
                    <label style={{ display: "flex", alignItems: "center", gap: "8px", cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={p.iptvNetwork?.dhcpEnabled ?? true}
                        onChange={(e) =>
                          updatePayload({
                            iptvNetwork: {
                              ...p.iptvNetwork,
                              dhcpEnabled: e.target.checked,
                            },
                          })
                        }
                      />
                      <span style={{ fontSize: "14px" }}>DHCP enabled for IPTV range</span>
                    </label>
                  </div>

                  <button
                    type="button"
                    onClick={() => site.save()}
                    disabled={site.saving}
                    style={{
                      padding: "12px 22px",
                      background: teal,
                      color: "white",
                      border: "none",
                      borderRadius: "6px",
                      cursor: site.saving ? "wait" : "pointer",
                      fontWeight: 700,
                    }}
                  >
                    {site.saving ? "Saving…" : "Apply"}
                  </button>
                  {site.saveMessage && (
                    <span style={{ marginLeft: "12px", fontSize: "14px", color: "#64748b" }}>
                      {site.saveMessage}
                    </span>
                  )}
                </>
              )}
            </div>
          )}
```

The only substantive changes: the block's guard condition drops `&& site.loaded` (the port table
doesn't need it), a new "Physical port roles" heading/error/table is inserted first, and the
pre-existing "Management network"/"IPTV / guest subnet" content — byte-for-byte unchanged — is
now wrapped in `{site.loaded && (<>...</>)}` so it still waits on `site.loaded` as it did before.

- [ ] **Step 4: Confirm it builds**

Run: `cd cms && npm run build`
Expected: build succeeds with no TypeScript errors (Next.js's build runs a full type-check).

- [ ] **Step 5: Manually verify in the browser**

Terminal 1: `cd network-config-service && npm run dev`
Terminal 2: `cd backend && NETWORK_CONFIG_URL=http://localhost:4200 npm run dev`
Terminal 3: `cd cms && npm run dev`

In the browser:
1. Go to `http://localhost:3000/config`. Confirm the "Network" sidebar item is selected by
   default and a "Physical port roles" table renders above "Management network", showing all 6
   ports with their current role/interface.
2. Change `port4`'s role dropdown to `CORPORATE` and click Save (this will collide with `port5`,
   which already holds `CORPORATE` in the default config, but `network-config-service`'s
   auto-swap should demote `port5` to `SPARE` and succeed) — expected: the row updates, no
   error, and re-loading confirms `port5` now shows `SPARE`.
3. Change `port2` (HOTSPOT, VLAN `20`) to VLAN `40` — expected: a `400` error message referencing
   a subnet/VLAN collision renders inline under that row (`network-config-service`'s
   `validateZoneCompatibility` rejects VLAN `40` colliding with the Corporate subnet octet), and
   the row's role/VLAN text is unchanged, proving the failed save didn't corrupt local state.
4. Stop `network-config-service` (Ctrl-C in Terminal 1), reload `/config` — expected: the
   "Network configuration service unavailable." message renders in place of the table, and the
   rest of the page (Management network / IPTV subnet fields) still loads normally, proving the
   two data sources fail independently.

- [ ] **Step 6: Commit**

```bash
git add cms/app/hooks/useNetworkPorts.ts cms/app/components/NetworkPortRow.tsx cms/app/components/ConfigApp.tsx
git commit -m "feat(cms): live port-role table in the Network config section"
```
