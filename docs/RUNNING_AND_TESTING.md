# Running and Testing the Casting Platform

This covers every piece built so far: the app stack, the network-config daemon, and the
bootable appliance OS image. See `docs/superpowers/specs/` for the design rationale behind
each piece, and the bottom of this doc for what's still incomplete or explicitly deferred.

## Architecture at a glance

```
┌─────────────────────────────────────────────────────────┐
│ CMS (Next.js, :3000) ── /  /admin  /management  /config  │
│   /config → "Network" section: port-role table           │
└───────────────┬───────────────────────────┬─────────────┘
                │                            │
                ▼                            ▼
┌───────────────────────────┐   ┌──────────────────────────┐
│ backend (Fastify, :4000)  │   │ tv-landing (:5173)        │
│  /api/*        (app)      │   │ casting-proxy (:4100)     │
└───────────┬────────────────┘  └──────────────────────────┘
            │ /api/network/*
            │ (Unix socket, bind-mounted)
            ▼
┌───────────────────────────┐   ┌──────────────────────────┐
│ network-config-service    │   │ Postgres (internal only, │
│  (host process / systemd  │   │  not published)          │
│   unit, root)             │   └──────────────────────────┘
└───────────────────────────┘
```

`backend`/`cms`/`tv-landing`/`casting-proxy`/`db` run in Docker Compose.
`network-config-service` runs directly on the host (or, on the real appliance, as a systemd
unit) — it needs root and `nft`/`networkctl`, which don't belong inside a container.

---

## 1. Full app stack (local dev)

```bash
cp .env.example .env   # first time only; edit values if you want non-default secrets
docker compose up --build
```

Then, once (or after schema changes), apply the migrations **inside the backend container**
(Postgres is not published on the host, so a host-side `npx prisma ...` cannot reach it):

```bash
docker compose exec backend npx prisma migrate deploy
```

Open:
- **CMS**: http://localhost:3000 — landing page tiles to Management / Admin / Config
- **TV app**: http://localhost:5173
- **Backend health**: http://localhost:4000/health → `{"ok":true}`

Login to any CMS section uses `ADMIN_USERNAME`/`ADMIN_PASSWORD` from `.env` (defaults to
`admin` / whatever `.env.example` has).

**Production-ish profile** (adds `restart: unless-stopped`, `NODE_ENV=production`):
```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

### Exercising the pairing flow
1. Create a room: CMS → Admin, or `POST /api/rooms` with an admin token.
2. Open the TV app for that room, note the 4-digit pairing code.
3. `POST /api/pair` with that code + a `guestDeviceId` — see `README.md`'s Pairing Flow section
   for the full sequence.

---

## 2. `network-config-service` (port-role → firewall/network config daemon)

This is what the CMS's `/config` → **Network** section talks to. It's not in Docker — it needs
to run directly on whatever host will actually own the network interfaces.

> **Do not run this on a Linux machine you care about.** On Linux, starting it (as root) applies
> a real `input policy drop` firewall keyed on `eth0`..`eth5`, deletes any existing
> `/etc/systemd/network/10-*.network`, and runs `networkctl reload` — at every start. Use the
> appliance image or a disposable Linux VM. As a non-root user on Linux it exits 1 with `EACCES`;
> only non-Linux machines (macOS) skip the apply and start normally.

```bash
cd network-config-service
npm install
npm run dev          # macOS: listens on /tmp/network-config-service/network-config.sock
```

```bash
curl --unix-socket /tmp/network-config-service/network-config.sock http://localhost/health   # {"ok":true}
curl --unix-socket /tmp/network-config-service/network-config.sock http://localhost/ports    # the 6-port default config
```

There is no TCP port: the daemon listens on a Unix domain socket (mode `0600`, root/owner only).
Override the path with `NETWORK_CONFIG_SOCKET_PATH`.

On **Linux** the daemon applies its persisted-or-default `nftables` ruleset and `networkd` files
at every start (a baseline firewall from first boot) and exits 1 if that fails. On **non-Linux**
dev machines it skips that step (logging a warning) so it still starts; `PUT /ports/:portId` will
then fail when it tries to run `nft`/`networkctl`, which is **expected** — the logic itself is
fully covered by `npm test` without touching the real system.

### Wiring it into the CMS

The Docker Compose `backend` service reaches `network-config-service` over a Unix socket,
bind-mounted from the host into the container (`/tmp/network-config-service` locally,
`/run/network-config-service` on the appliance). This is what fixed the old
`host.docker.internal` TCP path, which only worked on Docker Desktop.

**The CMS Network section works on Linux (the appliance) but not through Docker Desktop on
macOS.** Docker Desktop cannot connect from a container to a Unix socket created by a macOS host
process, even when bind-mounted (verified: the file is visible but connecting gives
`ECONNREFUSED`). On a Mac the rest of the CMS works and the Network section reports the service
as unavailable (502). To exercise it end to end, use the appliance image (section 3) or a Linux
host/VM. The socket path and client are covered by automated tests either way.

Try: change a port's role, save, and watch the row update. Try assigning a VLAN ID already used
by another port — the inline error is `network-config-service`'s own validation message,
passed through unchanged by the backend.

### Automated tests

```bash
cd network-config-service && npm test    # 61 tests
cd backend && npm test                    # 12 tests (the /api/network/* proxy + client, over a real Unix socket)
```

---

## 3. The appliance OS image (`os-image/`)

This builds an actual bootable Debian 12 disk image — Docker, the whole app stack pre-loaded,
`network-config-service`, SSH, all baked in — and boots it under QEMU to prove it really works.
**This is slow** (60–90+ minutes for a full build+boot cycle) and needs specific local tooling.

### Prerequisites
```bash
brew install qemu                 # if you don't already have qemu-system-x86_64
open -a Docker                    # Docker Desktop must be running: `docker info` should succeed
```

The build needs **at least 20 GB free inside Docker's VM disk** (`build.sh` checks this up front
and stops with a clear message). A full VM disk otherwise shows up an hour in as a misleading
apt "invalid signature" error. Stale stopped containers are the usual culprit
(`docker ps -a --size`, `docker system df`).

**Apple Silicon without Rosetta:** an Intel `qemu-system-x86_64` (e.g. from an Intel Homebrew in
`/usr/local`) and other Intel-only tools fail with `Bad CPU type in executable`. Use native arm64
tools, and if no arm64 QEMU is available, run x86 QEMU inside an arm64 Linux container and put a
small wrapper named `qemu-system-x86_64` first on `PATH` that translates the image/serial paths
into container mounts and publishes port 2222 (the test script itself needs no changes). Give the
VM several vCPUs (`-smp 4`); emulation is slow.

### Build the image

```bash
ssh-keygen -t ed25519 -f /tmp/appliance-key -N ""   # a throwaway test key, or use your own
cd "casting platform"
./os-image/build.sh \
  --authorized-keys /tmp/appliance-key.pub \
  --env-file .env.example
```

Both flags are **required** — there's no default SSH key or default app secret baked into any
build, on purpose. For an actual deployment, use a real `.env` (not `.env.example`'s
placeholder secrets) and a key you actually control.

This produces `os-image/live-build-config/live-image-amd64.img` (~13 GB, gitignored). Expect it
to take a long time — it's bootstrapping a full Debian chroot, building 4 Docker images, and
assembling a partitioned disk image under amd64 emulation if you're on Apple Silicon.

### Boot-test it

```bash
./os-image/qemu-test.sh /tmp/appliance-key
```

This boots the image for real and checks, in order: SSH reachable, password auth disabled, the
default unauthenticated console account is gone, `network-config-service` active and healthy
**over its Unix socket**, a **baseline `nftables` ruleset (`hotelgw` tables) applied at boot with no
operator action**, all 5 app containers up, backend healthy, the **real backend client reaching
`network-config-service` over the bind-mounted socket from inside the backend container**
(200 with the 6 default ports), that **deleting the baseline and restarting the daemon restores it**
(apply-on-startup, and the bind mount surviving a daemon restart), that the daemon's socket is
`0600 root`, that configuration genuinely survives a reboot (a fresh SSH connection after the
reboot, through the firewall), and that **the firewall still loads at boot when the daemon cannot
start** (a deliberately corrupted `ports.json` plus a reboot: the daemon crash-loops, yet the
`hotelgw` ruleset is up, loaded by `nftables.service` from the last-good `/etc/nftables.conf`).
`==> ALL CHECKS PASSED` means everything above is verified, not assumed.

The backend check calls the client code inside the container rather than the backend's HTTP
routes because the backend's own server process is currently unreliable on the appliance (see
"Known gaps" below).

If a step fails, the script prints diagnostic output (container status, service logs) for
whatever failed rather than just "failed."

### Manually poking at a booted image

```bash
qemu-system-x86_64 -m 2048 \
  -drive file=os-image/live-build-config/live-image-amd64.img,format=raw,if=virtio \
  -netdev user,id=net0,hostfwd=tcp::2222-:22 -device virtio-net-pci,netdev=net0 \
  -display none -daemonize -pidfile /tmp/qemu.pid

ssh -i /tmp/appliance-key -p 2222 root@localhost   # after ~30-60s for boot

# when done:
kill "$(cat /tmp/qemu.pid)"
```

---

## What's not done yet

- **A/B partition updates, health-checked switchover, rollback** — separate spec, not started.
- **Observability** (Prometheus/Grafana/Alertmanager) — separate spec, not started.
- **Serial/HDMI console** — needs real hardware to test, not started.
- **Fleet SSH key / secrets provisioning** — today's `--authorized-keys`/`--env-file` flags are
  a single-box mechanism; a fleet of these needs its own per-box identity design.
- **Hardware qualification** — no physical SKU has been picked or certified against the spec in
  `docs/superpowers/specs/2026-08-09-hotel-gateway-network-os-design.md` yet.
- **IPTV channel management, on-screen ordering menus, deeper 500-room features** — separate
  sub-project, not started.

### Known gaps found by verifying on a real Linux boot

Fixed in the network-reachability/baseline-firewall work (see
`docs/superpowers/specs/2026-09-07-network-config-reachability-and-baseline-firewall-design.md`):
`network-config-service` was unreachable from the Dockerized backend on real Linux Docker; no
firewall existed before an operator configured something; Postgres was published on the host.
Along the way a real boot also exposed that `systemd-networkd` was never enabled in the image
(the daemon crash-looped on `networkctl reload`) and that NICs were named `ens3`, not the `eth0`…
`eth5` the whole port model assumes; both are fixed in the image build.

Still open, in rough priority order:

1. **The appliance never applies the database schema.** The backend crashes on a missing
   `public."CastSession"` table once its cleanup job runs; under `tsx watch` the container stays
   "Up" with nothing listening. Earlier `/health` passes were luck. Needs its own fix (a follow-up
   task has been raised).
2. **Docker-published ports vs. the `nftables` per-VLAN rules.** *Consequence today: with the
   baseline applied, the CMS (`:3000`) and guest pairing (`:4000`/`:4100`) are not reachable from
   any LAN on the appliance; an operator can reach the CMS only through an `ssh -L` tunnel.* The generated forward rules match
   `ip daddr <ops IP>`, but Docker DNATs published ports first, so the destination is the container
   IP and those rules never match: guest/TV/corporate reachability of `:4000/:4100/:3000` is
   over-blocked, not under-blocked. The baseline currently allows all traffic entering from
   `docker0`/`br-*` and WAN `tcp/22` as a stopgap. The proper fix (matching `ct original ip daddr`
   / `ct original proto-dst`) needs its own design pass and real-hardware-style verification. The
   `5432` in the Corporate rule is dead now that Postgres is not published.
3. **NIC naming on real hardware.** `net.ifnames=0` gives `ethN` in kernel enumeration order, which
   is not stable across boards; hardware qualification needs a MAC/PCI-path to port mapping.
4. **Two network managers on one NIC.** ifupdown's `dhclient` (from live-config) and
   `systemd-networkd` both manage `eth0` on the image. It worked in testing, but the appliance
   should have exactly one owner.
5. **macOS local dev of the CMS Network section** is not possible through Docker Desktop (see
   section 2). Use the appliance image or a Linux host.
