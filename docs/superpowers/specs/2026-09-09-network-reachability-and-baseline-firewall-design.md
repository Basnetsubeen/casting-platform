# Network Reachability & Baseline Firewall Fix — Design

## Context

The `os-image-base-build` spec's final review (see its Open Items,
`docs/superpowers/specs/2026-08-14-os-image-base-build-design.md`) found two issues that block
any real hardware/network deployment, deliberately left unfixed there since that spec's job was
proving the image boots and runs the stack, not hardening default network posture:

1. `network-config-service` binds to `127.0.0.1` by default, but the Dockerized `backend` reaches
   it via `docker-compose.yml`'s `NETWORK_CONFIG_URL: http://host.docker.internal:4200` +
   `extra_hosts: host-gateway`. On the appliance's real Linux Docker (unlike Docker Desktop, which
   has its own resolution magic), `host-gateway` resolves to the Docker bridge gateway IP, not
   loopback — so the connection is refused and the CMS's port-role UI does not work.
2. No firewall rules exist before an operator configures anything via the CMS: `nftables` is
   installed but nothing enables it or stages a baseline ruleset, and `docker-compose.yml`
   publishes Postgres (5432) and the other app ports on `0.0.0.0`, reachable from any connected
   network segment — including the guest Wi-Fi this gateway exists to isolate from everything else.

This spec fixes both, scoped deliberately: while investigating, it became clear Docker's own
NAT/port-publishing rules run at a different point in the kernel's packet path than the
`nftables` `forward`/`input` chains `network-config-service` generates, and can bypass them
entirely — a well-known Docker+nftables interaction. Whether that undermines the VLAN isolation
`network-config-service` is designed to enforce, even *after* an operator configures it, is a
deeper question than these two findings, and is explicitly out of scope here (see Non-goals).

## Goals

- `network-config-service` is reachable from the Dockerized `backend` on real Linux Docker, not
  just Docker Desktop, without exposing it more broadly than that.
- A real `nftables` ruleset is in effect from the moment the appliance boots — before any operator
  touches the CMS — using the same default 6-port layout `network-config-service` already ships.
- Postgres is no longer reachable from outside the box; it never needed to be.

## Non-goals

- Making Docker's own port-publishing rules defer to `network-config-service`'s `nftables` chains
  (e.g. via `DOCKER-USER`-equivalent hooks). This is a real, separate architectural question about
  whether VLAN isolation holds for Docker-published ports *after* configuration, not just before
  it — it needs its own design pass and likely real hardware to verify, consistent with
  `network-config-service`'s own testing story. Flagged as a new Open Item below.
- Changing which app ports (`backend:4000`, `cms:3000`, `tv-landing:5173`, `casting-proxy:4100`)
  are published — they're meant to be reachable from specific VLANs per the parent design's
  traffic policy, and are left as-is.

## 1. Unix domain socket for backend ↔ network-config-service

Rather than chase the right IP/interface for backend→network-config-service TCP traffic (fragile:
Compose's default bridge subnet is dynamically assigned, and `host.docker.internal` resolution
differs between Docker Desktop and real Linux Docker), `network-config-service` moves to a Unix
domain socket. No TCP port is exposed for this at all, and a bind-mounted socket file behaves
identically on Docker Desktop and native Linux Docker — the same mechanism that caused the
original bug can't recur.

**`network-config-service`:**
- `index.ts`: `NETWORK_CONFIG_SOCKET_PATH` (default `/run/network-config-service/network-config.sock`)
  replaces `NETWORK_CONFIG_PORT`/`NETWORK_CONFIG_HOST`. `app.listen({ path: socketPath })` replaces
  `app.listen({ port, host })` (Fastify/Node support Unix-socket listening natively).
- Socket file permissions set to `0666` immediately after `listen()` resolves — simplest option,
  safe because reaching the socket at all already requires filesystem access to that exact path
  (only reachable via the bind-mount below, or local/root access to the box).

**Docker Compose (`docker-compose.yml` and the appliance's generated compose file in
`os-image/build.sh`):**
- `backend` gains a bind mount: host `/run/network-config-service` → container
  `/run/network-config-service`, plus `NETWORK_CONFIG_SOCKET_PATH=/run/network-config-service/network-config.sock`.
  `NETWORK_CONFIG_URL` and the `extra_hosts` entry are removed.
- Local dev (network-config-service run via `npm run dev` on the host) uses the same pattern with
  a host-writable, gitignored default directory (e.g. `./.run/network-config-service/` in the repo
  root), overridable via the same env var for both processes.

**Backend client code:**
- `network-config-client.ts`'s `fetchPorts`/`putPort` switch from `fetch(baseUrl + path)` to
  `fetch("http://localhost" + path, { dispatcher: new Agent({ connect: { socketPath } }) })`,
  using `undici`'s `Agent` (already available — it underlies Node's built-in `fetch`).
- `registerNetworkRoutes(app, networkConfigUrl)`'s second parameter becomes a socket path;
  `backend/src/index.ts` reads `NETWORK_CONFIG_SOCKET_PATH` instead of `NETWORK_CONFIG_URL`.

**os-image:**
- `network-config-service.service` gains `RuntimeDirectory=network-config-service` (creates
  `/run/network-config-service/` with correct ownership before the service starts) and the new
  socket-path env var; the two TCP env vars are removed.
- `qemu-test.sh`'s existing health check changes from `curl http://localhost:4200/health` to
  `curl --unix-socket /run/network-config-service/network-config.sock http://localhost/health`
  (run over SSH, as today).

## 2. Baseline firewall (apply-on-startup)

`network-config-service` already has `applyPortsConfig()` (used today only by the `PUT` handler)
and `loadPortsConfig()` (which already falls back to `defaultPortsConfig()` — the real 6-port
WAN/Hotspot/VLAN-Trunk/Corporate/Spare layout — on `ENOENT`, i.e. "nothing configured yet"). The
fix is entirely in `index.ts`'s bootstrap: before `app.listen()`, call

```
const config = await loadPortsConfig(portsConfigPath);
await applyPortsConfig(config, zones, runner, paths);
```

using the same `zones`/`runner`/`paths` passed to `buildApp()`. This runs on *every* service
start — first boot and every reboot — so a real ruleset (the default layout's, until an operator
changes it) is in effect from the moment the daemon comes up, not just after the first `PUT`.
Because it reuses `applyPortsConfig()` unchanged, it generates the same `hotelgw`/`hotelgw_nat`
nftables tables the `PUT` handler already produces — an operator's first real configuration change
cleanly replaces the baseline via the existing declare-then-delete logic, no dual-ruleset
bookkeeping needed.

**Failure handling:** if `applyPortsConfig()` throws at startup (e.g. `nft` missing, permission
error), log and `process.exit(1)` — matching how an `app.listen()` failure is already handled —
rather than serving the HTTP API with no ruleset in effect, which would silently reopen the exact
gap this fix closes.

## 3. Postgres port exposure

Remove `ports: - "5432:5432"` from the `db` service in `docker-compose.yml` entirely. `backend`
continues reaching it via `db:5432` on the internal Compose network, which never depended on the
host-published port. Nothing on the appliance needs host-level access to Postgres.

## Testing

- `network-config-service`: new test asserting the bootstrap path calls `applyPortsConfig` with
  the loaded (or default) config before `listen`, using the existing `CommandRunner` test double —
  no real `nft`/`networkctl` involved. Existing 48 tests are otherwise unaffected (they exercise
  `buildApp()`/HTTP routes directly, not the transport). Tests that previously relied on
  `app.listen({ port, host })` switch to a temp-file socket path.
- `backend`: `network-routes.test.ts` and the `network-config-client` tests switch their mocking
  from HTTP-URL-based to a real ephemeral Unix socket serving canned responses in-process, so the
  `undici` `Agent`/socket-path wiring is genuinely exercised.
- `os-image/qemu-test.sh`: update the existing health check to hit the socket; add a new check
  immediately after boot (before any CMS interaction) that `nft list ruleset` over SSH already
  shows the `hotelgw`/`hotelgw_nat` tables — proving the baseline applies without operator action.
- Mutation-test both fixes before trusting them: temporarily revert the startup-apply call in a
  scratch copy and confirm the new "ruleset present at boot" QEMU check fails; temporarily point
  the backend back at a fake TCP URL and confirm the socket-based client tests fail without the
  `Agent` wiring.

## Open items (future specs, not this one)

- **Docker port-publishing vs. `nftables` VLAN isolation.** Docker's own NAT/forwarding rules for
  published container ports run at a different point in the kernel's packet path than the
  `inet hotelgw` `forward`/`input` chains `network-config-service` generates, and can bypass them.
  Whether this undermines VLAN isolation for `backend`/`cms`/`tv-landing`/`casting-proxy`'s
  published ports even after an operator configures the appliance is unresolved and needs its own
  design pass — likely involving Docker's `DOCKER-USER`-equivalent hook points — and real hardware
  to verify meaningfully, consistent with `network-config-service`'s own testing story.
