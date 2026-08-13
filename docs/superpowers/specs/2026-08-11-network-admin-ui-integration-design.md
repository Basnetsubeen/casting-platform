# Network Admin UI + Backend API — Design

## Context

`network-config-service` (previous work, merged into `main`) already generates
`systemd-networkd`/`nftables` config from a 6-port role model (WAN / Hotspot / VLAN Trunk /
Corporate / Spare) and exposes `GET`/`PUT /ports` over a local HTTP API. Nothing in the existing
casting-platform app (`backend`/`cms`) can reach it yet — the only way to change a port's role
today is a raw HTTP call directly to the service.

This is the next increment of sub-project 1 ("Network architecture + custom OS") from
`docs/superpowers/specs/2026-08-09-hotel-gateway-network-os-design.md`, wiring the already-built
service into the CMS admin experience per that spec's Section 5, so a hotel installer can
actually use it.

Broader context: the platform is pre-launch (zero hotels live yet), with an eventual goal of
managing thousands of 500+-room properties as a fleet. That fleet/multi-tenant control-plane
layer is deliberately **not** part of this spec — it needs the single-box foundation to exist
first. This piece doesn't do anything that would make that later integration harder (see
Non-goals).

## Goals

- Let a hotel installer/admin assign each of the appliance's 6 physical ports a role, mode, and
  VLAN ID(s) from the CMS, instead of calling `network-config-service`'s HTTP API directly.
- Route all access to `network-config-service` through `backend`'s existing admin-JWT auth
  (`verifyAdmin`), so the network layer isn't a separate, unauthenticated attack surface.
- Surface `network-config-service`'s own validation errors (VLAN collisions, role uniqueness,
  etc.) directly to the installer, without re-implementing that logic in the frontend.

## Non-goals

- Firewall-policy read-only view, HA failover status, Grafana links in the CMS — deferred until
  HA and observability are actually built (per the parent spec's Section 5). No placeholders
  shipped for these.
- Fleet/multi-tenant management (managing many properties centrally) — future sub-project, out
  of scope here.
- Changing `network-config-service` itself — it's already built, reviewed, and merged; this spec
  only adds callers.
- Automated UI tests for `cms` — no test infrastructure exists there today; verified manually in
  the browser, consistent with the rest of the CMS codebase.

## 1. Backend: `/api/network/*` route group

Added directly to `backend/src/index.ts`, following the existing single-file Fastify convention
used by every other route group in this file — not split into new files, to match the current
backend structure.

- **`GET /api/network/ports`** — `preHandler: verifyAdmin`. Proxies to
  `GET ${NETWORK_CONFIG_URL}/ports`. Returns the `PortsConfig` JSON body as-is on success; `502`
  with a generic message if the request fails (connection refused/timeout — expected in local
  dev when `network-config-service` isn't running).
- **`PUT /api/network/ports/:portId`** — `preHandler: verifyAdmin`. Forwards the request body
  unchanged to `PUT ${NETWORK_CONFIG_URL}/ports/:portId`. Passes `network-config-service`'s
  response straight through verbatim, whatever status/body it returns — `200` + updated config,
  `400` + validation message(s), `404` for an unknown `portId`, or `500` if it hit an unexpected
  internal error. `502` is reserved for backend's own case: the service was unreachable
  (connection refused/timeout), not something `network-config-service` itself returned.
- New env var `NETWORK_CONFIG_URL`, default `http://localhost:4200` (matches
  `network-config-service`'s own default port). In `docker-compose.yml`, set it to
  `http://host.docker.internal:4200` and add `extra_hosts: ["host.docker.internal:host-gateway"]`
  to the `backend` service — the same "container reaches a host-level service" shape the real
  appliance uses in production (`network-config-service` runs as a root systemd unit on the
  host; `backend` runs in its Docker container).

### Testing

First Vitest suite in `backend` (new devDependency, minimal `vitest.config.ts`, scoped only to
these two routes — the rest of `index.ts` stays untested, matching current backend convention).
Mock the outbound call to `network-config-service`. Cases: successful `GET`, successful `PUT`,
`PUT` with a `400` passed through verbatim, `PUT` with a `404` passed through, `GET`/`PUT` with a
connection failure → `502`.

## 2. CMS: Network section

**Correction from initial draft:** `cms/app/components/ConfigApp.tsx` already has a `/config`
route with a sidebar section literally named "Network" (`section === "network"`, and the
default-selected one) — currently free-text `managementNetwork`/`iptvNetwork` fields saved to
`site-config` that explicitly do **not** apply anything to the OS (per the UI's own copy:
"Apply network changes on the host OS separately"). This is the section this work belongs in;
building a separate new top-level route would leave two confusingly-named "Network" entry
points. No new route, no new `PortalHome` tile, no `AdminApp`/`ManagementApp` nav changes.

Add a new "Physical port roles" block to the existing `section === "network"` case in
`ConfigApp.tsx` (alongside the existing "Management network" / "IPTV / guest subnet" blocks,
which stay as-is — removing them isn't needed for this goal and is out of scope).

New hook `cms/app/hooks/useNetworkPorts.ts`, mirroring `useSiteConfig.ts`'s shape (fetch on
mount, track loading/saving/error state) but calling the new backend routes instead of
site-config:

- On load, calls `GET /api/network/ports` and renders a table of the 6 ports (`portId`,
  `interfaceName`, role, mode, VLAN IDs).
- Each row: a role `<select>` (WAN / Hotspot / VLAN Trunk / Corporate / Spare) and a VLAN ID
  input, shown only for roles that take one (Hotspot/Corporate: single VLAN; VLAN Trunk:
  multiple, comma-separated). Mode (Access/Trunk) is derived from role, not separately editable —
  matches `network-config-service`'s own validation, where role determines the expected mode.
- Save per row via `PUT /api/network/ports/:portId` (not a bulk save) — matches
  `network-config-service`'s single-port API and its server-side auto-swap semantics for role
  reassignment.
- On `400`, show the server's validation message inline near the row. On `502`, show a banner:
  "Network configuration service unavailable" — expected when running the CMS against a dev
  backend without `network-config-service` up, or off the physical appliance.

## Error handling

- `backend` never interprets or rewrites `network-config-service`'s validation messages — it
  passes them through, keeping `validate.ts` the single source of truth for what's a legal port
  configuration.
- `cms` does no client-side replication of role/VLAN validation rules; the round-trip to the
  server is the source of truth, consistent with how the rest of the CMS already defers
  validation to `backend`.

## Testing summary

- `backend`: automated (Vitest, scoped to the new routes, per Section 1).
- `cms`: manual browser verification (dev server, exercise the golden path — load ports, change
  a role, trigger a VLAN-collision error, confirm the message renders — before calling this
  done). No new automated UI tests.

## Open items (future sub-projects, not this spec)

- Fleet/multi-tenant control plane (managing thousands of properties centrally) — sequenced
  after the single-box foundation is complete; see
  `docs/superpowers/specs/2026-08-09-hotel-gateway-network-os-design.md` for the sub-project
  ordering this continues.
- Firewall-policy view, HA failover status, Grafana links in the CMS Network section — deferred
  until HA/observability actually exist.
