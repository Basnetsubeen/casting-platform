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
│  /api/network/* (proxy) ──┼──▶│ network-config-service    │
└───────────┬────────────────┘  │   (:4200, host-only)      │
            ▼                   └──────────────────────────┘
┌───────────────────────────┐
│ Postgres (:5432)          │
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

Then, once (or after schema changes):

```bash
cd backend
npm install
npx prisma migrate dev --name init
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

```bash
cd network-config-service
npm install
npm run dev          # listens on 127.0.0.1:4200
```

```bash
curl http://localhost:4200/health          # {"ok":true}
curl http://localhost:4200/ports           # the 6-port default config
```

`PUT /ports/:portId` will actually try to run `nft`/`networkctl` — on a non-Linux dev machine
(or without root) those calls fail, which is **expected**; the logic itself is fully covered by
`npm test` without touching the real system.

### Wiring it into the CMS locally

The Docker Compose `backend` service already points at
`NETWORK_CONFIG_URL=http://host.docker.internal:4200` with the matching `extra_hosts` entry —
this works out of the box on Docker Desktop (macOS/Windows). Just start
`network-config-service` (above) alongside `docker compose up`, then open CMS → `/config` →
Network: you'll see the live 6-port table, backed by the real service.

Try: change a port's role, save, and watch the row update. Try assigning a VLAN ID already used
by another port — the inline error is `network-config-service`'s own validation message,
passed through unchanged by the backend.

### Automated tests

```bash
cd network-config-service && npm test    # 48 tests
cd backend && npm test                    # 10 tests (the /api/network/* proxy + client)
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
default unauthenticated console account is gone, `network-config-service` active and healthy,
all 5 app containers up, backend healthy, and — by writing a marker file and rebooting — that
configuration genuinely survives a reboot. `==> ALL CHECKS PASSED` means everything above is
verified, not assumed.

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

### Documented blockers before any real hardware/network deployment

Found during the OS image's final review; deliberately left unfixed there since that spec's job
was proving the pipeline boots, not hardening default network posture:

1. `network-config-service` binds to `127.0.0.1` by default, but the Dockerized `backend`
   reaches it via `host.docker.internal`/`host-gateway` — on the appliance's real Linux Docker
   (unlike Docker Desktop, which has its own resolution magic), that resolves to the Docker
   bridge gateway, not loopback, so the connection is refused. The CMS's port-role UI would not
   actually work on real hardware until this is fixed.
2. No firewall rules exist before an operator configures anything via the CMS — `nftables` is
   installed but nothing enables it or stages a baseline ruleset, and Postgres/the app ports are
   published on `0.0.0.0`, reachable from any connected network segment.

Both are recorded in `docs/superpowers/specs/2026-08-14-os-image-base-build-design.md`'s Open
Items and need their own design pass before this appliance ever touches a hotel's real network.
