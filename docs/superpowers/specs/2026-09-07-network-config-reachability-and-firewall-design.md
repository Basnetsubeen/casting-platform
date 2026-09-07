# Network-Config-Service Reachability + Baseline Firewall — Design

## Context

`os-image-base-build`'s final review (`docs/superpowers/specs/2026-08-14-os-image-base-build-design.md`,
Open Items) documented two findings, deliberately left unfixed there since that spec's job was
proving the image boots and runs the stack, not hardening default network posture:

1. `network-config-service` binds to `127.0.0.1` by default, but the Dockerized `backend` reaches
   it via `docker-compose.yml`'s `NETWORK_CONFIG_URL: http://host.docker.internal:4200` +
   `extra_hosts: host-gateway`. On Docker Desktop (this repo's dev/build host) that resolves to a
   usable address; on the appliance's native Linux Docker it resolves to the `docker0` bridge
   gateway, not loopback, so a loopback-only listener refuses the connection. The CMS's
   port-role UI would not actually work on real hardware until this is fixed.
2. No firewall rules exist before an operator configures anything via the CMS — `nftables` is
   installed but nothing enables it or stages a baseline ruleset, and `docker-compose.yml`
   publishes Postgres (5432) and the other app ports on `0.0.0.0`, reachable from any connected
   network segment, including the guest Wi-Fi this gateway exists to isolate.

Both are blocking before this appliance ever touches a hotel's real network.

## Goals

- `backend` can always reach `network-config-service`, regardless of Docker's per-platform
  bridge/host-gateway resolution differences — including on the appliance's real Linux Docker.
- A real `nftables` ruleset — not an empty one — is in effect from the moment
  `network-config-service` starts, on every boot, before any operator ever opens the CMS.
- Postgres is not reachable from outside the box, since nothing legitimately needs that.

## Non-goals

- Auditing or fixing whether Docker's own port-publishing/NAT machinery can bypass the
  `nftables` `forward`/`input` chains that `network-config-service` generates for the *other*
  app ports (`backend:4000`, `cms:3000`, `tv-landing:5173`, `casting-proxy:4100`), which by
  design stay reachable from specific VLANs once configured. This is a real, separate interaction
  between Docker's NAT rules and `nftables` that needs its own investigation and — like
  `network-config-service`'s `nft`/`networkctl` calls generally — likely needs real hardware to
  verify meaningfully. Recorded as a new open item below, not fixed here.
- Any change to `network-config-service`'s validation, VLAN, or role logic — this spec only
  changes how it's reached and when its ruleset first takes effect.

## 1. Backend ↔ network-config-service: Unix domain socket

Replace the TCP+`host.docker.internal` path with a Unix domain socket, bind-mounted into the
`backend` container. This removes the platform-dependent bridge-gateway-resolution problem
entirely — a bind-mounted host path behaves identically under Docker Desktop and native Linux
Docker — rather than trying to make the TCP binding address correct on every platform.

**`network-config-service`:**
- `index.ts`: `app.listen({ port, host })` → `app.listen({ path: socketPath })` (Fastify/Node
  support Unix-socket listening natively). `NETWORK_CONFIG_PORT`/`NETWORK_CONFIG_HOST` env vars
  are removed; a new `NETWORK_CONFIG_SOCKET_PATH` env var replaces them, defaulting to
  `/run/network-config-service/network-config.sock`.
- Immediately after `listen()` resolves, `chmod 666` the socket file so any container that can
  see the bind-mounted path can connect. Access control for this socket is the bind-mount itself
  (only `backend`'s container gets it) plus normal host filesystem/root access — not Unix socket
  permission bits doing anything beyond that.

**`backend`:**
- `network-config-client.ts`'s `fetchPorts`/`putPort` switch from `fetch(baseUrl + path)` to
  `fetch("http://localhost" + path, { dispatcher: new Agent({ connect: { socketPath } }) })`,
  using `undici`'s `Agent` (Node's global `fetch` is undici-backed already).
- `registerNetworkRoutes(app, networkConfigUrl)`'s second parameter becomes a socket path;
  `backend/src/index.ts` reads `NETWORK_CONFIG_SOCKET_PATH` instead of `NETWORK_CONFIG_URL`.

**`docker-compose.yml`:**
- `backend` gains a bind mount: `/run/network-config-service:/run/network-config-service`.
- `NETWORK_CONFIG_URL`/`extra_hosts` are replaced with
  `NETWORK_CONFIG_SOCKET_PATH: /run/network-config-service/network-config.sock`.
- For local dev, `network-config-service` still runs directly on the host (`npm run dev`,
  unchanged), and its default socket path becomes a repo-local, host-writable-without-root
  directory (e.g. `./.run/network-config-service/`, gitignored) rather than `/run`, so no `sudo`
  is needed for local development. Both processes read the same env var, so `docker-compose.yml`
  and a local `.env` point at the same path.

**`os-image`:**
- `network-config-service.service` gains `RuntimeDirectory=network-config-service` (creates
  `/run/network-config-service/` with correct ownership before the service starts) and sets
  `NETWORK_CONFIG_SOCKET_PATH=/run/network-config-service/network-config.sock`; the two TCP env
  vars are removed.
- The appliance's generated `docker-compose.yml` (produced by `os-image/build.sh`) gets the same
  bind mount and env var as the dev compose file above.
- `qemu-test.sh`'s existing health check moves from `curl http://localhost:4200/health` to
  `curl --unix-socket /run/network-config-service/network-config.sock http://localhost/health`
  (run over SSH, as today).

## 2. Baseline firewall: apply on every startup, not just on PUT

**`network-config-service` (`index.ts` bootstrap, before `app.listen()`):**
- Call `applyPortsConfig()` — the same function the `PUT /ports/:portId` handler already uses —
  against `await loadPortsConfig(portsConfigPath)`. `loadPortsConfig` already falls back to
  `defaultPortsConfig()` on `ENOENT`, so on a genuinely first boot this applies the real default
  6-port ruleset (WAN gets DHCP + forwarding; hotspot/corporate/trunk get their VLAN isolation),
  not a no-op. On every subsequent boot it re-applies whatever was last persisted, so a reboot
  never leaves the box unconfigured even transiently.
- Because this re-uses `applyPortsConfig()` unchanged, the generated ruleset uses the same
  `inet hotelgw`/`ip hotelgw_nat` table names the `PUT` path already uses — an operator's first
  real configuration change cleanly replaces the startup-applied one via the existing
  declare-then-delete idiom. No second ruleset or reconciliation logic is needed.
- If this call throws (e.g. `nft` missing, permission error), log and `process.exit(1)`, matching
  today's handling of an `app.listen()` failure — the service must never start serving the HTTP
  API while presenting no firewall protection at all.

**`docker-compose.yml`:**
- Remove `ports: - "5432:5432"` from the `db` service. `backend` continues reaching it via
  `db:5432` on the internal Compose network; nothing needs host-level access to Postgres.

## Testing

- `network-config-service`: new test asserting `buildApp`'s (or a new bootstrap function's)
  startup path calls `applyPortsConfig` with the loaded/default config before the app is ready to
  serve — using the existing fake `CommandRunner`, no real `nft`/`networkctl` involved.
- `network-config-service`: existing tests that assumed `app.listen({ port, host })` semantics are
  updated to use a temp-file socket path; tests using `.inject()` directly are unaffected.
- `backend`: `network-routes.test.ts` and the `network-config-client` tests switch from
  HTTP-URL-based mocking to a real ephemeral Unix socket serving canned responses in-process, so
  the `undici` `Agent`/socket-path wiring is genuinely exercised.
- `os-image/qemu-test.sh`: update the existing network-config-service check to hit the socket, and
  add a new check run immediately after boot, before any CMS interaction: `nft list ruleset` over
  SSH shows the `hotelgw`/`hotelgw_nat` tables already present.
- Mutation-test both fixes before trusting them: temporarily revert the startup-apply call in a
  scratch copy and confirm the new "ruleset present at boot" QEMU check fails; temporarily point
  the backend's client at a fake TCP URL and confirm the socket-based client tests fail without
  the `Agent` wiring.

## Open items (future specs, not this one)

- **Docker NAT vs. `nftables` forward/input chain interaction**: whether Docker's own port
  publishing for `backend`/`cms`/`tv-landing`/`casting-proxy` can bypass the VLAN-scoped
  `nftables` rules `network-config-service` generates for those ports once an operator
  configures them. Needs its own investigation, and likely real hardware to verify meaningfully.
- Everything already listed as an open item in `2026-08-14-os-image-base-build-design.md`
  (A/B updates, observability, serial console, fleet key provisioning) remains unstarted and
  unaffected by this spec.
