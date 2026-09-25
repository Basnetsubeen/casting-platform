# network-config-service Reachability + Baseline Firewall — Design

## Context

`docs/superpowers/specs/2026-08-14-os-image-base-build-design.md`'s final review found two
deployment-blocking issues, deliberately left unfixed there since that spec's job was proving
the OS image boots and runs the stack, not hardening default network posture:

1. `network-config-service` binds to `127.0.0.1` by default, but the Dockerized `backend`
   reaches it via `host.docker.internal`/`extra_hosts: host-gateway`. On the appliance's real
   Linux Docker (unlike this project's macOS dev/build host, or Docker Desktop generally),
   `host-gateway` resolves to the Docker bridge gateway IP, not loopback — the connection is
   refused, and the CMS's port-role UI would not work on real hardware.
2. No firewall rules exist before an operator configures anything via the CMS. `nftables` is
   installed but nothing enables it or stages a ruleset, and `docker-compose.yml` publishes
   Postgres and the other app ports on `0.0.0.0` — reachable from any connected network segment,
   including the guest Wi-Fi this gateway exists to isolate from those services.

Investigating a fix surfaced a related, deeper issue: Docker manages its own NAT/port-publishing
rules, which run at a different point in the kernel's packet path than the `nftables`
`forward`/`input` chains `network-config-service` generates — a published Docker port can bypass
VLAN-based `nftables` rules entirely, even after an operator configures port roles. This spec
deliberately does **not** solve that (see Non-goals and Open items); it is a materially bigger,
more open-ended problem that likely needs real hardware to verify, and folding it in here would
turn a bounded fix into an unbounded one.

## Goals

- Make `network-config-service` reachable from the Dockerized `backend` on real Linux Docker
  (not just Docker Desktop), without exposing it more broadly than that.
- Ensure a real, correct `nftables` ruleset is in effect from the moment the appliance boots —
  first boot and every subsequent boot — not only after an operator's first `PUT` via the CMS.
- Remove Postgres's unnecessary host-network exposure.

## Non-goals

- Making Docker's own port-publishing respect `network-config-service`'s VLAN-isolation
  `nftables` rules (the Docker-DNAT-bypass issue described above). Tracked as an open item.
- Changing which of `backend`/`cms`/`tv-landing`/`casting-proxy`'s ports are published — those
  are reachable from specific VLANs by design (parent spec's traffic policy) and are expected to
  rely on the (now always-present) `nftables` ruleset for enforcement.
- Any change to `network-config-service`'s validation, role-swap, or ruleset-generation logic —
  this spec only changes *how* backend reaches it and *when* a ruleset is applied, not what the
  ruleset contains.

## 1. Backend ↔ network-config-service: Unix domain socket

Replace the TCP `host.docker.internal` path with a Unix domain socket, bind-mounted into the
`backend` container. This sidesteps the Docker-bridge-gateway-resolution problem entirely — a
bind mount of a host directory into a container works identically on Docker Desktop and native
Linux Docker, unlike hostname resolution tricks — and never exposes the service on any network
interface at all.

**`network-config-service` side:**
- `index.ts`: `app.listen({ port, host })` → `app.listen({ path: socketPath })`, where
  `socketPath = process.env.NETWORK_CONFIG_SOCKET_PATH ?? "/tmp/network-config-service/network-config.sock"`
  (a zero-configuration local-dev default; the appliance's systemd unit overrides it to
  `/run/network-config-service/network-config.sock`).
  The `NETWORK_CONFIG_PORT`/`NETWORK_CONFIG_HOST` env vars are removed.
- Socket file permissions set to `0600` immediately after `listen()` resolves. Both
  `network-config-service` and the `backend` container connect as root (no `USER` directive in
  `backend/Dockerfile`, no Docker user-namespace remapping), so owner-only access is sufficient for
  the intended caller while denying any other local, unprivileged process on the appliance the
  ability to drive `PUT /ports/:portId` (which rewrites `nftables`/`systemd-networkd` config as
  root). An earlier draft of this spec used `0666`, reasoned to be safe because reachability was
  "already gated by filesystem access to that path" — that reasoning didn't hold in practice, since
  `/run` and its subdirectories are typically world-traversable, so `0666` really did leave the
  socket reachable by any local user, not just the intended Docker bind-mount.
- `network-config-service.service` (systemd unit): add `RuntimeDirectory=network-config-service`
  so `/run/network-config-service/` exists with correct ownership before the service starts; set
  `NETWORK_CONFIG_SOCKET_PATH` accordingly; remove the two TCP env vars.

**`backend` side:**
- `network-config-client.ts`'s `fetchPorts`/`putPort`: replace `fetch(baseUrl + path)` with
  `fetch("http://localhost" + path, { dispatcher })` using `undici`'s `Agent`, where the `Agent` is
  cached per socket path (one pool for the process lifetime, not one per call; an exported
  `closeNetworkConfigAgents()` releases them for tests).
- `registerNetworkRoutes(app, networkConfigUrl)` → `registerNetworkRoutes(app, socketPath)`;
  `backend/src/index.ts` reads `NETWORK_CONFIG_SOCKET_PATH` instead of `NETWORK_CONFIG_URL`.

**Docker Compose wiring (both `docker-compose.yml` and the appliance's generated compose file in
`os-image/build.sh`):**
- `backend` gets a bind mount whose container side is `/run/network-config-service`; the host side
  is `${NETWORK_CONFIG_SOCKET_DIR:-/tmp/network-config-service}` in the repo compose file and the
  literal `/run/network-config-service` in the appliance's generated compose file.
- `backend`'s `NETWORK_CONFIG_URL`/`extra_hosts: host.docker.internal:host-gateway` are replaced
  with `NETWORK_CONFIG_SOCKET_PATH=/run/network-config-service/network-config.sock`.
- **Local dev** (network-config-service run via `npm run dev` directly on the host, not in
  Docker): the repo compose file bind-mounts `${NETWORK_CONFIG_SOCKET_DIR:-/tmp/network-config-service}`
  (writable without root, outside the repo, so no gitignore entry) to `/run/network-config-service`
  in the container; `os-image/build.sh` bakes the appliance's compose file to the real
  `/run/network-config-service`. **Known limitation:** this cannot work through Docker Desktop on
  macOS — a container cannot connect to a Unix socket created by a macOS host process, even when
  bind-mounted (verified: `ECONNREFUSED`). The CMS Network section therefore needs Linux (the
  appliance image, or a Linux host/VM); it degrades to a 502 "service unavailable" on a Mac.
- The systemd unit also sets `RuntimeDirectoryPreserve=yes`: without it systemd deletes
  `/run/network-config-service` when the daemon stops or restarts, and the backend container's
  bind mount keeps pointing at the deleted directory, silently severing backend -> daemon until the
  container restarts. Verified by a QEMU check that restarts the daemon and re-calls it.

## 2. Baseline firewall: apply on startup, not just on PUT

`index.ts`'s bootstrap, before `app.listen()`, calls the same `applyPortsConfig()` the `PUT`
handler already uses, against `await loadPortsConfig(portsConfigPath)` — which already falls back
to `defaultPortsConfig()` on `ENOENT` (the exact "nothing configured yet" case). No new
ruleset-generation logic: this makes every service start (first boot and every reboot) apply
whatever config is currently persisted, using the same `hotelgw`/`hotelgw_nat` nftables tables an
operator's first real `PUT` will later cleanly replace.

On first boot this produces the *real* default-6-port ruleset (WAN gets DHCP + forwarding,
hotspot/corporate/trunk get their VLAN isolation) — not an empty or no-op state — closing the
pre-configuration exposure window described in finding 2.

**Belt and braces — the daemon is not the only loader.** `nftables.service` is enabled in the
image (hook `0016-enable-nftables`), so `/etc/nftables.conf` — always the last ruleset that passed
`nft -c`, because `applyPortsConfig` only renames the staged file into place after validation, and
which uses delete-then-redeclare rather than `flush ruleset` so Docker's tables are untouched — is
loaded early at boot independent of the daemon. Without it, any startup-apply failure (corrupt
`ports.json`, `networkctl` trouble, or a future validation change rejecting a saved config) would
leave the appliance crash-looping with no firewall and no way to repair it from the CMS. Verified by
a QEMU check that corrupts `ports.json`, reboots, and requires the firewall to be up while the
daemon is demonstrably down.

Failure handling: if `applyPortsConfig()` throws at startup (e.g. `nft` missing, permission
error), log and `process.exit(1)`, matching how an `app.listen()` failure is already handled —
never serve the HTTP API with no ruleset in effect. Startup-apply is skipped
on non-Linux platforms (the appliance is always Linux), so local development on macOS keeps
working with zero configuration; a warning is logged instead. On Linux it still exits 1 on failure.

## 3. Postgres exposure

Remove `ports: - "5432:5432"` from the `db` service in `docker-compose.yml`. `backend` continues
reaching it via `db:5432` on the internal Compose network; nothing on the appliance needs
host-level access to Postgres.

## Testing

- `network-config-service`: new test asserting the bootstrap path calls `applyPortsConfig` (with
  the loaded-or-default config) before `listen`, using the existing `CommandRunner` test double —
  no real `nft`/`networkctl` involved.
- `network-config-service`: existing tests using `app.listen({ port, host })` switch to a
  temp-file socket path; `.inject()`-based tests are unaffected either way.
- `backend`: `network-routes.test.ts` and the `network-config-client` tests switch their mocking
  from HTTP-URL-based to a real ephemeral Unix socket serving canned responses in-process, so the
  `undici` `Agent`/socketPath wiring is genuinely exercised.
- `os-image/qemu-test.sh`: the existing `network-config-service` health check moves to
  `curl --unix-socket /run/network-config-service/network-config.sock http://localhost/health`
  (over SSH, as today). New check: immediately after boot, before any CMS interaction, `nft list
  ruleset` over SSH shows the `hotelgw`/`hotelgw_nat` tables already present — proving the
  baseline applies without operator action.
- Mutation-test both fixes before trusting them: temporarily revert the startup-apply call in a
  scratch copy and confirm the new "ruleset present at boot" QEMU check actually fails;
  temporarily point the backend back at a fake TCP URL and confirm the socket-based client tests
  fail without the `Agent` wiring.

## Open items (future work, not this spec)

- **Docker port-publishing vs. `nftables` VLAN isolation.** Docker's own NAT/forwarding rules for
  published container ports run at a different point in the kernel's packet path than the
  `inet hotelgw`/`ip hotelgw_nat` chains `network-config-service` generates, and can bypass them.
  This means `backend`/`cms`/`tv-landing`/`casting-proxy`'s published ports may not actually
  respect VLAN-based isolation even after an operator configures port roles correctly. Needs its
  own design pass — likely involving Docker's `DOCKER-USER`-equivalent hook point or not
  publishing those ports to `0.0.0.0` at all — and real hardware to verify meaningfully, matching
  `network-config-service`'s own existing manual-verification story for real NIC behavior.
- **Baseline stopgap allowances and the per-VLAN published-port rules.** The baseline ruleset now
  allows WAN `tcp/22` and forwards traffic entering from Docker bridges (`docker0`, `br-*`) as a
  stopgap so applying it at every boot neither locks out SSH nor breaks container networking. The
  existing per-VLAN published-port forward rules match `ip daddr <opsIp>`, which never matches
  DNAT'd Docker-published ports (the post-DNAT destination is the container IP), so they currently
  over-block. The proper fix (matching `ct original ip daddr` / `ct original proto-dst`) needs its
  own design pass and real-hardware-style verification. Also, the `5432` in the Corporate rule is
  dead now that Postgres is no longer published.

## Findings from verifying on a real Linux boot (post-implementation)

Booting the built image (unmodified `os-image/qemu-test.sh`, pristine first boot) surfaced problems
no unit test could, all fixed in the image build unless listed as open below:

- **`systemd-networkd` was never enabled.** The daemon's startup apply calls `networkctl reload`,
  which failed with "Unit dbus-org.freedesktop.network1.service not found", so the daemon exited 1
  and systemd restarted it every 2 seconds (120+ times), starving the emulated CPU. Fixed by hook
  `0015-enable-networkd`. (Before this work the daemon never ran `networkctl` at boot, so the gap
  was invisible.)
- **NICs were `ens3`, not `eth0`.** The whole port model and every generated rule are keyed on
  `eth0`..`eth5`; fixed with `net.ifnames=0 biosdevname=0` on the kernel command line. Without it
  the WAN SSH allowance matched nothing.
- **Build environment:** a full Docker VM disk truncates apt downloads and surfaces as "invalid
  signature" late in the build; `build.sh` now fails fast on < 20 GB free.

## Open items added by real-boot verification

- **The appliance never applies the Prisma schema.** The backend crashes on a missing
  `public."CastSession"` table when its session-cleanup job first runs, and `tsx watch` keeps the
  container "Up" with nothing listening, so the app stack is only intermittently reachable. Earlier
  `backend /health` checks passed by catching the window before the first crash. A follow-up task
  was raised. The QEMU test's backend->daemon check therefore calls the client code inside the
  container instead of going through the backend's HTTP routes.
- **NIC naming on real hardware** is `ethN` in kernel enumeration order, which is not stable across
  boards; hardware qualification needs an explicit MAC/PCI-path -> port mapping.
- **ifupdown's `dhclient` and `systemd-networkd` both manage `eth0`.** Works in testing; the
  appliance should have a single owner.
