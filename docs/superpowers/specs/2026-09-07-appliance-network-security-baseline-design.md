# Appliance Network Security Baseline — Design

## Context

`os-image-base-build`'s final review
(`docs/superpowers/specs/2026-08-14-os-image-base-build-design.md`, Open Items) documented two
findings, deliberately deferred because that spec's job was proving the appliance image boots and
runs the stack, not hardening default network posture:

1. `network-config-service` binds to `127.0.0.1` by default, but the Dockerized `backend` reaches
   it via `docker-compose.yml`'s `NETWORK_CONFIG_URL: http://host.docker.internal:4200` +
   `extra_hosts: host-gateway`. On the appliance's real Linux Docker (unlike Docker Desktop's own
   resolution magic), `host-gateway` resolves to the Docker bridge gateway IP, not loopback, so a
   loopback-only listener refuses the connection — the CMS's port-role UI would not work on real
   hardware.
2. No firewall rules exist before an operator configures anything via the CMS: `nftables` is
   installed but nothing enables it or stages a baseline ruleset, and `docker-compose.yml`
   publishes Postgres (5432) and the other app ports on `0.0.0.0` — reachable from any connected
   network segment, including the guest Wi-Fi this gateway exists to isolate.

This spec fixes both, scoped deliberately: it does **not** attempt to make Docker's own
port-publishing/NAT rules interact correctly with `network-config-service`'s VLAN-isolation
`nftables` rules for the app-facing ports (`backend`, `cms`, `tv-landing`, `casting-proxy`) that
are meant to be reachable from specific VLANs by design. That is a real, separate architectural
question (Docker's NAT/forwarding rules run at a different point in the kernel's packet path than
the `inet hotelgw` `forward`/`input` chains `network-config-service` generates, and can bypass
them) — see Open Items.

## Goals

- `network-config-service` reachable from the Dockerized `backend` identically on macOS Docker
  Desktop (dev) and real Linux Docker (appliance), with no TCP port exposed for this purpose at
  all.
- A real `nftables` ruleset — matching the default 6-port layout — is in effect from the moment
  `network-config-service` starts, on first boot and every subsequent boot, before any operator
  touches the CMS.
- Postgres is not reachable from outside the box; it has no legitimate external client.

## Non-goals

- Making Docker's own published-port NAT rules correctly respect `network-config-service`'s
  VLAN-isolation `nftables` rules for `backend`/`cms`/`tv-landing`/`casting-proxy` — separate,
  larger item (see Open Items).
- Any change to `network-config-service`'s validation, role, or ruleset-generation logic itself —
  this spec only changes how it's reached and when its existing ruleset-apply logic runs.
- Fleet-wide anything — single-box scope, matching `os-image-base-build`.

## 1. Unix domain socket for backend ↔ network-config-service

Replace the TCP listener with a Unix domain socket, removing the Docker-bridge-IP-resolution
dependency entirely rather than working around it.

- `network-config-service/src/index.ts`: `app.listen({ path: socketPath })` instead of
  `{ port, host }`. `NETWORK_CONFIG_SOCKET_PATH` (default
  `/run/network-config-service/network-config.sock`) replaces `NETWORK_CONFIG_PORT`/
  `NETWORK_CONFIG_HOST`. Socket file permissions set to `0666` immediately after `listen()`
  resolves — safe because reaching the socket path at all already requires either local/root
  access to the box or the explicit bind-mount below.
- `network-config-service/deploy/network-config-service.service`: add
  `RuntimeDirectory=network-config-service` (systemd creates `/run/network-config-service/` with
  correct ownership before start) and the new env var; drop the two TCP env vars.
- `docker-compose.yml`: `backend` gets a bind mount,
  `/run/network-config-service:/run/network-config-service` (host path also used for local dev,
  overridable), plus `NETWORK_CONFIG_SOCKET_PATH=/run/network-config-service/network-config.sock`.
  `NETWORK_CONFIG_URL` and the `host.docker.internal` `extra_hosts` entry are removed.
- Local dev default socket directory: `./.run/network-config-service/` at the repo root
  (gitignored), used by both the host-run `network-config-service` process and the bind-mounted
  container — same mechanism as the appliance, just a different host path.
- `backend/src/network-config-client.ts`: `fetchPorts`/`putPort` switch to
  `fetch("http://localhost" + path, { dispatcher: new Agent({ connect: { socketPath } }) })` (
  `undici`'s `Agent`, imported directly). `backend/src/network-routes.ts`'s
  `registerNetworkRoutes(app, networkConfigUrl)` becomes
  `registerNetworkRoutes(app, socketPath)`; `backend/src/index.ts` reads
  `NETWORK_CONFIG_SOCKET_PATH` instead of `NETWORK_CONFIG_URL`.
- `os-image/build.sh`'s generated appliance `docker-compose.yml` gets the same bind-mount + env
  var as the repo's own `docker-compose.yml`.
- `os-image/qemu-test.sh`'s health check changes from
  `curl http://localhost:4200/health` to
  `curl --unix-socket /run/network-config-service/network-config.sock http://localhost/health`
  (run over SSH, as today).

## 2. Baseline firewall applied on startup

`network-config-service/src/index.ts`'s bootstrap, before `app.listen()`, calls the same
`applyPortsConfig()` the `PUT /ports/:portId` handler already uses:

```
const current = await loadPortsConfig(paths.portsConfigPath); // falls back to defaultPortsConfig()
await applyPortsConfig(current, zones, runner, paths);
```

`loadPortsConfig()` already returns `defaultPortsConfig()` on `ENOENT` — exactly the first-boot,
nothing-configured-yet case — so this requires no new ruleset-generation logic. Every service
start (first boot and every reboot) applies whatever config is currently persisted, using the same
`hotelgw`/`hotelgw_nat` nftables tables the `PUT` path already uses; an operator's first real
config change cleanly replaces it, with no dual-ruleset bookkeeping.

If `applyPortsConfig()` throws at startup (missing `nft`, permissions, etc.), log and
`process.exit(1)` — consistent with how an `app.listen()` failure is already handled — rather than
serving the HTTP API with no ruleset in effect.

## 3. Postgres port publish removed

`docker-compose.yml`: remove `ports: - "5432:5432"` from the `db` service. `backend` is unaffected
— it already reaches Postgres via `db:5432` on the internal Compose network, not via the host
port.

## Testing

- `network-config-service`: new test asserting the bootstrap path calls `applyPortsConfig` with
  the loaded/default config before the socket starts accepting connections, using the existing
  `CommandRunner` test double (no real `nft`/`networkctl`). Existing 48 tests are otherwise
  unaffected — they exercise `buildApp()`/HTTP routes via `.inject()`, not the transport.
- `network-config-service`: any test currently relying on `{ port, host }` `listen()` semantics
  switches to a temp-file socket path.
- `backend`: `network-routes.test.ts` and the `network-config-client` tests switch from
  HTTP-URL-based mocking to a real ephemeral Unix socket serving canned responses in-process, so
  the `undici` `Agent`/socket-path wiring is genuinely exercised.
- `os-image/qemu-test.sh`: update the health check to the socket path (Section 1); add a new
  check, run immediately after boot before any CMS interaction, that `nft list ruleset` over SSH
  already shows the `hotelgw`/`hotelgw_nat` tables — proving the baseline applies without operator
  action.
- Mutation-test both fixes before trusting them: temporarily revert the startup-apply call in a
  scratch copy and confirm the new boot-time ruleset check fails; temporarily point the backend
  back at a fake TCP URL and confirm the socket-based client test fails without the `Agent` wiring.

## Open items (future specs, not this one)

- **Docker port-publishing vs. `nftables` VLAN isolation**: Docker's own NAT/forwarding rules for
  published container ports run at a different point in the kernel's packet path than the
  `inet hotelgw` `forward`/`input` chains `network-config-service` generates, and can bypass them.
  This means `backend`/`cms`/`tv-landing`/`casting-proxy`'s VLAN-based reachability, as designed in
  the parent spec's traffic policy, may not actually be enforced by `network-config-service`'s
  ruleset alone once Docker is in the picture. Needs its own design pass — likely involving
  Docker's `DOCKER-USER`-equivalent hook point or not publishing those ports to `0.0.0.0` at all in
  favor of a different mechanism — and real hardware to verify meaningfully, consistent with
  `network-config-service`'s existing testing story (QEMU's virtual NICs aren't a meaningful
  stand-in for physical VLAN enforcement either).
- Everything already listed as out of scope in `os-image-base-build`'s Open Items (A/B updates,
  observability, serial console, fleet secrets, hardware qualification) is unaffected by this spec
  and remains open.
