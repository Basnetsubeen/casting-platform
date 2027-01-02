# Running and Testing the Casting Platform

For the guest controller at `/tablet`, see [Room iPads, hardware mapping and Single App Mode](../ipad/README.md).

This covers every piece built so far: the app stack, the network-config daemon, the
device manager, and the bootable appliance OS image. See `docs/superpowers/specs/` for the design rationale behind
each piece, and the bottom of this doc for what's still incomplete or explicitly deferred.

## Architecture at a glance

```
┌─────────────────────────────────────────────────────────┐
│ CMS (Next.js, :3000) ── / /casting /iptv /security /system │
│                          /config                         │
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

Both frontend images copy source during the build. Changes on disk do not appear in an existing container, even with the CMS development server running. To refresh only the local frontends from the repository root, run `docker compose up -d --no-deps --build cms tv-landing`. This leaves the existing API, database and casting proxy running. Check the CMS at `/config` and `/management`, casting at `http://localhost:5173/?room=201` and TV home at `http://localhost:5173/?view=tv&room=201`. Substitute a configured test room. Reload open tabs after the build. The central fleet console uses its own hub deployment as described in [FLEET.md](FLEET.md).

The TV app container serves a production build through nginx. For hot reload, run it on the host instead:
`cd tv-landing && npm install && npm run dev` (still on port 5173; stop the container first). The
pairing page's "Fill code from API" helper only appears when built with `VITE_PAIR_DEV_TOOLS=1`.

Login to any CMS section uses `ADMIN_USERNAME`/`ADMIN_PASSWORD` from `.env` (defaults to
`admin` / whatever `.env.example` has).

**Production-ish profile** (adds `restart: unless-stopped`, `NODE_ENV=production`):
```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

### Accounts and roles

The console has named accounts, each with one role. The backend checks the role's permissions on
every request and reloads the account each time, so disabling someone or changing their role
takes effect on their next click.

| Role | Can do |
|---|---|
| Administrator | Everything, including users and the audit log |
| IT technician | Devices (view, control, add/remove), network ports, configuration, system status |
| Front desk | Guests and rooms, system status, view devices and run actions on them |
| Content editor | Menus, pages, announcements, services, schedules, media, landing screen |
| Viewer | System status and devices, read-only |

- **First start:** when there are no accounts, the backend creates an Administrator from
  `ADMIN_USERNAME` / `ADMIN_PASSWORD`. After that those variables are ignored; change the
  password from the console's account menu.
- **Sign-in rules:** passwords need 10 or more characters; 5 wrong passwords lock the account for
  15 minutes (an Administrator can unlock it sooner). The last active Administrator can't be
  disabled or demoted.
- **Audit log:** every change made through the console and every sign-in attempt, under
  System → Audit log.
- **Lost every Administrator password:** on the box, as root,

  ```bash
  docker exec -i $(docker ps -q --filter name=backend) npx tsx src/reset-admin.ts admin
  ```

  then type a new password. Locally, `docker compose exec backend npx tsx src/reset-admin.ts admin`.

### Exercising the pairing flow
1. Create a room: **Rooms and iPads → Guests and rooms**, or `POST /api/rooms` with an admin token.
2. Open the TV app for that room, note the 4-digit pairing code.
3. `POST /api/pair` with `roomNumber`, `pairingCode` and `guestDeviceId` — see `README.md`'s Pairing Flow section
   for the full sequence.

---

## 2. `network-config-service` (port-role → firewall/network config daemon)

This is what **Network** in the console talks to. It's not in Docker — it needs
to run directly on whatever host will actually own the network interfaces.

> **Do not run this on a Linux machine you care about.** On Linux, starting it (as root) applies
> a real `input policy drop` firewall keyed on `port1`..`port6`, deletes any existing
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
as unavailable (502). To exercise it end to end, use the appliance image (section 4) or a Linux
host/VM. The socket path and client are covered by automated tests either way.

Try: change a port's role, save, and watch the row update. Try assigning a VLAN ID already used
by another port — the inline error is `network-config-service`'s own validation message,
passed through unchanged by the backend.

### Automated tests

```bash
cd network-config-service && npm test
cd backend && npm test                    # roles, sign-in, audit, route permissions, and the network/device proxies over real Unix sockets
```

The switches on each network (on, DHCP, captive portal and NAT) are tried on a real kernel with real clients. This needs Docker and takes about a minute:

```bash
cd network-config-service
npx tsx test/print-switches.mts /tmp/sw
docker run --rm --privileged -v /tmp/sw:/c:ro -v "$PWD/test/switches.sh:/t.sh:ro" debian:12-slim timeout 170 bash /t.sh
```

`test/auto-lines.sh` does the same for internet lines: a real PPPoE provider on a VLAN and a DHCP modem, which back each other up. `test/network-sockets.sh` puts one network on a trunk and two more ports, with real DHCP clients. `test/containers.sh` puts containers on the gateway's networks with a real Docker and firewall, moves them and cuts the power. Their first lines hold the commands.

---

## 3. `device-manager` (TVs and Cast dongles)

A second host-native service, built the same way as `network-config-service`: Fastify on a Unix
socket (`/run/device-manager/device-manager.sock` on the appliance), a systemd unit, and an
admin-only pass-through in the backend at `/api/dm/*`. It keeps the inventory of in-room devices,
checks each one every 30 s, and runs remote actions.

| Platform | How it's controlled | What works |
|---|---|---|
| Chromecast (gen 1–3, Ultra) | Google Cast v2 on :8009, `eureka_info` on :8008 | status, now playing, volume, mute, stop casting, launch app; reboot only on older firmware |
| Android / Google TV (TVs with Cast built in, Chromecast with Google TV, Google TV Streamer) | Cast as above plus network ADB on :5555 | all of the above plus power, reboot, keys, input source, launch app, foreground app, logs, screenshot |
| Samsung Tizen, LG webOS, Philips | network reachability | monitored only; the vendor hospitality APIs aren't integrated yet and the console says so |
| Other | ping | monitored only |

Android TVs need **Developer options → Network debugging** turned on once, and the first
connection shows an "Allow debugging" prompt on the TV that someone has to accept (tick "Always
allow"). The gateway's ADB key lives in `/var/lib/device-manager/.android`, so it survives
restarts. Diagnostics tells the admin exactly this when the TV refuses.

**Console:** *Rooms and devices → All devices*: inventory with search and filters, bulk refresh/wake/standby/reboot,
a detail drawer (overview, control, diagnostics, activity), network discovery and the activity log.
The *Overview* home shows fleet health and what needs attention.

**CLI:** `hotelctl` on the appliance (over SSH), same API: `hotelctl summary`, `hotelctl devices
--status offline`, `hotelctl diag 321`, `hotelctl action 321 screenshot --out s.png`, and
`hotelctl --help` for the rest. Every command takes `--json`. For the device itself, use the [command line in the console](CONSOLE.md#command-line).

### Running it locally

```bash
cd device-manager && npm install && npm run build
DEVICE_MANAGER_TCP_PORT=4300 node dist/index.js      # socket in /tmp/device-manager, plus TCP for Docker Desktop
DEVICE_MANAGER_URL=http://host.docker.internal:4300 docker compose up -d backend
DEVICE_MANAGER_SOCKET_PATH=/tmp/device-manager/device-manager.sock node dist/cli.js summary
```

`DEVICE_MANAGER_TCP_PORT` exists only because Docker Desktop on macOS can't connect to a host
Unix socket (see the note above). Leave it unset on Linux and on the appliance; the compose file
bind-mounts the socket directory instead. Install `adb` (`brew install android-platform-tools`)
to control Android TVs from a Mac.

### Automated tests

```bash
cd device-manager && npm test    # Cast framing, ADB parsing, mDNS TXT, status rules, the HTTP API
cd backend && npm test           # includes the /api/dm pass-through (auth, forwarding, 502)
```

Tried on 2 January 2027 with a real Chromecast and a real Android TV: status, discovery, the
casting test, [the hotel's page on the idle Chromecast](PROPERTY_NETWORK_AND_CASTING.md#the-hotels-page-on-an-idle-chromecast),
live channels through the stock Cast player, and on the TV its details, the app on
screen, a key press and a screenshot. Not yet tried on them: power, restart and input source, and the
TV page in the TV's own browser.

### Real devices on Docker Desktop

`docker-compose.real-devices-local.yml` runs the device manager with `adb`, so the console shows
the TVs and Chromecasts on your own network. While it is on, the pretend devices are hidden. Add it
last, with your computer's network address:

```bash
CAST_TEST_HOST=$(ipconfig getifaddr en0) docker compose -f docker-compose.yml -f docker-compose.appliance-local.yml -f docker-compose.real-devices-local.yml up -d --build real-devices-local backend
```

- Add each device by its address. Docker Desktop doesn't pass on multicast, so **Find devices** finds nothing here.
- Leave the room empty, or the hotel's automations can act on the device, such as switching off a TV in an empty room.

---

## 4. Guest Wi-Fi and captive portal (`portal-service`)

Guests on the gateway's HOTSPOT port (subnet `10.10.20.0/24`) get an address from dnsmasq and
are held at a sign-in page until they accept the terms (free plan) or type an access code.
`portal-service` is a third host-native root service on a Unix socket
(`/run/portal-service/portal.sock`). It owns the nftables table `inet hotelgw_portal` (the
allowlist of MAC + IP pairs, the DNAT of port 80 to the redirect responder on 8080), the `tc`
speed limits per device, and dnsmasq. It starts blocked: the empty allowlist loads before dnsmasq
hands out the first address. The backend decides who is allowed and pushes the list every 60 s and
right after each sign-in, revoke or disconnect; it also turns the traffic counters into daily usage
(kept 90 days).

Two safeguards keep this fail-closed and keep guests online. `portal-block.service` loads a
drop-all-guest-forwarding table at boot, before the gateway firewall opens forwarding; portal-service
replaces it when it starts. portal-service also saves the last list in `/var/lib/portal-service` and
restores it after a restart, so signed-in guests aren't cut off while it waits for the backend.

**Guest page:** the TV app at `?view=portal` (`http://<gateway>:5173/?view=portal`). Phones open
it by themselves through DHCP option 114 (RFC 8908) or the port-80 redirect.

**Console:**
- *Guest gateway → Plans* (IT): speed, devices per guest, length; one plan is the free plan.
- *Guest gateway → Captive portals* (IT): name, logo, photo, colour, font, texts and
  sign-in options, with a live phone preview.
- *Guest gateway → Access codes* (front desk): create guest codes in batches or one
  shared code with dates, print cards (2 per row on A4), revoke, add time.
- *Guest gateway → Guest devices* and *Usage* (front desk and IT): disconnect a
  device, change its speed, traffic by day, code and device.

### Running it locally

`PORTAL_DRY_RUN=1` replaces nft, tc and dnsmasq with a fake that logs what it would run, and
answers every device lookup with a made-up MAC derived from the IP, so the whole flow works on a Mac.

```bash
cd portal-service && npm install && npm run build
PORTAL_DRY_RUN=1 PORTAL_SERVICE_TCP_PORT=4310 PORTAL_RESPONDER_PORT=8088 PORTAL_STATE_DIR=/tmp/portal-state PORTS_CONFIG_PATH=/nonexistent node dist/index.js
PORTAL_SERVICE_URL=http://host.docker.internal:4310 docker compose up -d --build backend cms tv-landing
docker compose exec backend npx prisma migrate deploy
```

Then add a plan in the console, mark it free, open `http://localhost:5173/?view=portal` and sign in.
As with `device-manager`, the TCP port exists only for Docker Desktop on macOS.

### Automated tests

```bash
cd portal-service && npm test    # nft/dnsmasq/tc generators, lease and counter parsers, the enforcer, the HTTP API
cd backend && npm test           # code rules, the store, the reconciler, /api/portal and /api/wifi
cd network-config-service && npm test   # hotspot firewall accepts DNS and the 8080 responder
```

`os-image/qemu-test.sh` boots the image with a second, isolated NIC as the hotspot port and checks
the service, the nft table, dnsmasq, the 302 redirect, an allowlist push with its tc classes, and
that a port re-apply keeps the allowlist. Not yet verified with a real phone on a real hotspot port.

---

### Security gateway (`security-service`)

The **Drills** workflow on GitHub runs `security-service/test/packets.sh` and the firewall drill when you push a `drill/…` branch or start it by hand. Prefer it: with 4 GB for Docker the engine can stop other containers. If you must run it locally, run one part at a time. All of them together ran out of memory on 2026-12-26, and `guard` failed without a fault.

App control and threat blocking. What it does and its limits: [SECURITY_GATEWAY.md](SECURITY_GATEWAY.md). To see the console page on a Mac, run it without touching the firewall:

```bash
cd security-service && npm install && npm run build
SECURITY_DRY_RUN=1 SECURITY_SERVICE_TCP_PORT=4340 SECURITY_SERVICE_SOCKET_PATH=/tmp/security.sock SECURITY_EVENTS_SOCKET_PATH=/tmp/security-events.sock SECURITY_STATE_DIR=/tmp/security-state PORTS_CONFIG_PATH=/nonexistent node dist/index.js
```

Then start the backend with `SECURITY_SERVICE_URL=http://host.docker.internal:4340`. For real traffic, run `bash test/packets.sh` (needs Docker, about a minute after the first build). The appliance boot test also checks that inspection is off by default, starts for an app rule and stops cleanly.

---

### Status light, ports and reset button (`device-status`)

What it does and how to run it without hardware: [DEVICE_STATUS.md](DEVICE_STATUS.md).

### System updates (`hotel-update`)

`bash os-image/tests/update/run.sh` runs the update service in a container with a real systemd: a wrong file, a full download with a real signature, a stopped release and the restart. It takes about 20 seconds after the first build and also runs in CI.

### Guest test (`hotel-guest-check`) and switch power

`npm ci --prefix network-config-service`, then `bash os-image/tests/guest-check/run.sh`, runs the pretend guest against the real firewall rules and address service in a container, with working and broken networks. It takes about a minute and runs in CI.

For an offline appliance check, use a raw Aurora ext4 test root, its matching kernel and initrd, and a host with Python 3 and QEMU x86-64. Run the following from the repository root after installing the network and portal service dependencies.

```sh
fixture=$(mktemp -d)
node --import ./network-config-service/node_modules/tsx/dist/loader.mjs os-image/tests/guest-check/print.mts "$fixture"
python3 -B os-image/tests/guest-check/qualify.py "$ROOT_EXT4" "$KERNEL" "$INITRD" "$fixture"
```

By default the test uses the packaged guest monitor. Append `--candidate os-image/live-build-config/config/includes.chroot/usr/local/sbin/hotel-guest-check` to evaluate a change before packaging. The guest boots a temporary snapshot with no network card. It uses the kernel and a test shell, generated gateway rules, dnsmasq and local HTTP and TLS fixtures. It verifies both networks, removes certificate trust, restores it, takes down the portal, restores it and disconnects the simulated uplink. Retry delays are shortened inside the test only. Exit zero requires all checks and cleanup assertions to pass. This drill does not verify the bootloader, systemd sandbox, signed installation or real upstream connectivity.

`sh device-manager/test/snmpd.sh` reads and switches a socket's power on a real `snmpd` over SNMPv3. It needs the `device-manager` image and is not in CI.

## 5. The appliance OS image (`os-image/`)

To try it on a spare computer from a USB drive, follow [USB_TEST.md](USB_TEST.md).

This builds an actual bootable Debian 12 disk image — Docker, the whole app stack pre-loaded,
`network-config-service`, SSH, all baked in — and boots it under QEMU to prove it really works.

**Don't build or test it on a Mac if you can avoid it.** An Apple chip has to imitate an Intel one, so a build takes about an hour, and a Docker with little memory can freeze the test. Use a real Intel machine:

- **On GitHub:** push the commit to a branch named `image-test/<anything>`. The [Appliance image](../.github/workflows/image.yml) job builds it, starts it from a USB drive with UEFI, runs every boot check and tries to break in from the guest port. It uses throwaway passwords and doesn't keep the image.
- **On your own Intel Linux computer** with Docker: run the same `build.sh` command as below. Use this for images with real passwords. Never put those on GitHub, because this repository is public.

For many hotels, don't build one image each. Use the [A/B release](../os-image/ab/README.md): one signed image without passwords, and each hotel's keys are added to its own disk afterwards.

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
start** (both copies of `ports.json` deliberately corrupted plus a reboot: the daemon crash-loops, yet the
`hotelgw` ruleset is up, loaded by `nftables.service` from the last-good `/etc/nftables.conf`).
It also [cuts the power](SITE_CONTINUITY.md#power-cuts) right after a confirmed save and in the middle of an unconfirmed one.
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

- **A/B updates** need hardware qualification. See [virtual appliance checks](../os-image/tests/FULL-VM.md).
- **External monitoring** needs a collector and notification routing. See [the setup guide](MONITORING.md).
- **Serial/HDMI console** — needs real hardware to test, not started.
- **Fleet SSH key / secrets** — each gateway makes its own secrets on its first start, and can take
  SSH keys signed for its own hotel. See [the guide](AURORA_COMMAND.md#what-each-gateway-gets-for-itself).
- **Hardware qualification** — no physical SKU has been picked or certified against the spec in
  `docs/superpowers/specs/2026-08-09-hotel-gateway-network-os-design.md` yet.
- **IPTV** needs a real headend and room TV trial, including alternate feed loss and recovery.

### Known gaps found by verifying on a real Linux boot

Fixed in the network-reachability/baseline-firewall work (see
`docs/superpowers/specs/2026-09-07-network-config-reachability-and-baseline-firewall-design.md`):
`network-config-service` was unreachable from the Dockerized backend on real Linux Docker; no
firewall existed before an operator configured something; Postgres was published on the host.
Along the way a real boot also exposed that `systemd-networkd` was never enabled in the image
(the daemon crash-looped on `networkctl reload`) and that NICs were named `ens3`, not the `eth0`…
`eth5` the whole port model assumes; both are fixed in the image build.

Fixed since: the backend container now runs `prisma migrate deploy` before it starts, so the
appliance applies the schema on every boot (it previously crashed on a missing `CastSession` table).

Fixed since: Docker-published ports vs. the `nftables` forward rules. The forward rules matched
`ip daddr <gatewayOpsIp>`, but Docker DNATs published ports before the forward hook (so the
destination is a container IP), and `10.10.40.10` was never assigned to any interface anyway, so the
CMS, TV landing page and guest pairing were unreachable from every LAN. The forward chain now matches
`ct status dnat ct original proto-dst { ports }` per ingress interface: Guest 5173/4000/4100, each TV
VLAN 5173/4000, Corporate 3000/4000/5173; WAN gets none (Docker publishes on every address, so this
chain is what keeps the app ports off the internet). `gatewayOpsIp` and the dead `5432` are gone.
Verified on a real kernel with `network-config-service/test/dnat-forward.sh` (guest namespace ->
gateway with the generated ruleset plus a Docker-style DNAT -> app namespace on a `br-*` bridge):
the old ruleset blocks 5173/4000/4100, the new one opens them and still blocks 3000. Not yet
re-verified on a booted appliance image (`os-image/qemu-test.sh` needs a Linux host).

Fixed since: NIC naming. `net.ifnames=0` alone gave `ethN` in kernel probe order, which is not
stable across boards. The image now renames the physical ports `port1`..`port6` with a udev rule
(`/etc/udev/rules.d/70-hotelgw-ports.rules` + `/usr/local/sbin/hotelgw-port-name`): by default
`portN` is the Nth Ethernet-class PCI function in PCI address order. For a qualified board whose
front-panel labels don't follow PCI order, ship `/etc/hotelgw/port-map` with one
`<pci address> <portN>` line per port (e.g. `0000:03:00.0 port1`); when that file exists it is the
only source. `network-config-service` now uses `port1`..`port6` as interface names and migrates
saved `eth*` configs on load; its startup apply replaces the old `10-eth*.network` files.
Verified: `os-image/test-port-name.sh` (fake sysfs: out-of-order probing, non-Ethernet devices,
a 7th NIC, virtio, the override map) and `udevadm test` against the real virtio NICs of a Linux VM.
Verified on a full appliance boot by `os-image/qemu-test.sh` (2026-12-03).

Fixed since: two network managers on one NIC. live-boot writes an `allow-hotplug ethN` /
`iface ethN inet dhcp` stanza for every NIC at each boot (`9990-netbase.sh`), so ifupdown's
`dhclient` and `systemd-networkd` both ran DHCP on the WAN. `ifupdown`/`isc-dhcp-client` were only
there as Debian "important" packages; the image now purges them
(`hooks/live/0014-single-network-owner.hook.chroot`) and systemd-networkd is the only owner.
`dhclient` was also what wrote `/etc/resolv.conf`, so DNS now comes from `systemd-resolved`, fed by
networkd's DHCP leases; `/etc/tmpfiles.d/hotelgw-resolv.conf` points `/etc/resolv.conf` at its stub
on every boot (Docker sees the stub and gives containers the upstream servers). This also closes a
DNS regression from the NIC rename, after which no `ethN` stanza matched and nothing wrote
`resolv.conf`. Verified with a systemd container booted from the image's packages plus this hook,
against a DHCP server: no ifupdown/dhclient, networkd took the lease, the lease's DNS server reached
resolved and `/run/systemd/resolve/resolv.conf`; the tmpfiles rule replaces a stale file with the
stub symlink. Verified on a full appliance boot by `os-image/qemu-test.sh` (2026-12-03).

Fixed since: the TV app ran the Vite dev server in every environment, including the appliance, so
`import.meta.env.DEV` was true for guests (debug pairing helpers showed and casting-proxy discovery
was skipped). It now ships as a static build behind nginx. Turning discovery on exposed that it had
never worked: `casting-proxy` had `network_mode: bridge`, so it could not resolve `backend` and the
backend could not register sessions with it (and the backend had no `PROXY_SHARED_SECRET`), and the
proxy sent no CORS headers for the guest browser's cross-origin call. All three fixed; a pairing in
the browser now gets a 200 from `/api/proxy/discovery`. Not yet re-run on a full appliance boot.

Still open, in rough priority order:

1. **macOS local dev of the CMS Network section** is not possible through Docker Desktop (see
   section 2). Use the appliance image or a Linux host.

## Appliance backups and disaster recovery

The appliance installs and enables `casting-backup.timer`. It runs daily at 02:15 appliance local time with a delay of up to 15 minutes. It catches up after a missed run. The backup uses the bundled PostgreSQL database, completed media from the same database snapshot, and the last confirmed gateway port configuration. Provisioning secrets and keys, external IPTV media, and uploads still in progress need separate handling. [PostgreSQL backup snapshots](https://www.postgresql.org/docs/16/app-pgdump.html#APP-PGDUMP-OPTIONS) · [systemd timers](https://www.freedesktop.org/software/systemd/man/256/systemd.timer.html)

The [`aurora` command](AURORA_COMMAND.md) does all of this for gateways that report to a hub. The steps below are for a gateway on its own.

### Enable scheduled backups

1. Generate an age identity with `age-keygen -o appliance-recovery.agekey` on a trusted recovery machine. Escrow the identity securely and record its public recipient. The source appliance only needs the public recipient.
2. Mount a dedicated off-appliance backup destination at `/mnt/appliance-backups`. Give the appliance's root user write access and use a separate destination for each appliance. The job requires the configured path to be an actual mount point by default.
3. Create `/var/lib/casting-backup` with `install -d -m 0700 /var/lib/casting-backup`. Install the sample with `install -m 0600 /etc/casting-backup/backup.example.json /var/lib/casting-backup/backup.json`, then set the recipient and destination. The default retention is seven successful archives. Keep an independent copy or snapshot of the backup destination.
4. Run `systemctl start casting-backup.service` and check `journalctl -u casting-backup.service` for completion. Use `systemctl list-timers casting-backup.timer` to confirm the next run. A missing configuration skips the job. A missing mount or a failed backup appears in the service journal.

### Restore onto a fresh appliance

The archive holds the database, the media, the port settings, and the settings and keys the services keep themselves: VPN and IPsec keys, security rules, learned device habits, the HTTPS inspection certificate, the TV headend, the hotel system connection, device access, the device list and the key Android TVs already trust. Charges still waiting to be sent to the hotel system are left out, so none is sent twice. Archives made before 25 December 2026 hold only the first three.

1. Use a fresh appliance with the same port map and the same release as the source. Confirm that the archive is from the intended appliance. Prepare its normal commissioning configuration and access credentials. At first boot, add `systemd.mask=casting-platform.service systemd.mask=network-config-service.service` to the kernel command line for that boot. This keeps first-run migrations from filling the empty target database. If the target image has an A/B health check, also mask `casting-boot-health.service` during the restore boot to prevent an automatic rollback while the application is held offline. Use local console access.
2. Start `casting-platform-load-images.service` to load the bundled containers. Make the archive and recovery identity available locally on the target, then run `casting-backup restore /path/to/backup.tar.age --identity /path/to/appliance-recovery.agekey` as root. Leave free space in `/var/lib` for the decrypted archive components, PostgreSQL and the restored media. The restore validates the archive, refuses populated targets and checks the restored media files and database inventory.
3. Once the command reports success, disconnect the recovery identity and reboot normally. Verify admin sign-in, a room's published TV content and media playback, and the gateway ports and VLANs from the console. For A/B systems, verify backup and restore before any upgrade that changes the shared database schema. [PostgreSQL restore](https://www.postgresql.org/docs/16/app-pgrestore.html)

### Backup status and alerts

Open **Overview**, **System → Server details**, or **System → Backups** to see the last successful backup, the last attempt, and when a backup becomes overdue. Failed and overdue alerts can be active together. The appliance checks every five minutes and marks a backup overdue after 30 hours without a success, starting when the monitor first sees the backup configuration. A successful scheduled run clears both alerts. Use **Run backup now** for a manual run attributed to the signed-in administrator.

The appliance writes alerts to the system journal. Use `journalctl -u casting-backup.service -u casting-backup-health.service` for job and alert details. To send alerts to an operations receiver, install `/etc/casting-backup/alerts.example.json` as `/var/lib/casting-backup/alerts.json` with mode 0600. Set a trusted HTTPS receiver URL and its optional bearer token. The appliance POSTs `backup.failed` or `backup.overdue` with a stable event ID and retries unsuccessful delivery on the next check. The receiver can deduplicate using the `Idempotency-Key` header. The dashboard receives only status and times through a read-only mount.

#### Manual backups and history

An Administrator can open **Appliance backups** on the Overview or Operations dashboard and select **Run backup now**. A queued request survives a restart and uses the same backup configuration and service as the scheduled job. A second request while one is queued or running returns HTTP 409. **Backup history** shows the 50 most recent completed attempts, newest first. Each manual entry records the signed-in account ID and username at the time of the request. Service-initiated runs are labeled **Appliance service**. On upgrade, the last known attempt is retained with an unknown initiator.

The backend passes requests over the root-only `casting-backup-control.socket`. The `casting-backup-request.path` unit watches the private request file. The existing general status endpoint stays available to system viewers. Both history and manual execution at `/api/ops/backups` require the Administrator-only `backups.manage` permission.

#### Verify a restore from backup history

Open **Backup history → Verify restore** on a successful backup. The row shows the latest verification status, requester, request time, completion time and result. The audit log records each request. The appliance admits one verification at a time. A verification failure leaves the backup outcome intact. Archives created before per-run archive receipts were introduced, and archives removed by retention, are shown as unavailable.

Provision the local verifier on the appliance before the first drill.

1. On a Linux build machine, unpack the clean appliance root filesystem for the same release, with its bundled container images, commissioning configuration, kernel and matching initrd. Run `sudo os-image/prepare-restore-template.sh CLEAN_ROOT NEW_TEMPLATE_DIRECTORY`. Install the resulting `root.ext4`, `kernel` and `initrd` in root-owned `/var/lib/casting-restore-verifier/` (directory mode 0700). Size the template for the encrypted input, decrypted restore staging, imported images, database and media. The builder adds 16 GiB of spare capacity by default. Set `RESTORE_FREE_MIB` to adjust it.
2. For separate recovery and verification keys, add the verifier's native age public recipient as `verification_recipient` in `/var/lib/casting-backup/backup.json`. Subsequent archives can be decrypted with either corresponding identity. During a drill, provision the matching verification identity as a root-owned regular file at `/run/casting-restore-verifier/identity` with mode 0600 inside a private directory. Keep the disaster-recovery identity in escrow.
3. The updated image enables `casting-restore-verify.path`. The worker checks the selected ciphertext against its recorded SHA-256 and boots QEMU with a disposable root snapshot and no network adapter. It runs the appliance restore command against a fresh database, media volume and gateway configuration. A pass requires guest confirmation and VM exit. Inspect `journalctl -u casting-restore-verify.service` for failure details. Allow 1.5 GiB of guest RAM, emulator overhead and free host disk space for the input and a full root snapshot plus a reserve.

## IPTV on site

The gateway runs `iptv-probe` on the host. It checks transport, video and audio in six-second background samples and prioritises watched pairs with shorter 3.6-second samples. Install FFmpeg with the filters listed in [Service monitoring](MONITORING.md#stream-quality-and-automatic-switching). Verify both feeds carry the same programme before enabling a channel. A backup can be selected during playback.

Checklist for an install:

1. Confirm the HCAP call names (tune, channel list, radio) against LG's SDK for the TV model on site. The TV code uses the names from our notes; check them before relying on them.
2. Test a radio channel on a real TV. Radio plays through the same tuner call; check that audio starts and the screen shows the radio state.
3. Check how the TVs load the app: the TV must open the guest TV page from the gateway (not over guest Wi-Fi), because the channel and guide routes answer 403 on guest Wi-Fi.
4. In the console, set the probe's network interface (needs `config.manage`) to the port that faces the headend (the multicast source). Health stays "Not checked" until this is right. It must be the port or VLAN facing the core switch, and it must have an IPv4 address; the console only offers WAN, the corporate port and the TV VLANs.
5. On a real LG TV, confirm whether HCAP `onSuccess` means the picture is arriving or only that the tune request was accepted. If the SDK has signal or media events, wire them into `tv-landing/src/tuner/hcap.ts`. Until then a tune with no answer fails as "no signal" after 10 seconds.
6. Import the real M3U from the headend. Read the preview first (it lists every unusable line), then import. Imported channels start inactive: activate them, then check the preview on a TV in a test room. Upload the XMLTV guide if there is one.

The gateway also runs `iptv-hls` (a host service with `ffmpeg`), which repackages a channel's multicast stream into HLS for Samsung, Android TV and phone viewers; LG sets keep playing multicast. In the console, "Plays on" lists which device families a channel is offered to, and a phone switch turns phone viewing on or off; it is off by default. Phones are allowed only on guest Wi-Fi sessions that were started with an access code, so a phone without a code is told to ask the front desk for a Wi-Fi code. H.264 channels are repackaged without re-encoding; MPEG-2 and H.265 channels are converted to H.264 (see Converted channels below). The console's streaming status shows running streams against the limit.

Converted channels:

- What converts: only MPEG-2 and H.265 video is converted by `iptv-hls` to H.264 (interlaced pictures are de-interlaced, output is capped at 1080 lines). H.264 video is repackaged without conversion, and video of any other or unknown type stays LG-only. Conversion can be turned off for one channel with "Convert for Samsung, Android TV and phones", or hotel-wide by setting "Converted channels at once" to 0.
- Hardware or software: conversion uses the Intel/AMD VAAPI render node (`/dev/dri/renderD128`) when one works at service start, and otherwise the CPU. The service reports which in its status (`encoder`, `encoderReason`).
- Cap: the number of channels converted at once is automatic (8 with hardware; half the CPU cores, at least 1, with software). Set "Converted channels at once" in the console to override it (0 to 32).
- Turning it off: set "Converted channels at once" to 0. Those channels then play on LG sets only.
- Timing: a first tune of a converted channel can take a few seconds longer than a copied one.
- Cost (one 30 s run in a container on a development Mac; real hardware may differ): one software conversion of 1080i MPEG-2 at 8 Mbps used about 287 MB of memory and 42% of one core. The service's memory limit (10 GB) covers 16 copy channels plus the console maximum of 32 conversions.
- Not verified on real hardware: the hardware path. QEMU has no render node, so the boot test only checks the software fallback and that `vainfo` is installed.

Dev (Mac): Docker Desktop can't bind-mount a host socket, so run the probe with `IPTV_PROBE_TCP_PORT=4330 npm start` in `iptv-probe/` and start the backend with `IPTV_PROBE_URL=http://host.docker.internal:4330`. As with PMS, there is no headend on a Mac, so health shows "Not checked" with the warning.

## Guest services

Guests use the room TV remote to send requests to the front desk, set a wake-up call and answer the stay survey. Staff add a "Guest services" tile to a TV class (Guest content → TV home).

Pairing a TV to its room:

1. Console → TV and IPTV → TVs → "Pair a TV" on the room's row. The console shows a 6-digit code for 10 minutes.
2. On the TV, open the Guest services tile → "Set up this TV", type the code with the number keys and press OK.

An unpaired TV says it isn't set up yet; a paired TV in a vacant room says guest services open at check-in.

Where staff find things (Operations):

- Requests: the "Guest requests" column of Room devices (Complete marks them done; the guest sees "Done"). The request choices are set up under Guest requests.
- Messages: Guests and rooms → message one room or all occupied rooms. They pop up on the TV until the guest presses OK.
- Wake-up calls: the Wake-up calls page lists upcoming and missed calls. A missed call (the guest didn't answer) also shows as a banner on every console page.
- Survey: Guest survey (one active survey; each stay can answer it once).

The TV itself rings the wake-up call (on the TV home or any tile screen), so it must be left on overnight; the guest screen says so next to the wake-up call. If nobody answers, the call counts as missed and the console banner appears.

## Local appliance simulator on Docker Desktop

`docker-compose.appliance-local.yml` fills the console pages that need appliance hardware: Chromecasts, TVs, device setup, guest Wi-Fi, threat protection, apps, and ports and light. One container with no network runs the real device manager, guest Wi-Fi, security and device status code. Only their inputs are made up. Everything made up says "Simulated" in its name, notes or version. Do not include this overlay in an appliance release.

It reads the port settings from the gateway simulator, so add it after `docker-compose.network-local.yml`:

```sh
docker compose -f docker-compose.yml -f docker-compose.network-local.yml -f docker-compose.appliance-local.yml up -d --build gateway-simulator appliance-local backend
docker compose -f docker-compose.yml -f docker-compose.network-local.yml -f docker-compose.appliance-local.yml exec -T appliance-local node check.mjs
```

With your other local overlays, keep the same project name and add this file last.

| Simulated | What you can try |
| --- | --- |
| Chromecasts in rooms 101, 201 and 305 | Now playing, stop casting, volume, restart (20 seconds offline). Room 305 has weak Wi-Fi |
| TVs in rooms 101, 201 and 305 | Room 201 is off. Room 305 is an Android TV with remote keys, logs and a screenshot |
| One TV nobody has set up | It waits under **Device setup** |
| Four threats, app use and 6,000 placeholder rules | Block, ignore, isolate and release. A new sample threat is added every 15 minutes |
| Six ports, status light and internet check | Port details, find this device and the internet test |
| Guest Wi-Fi | Sign in at [the guest page](http://localhost:5173/?view=portal) and see the device in the console. No firewall is changed |

The simulator changes no room, class or guest record by itself. Actions you take in the console are saved and audited as usual. The console's own firewall and backup checks still say they are not measured, because they need a real appliance.

To start over, remove `appliance-local` and its `appliance-state` volume. To stop using it, stop `appliance-local` and recreate only the backend without this overlay.

## Local IPTV headend on Docker Desktop

Use the optional simulator for a development stack with the sample channels. It also runs the real [TV headend](HEADEND.md) on generated signals. The real probe, FFmpeg encoders and HLS runner share a container with networking disabled. The backend connects over two Docker volumes. Only the simulator maps tuning to its own loopback interface. No database changes, saved port edits, TV class changes or real headend access are needed. Do not include this development overlay in an appliance release.

Append `-f docker-compose.iptv-local.yml` to your existing local Compose files, keeping the same project name. For a basic stack with only the base file, use the following commands from the project root.

```sh
docker compose -f docker-compose.yml -f docker-compose.iptv-local.yml up -d --build iptv-local backend tv-landing
```

Wait for the first probe cycle. Open [live TV and radio](http://localhost:5173/?view=live) and choose a channel. The generated picture carries a LOCAL TEST label. The radio plays a quiet tone. The management IPTV panel shows the local simulator under streaming. The saved network selector still describes the hotel configuration. An empty lineup can also mean these sample addresses are absent or inactive.

| Sample | Input |
| --- | --- |
| TV 1 | `udp://239.1.1.1:1234` with alternate `udp://239.1.9.1:1234` |
| TV 2 | `rtp://239.1.1.2:5000` |
| TV 3 | `udp://239.1.1.3:1234`, with two sound languages: a low tone for English and a higher one for French |
| Radio 10 | `udp://239.1.2.10:1234` |

### Check playback and automatic switching

On the local development machine with Python 3, FFmpeg and FFprobe, close other localhost viewers and wait for existing streams to expire (about a minute). Use the local Docker context and run the command below from the checkout. Supply `--project NAME` if your Compose project is not named `castingplatform`.

```sh
python3 deployment/iptv-local/check.py
```

The check verifies the isolated worker mounts and local API mapping. It tunes all four channels through the guest API and checks their codecs and decoded tones. It pauses only the synthetic TV 1 primary for ten seconds and checks for a discontinuity followed by the 550 Hz backup tone on the original ticket. The pause expires inside the simulator even if the host check is interrupted. These measurements end when the guest proxy delivers the segment. A player may continue showing buffered video during the switch.

For a visual drill, tune TV 1 and wait for the primary label. Run this command with the same project and file options used at startup. Watch for the backup label. A healthy backup remains selected until the session ends.

```sh
docker compose -f docker-compose.yml -f docker-compose.iptv-local.yml exec -T iptv-local sh -ec "mkdir /tmp/pause-330; trap 'rmdir /tmp/pause-330' EXIT; sleep 10"
```

To remove the simulation, stop just `iptv-local` with the overlay included. Recreate only the backend with the original Compose files and without the IPTV overlay. The backend returns to its previous socket mounts. Keep the database and media volumes.
