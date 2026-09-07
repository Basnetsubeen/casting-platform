# Hotel Gateway OS Image: Base Build + App Stack — Design

## Context

The parent design (`docs/superpowers/specs/2026-08-09-hotel-gateway-network-os-design.md`,
Section 3) calls for a custom Debian 12 minimal appliance image built via `debootstrap` +
`live-build`, hosting both the network layer (`network-config-service`, already built and
merged) and the existing Docker Compose app stack (`backend`/`cms`/`tv-landing`/
`casting-proxy`/`db`), on bare metal instead of a Proxmox VM.

That section bundles several genuinely independent subsystems: the base bootable image itself,
A/B partition updates with health-check-gated rollback, the app stack running on it, a full
observability stack (Prometheus/Grafana/Alertmanager), and physical recovery access (serial
console). This spec covers only the first two of those together — **a bootable base image with
the app stack running on it** — since nothing else matters until this is proven to work. A/B
updates, observability, and serial console access are each deferred to their own follow-up specs
(see Open items).

This machine (the build environment) is macOS/arm64; `debootstrap`/`live-build` are Linux-native
and don't run here directly. The build runs inside a `debian:12` Docker container instead —
runnable on macOS via Docker Desktop, and the same approach a Linux CI runner would use later.

## Goals

- Produce a single, flashable, bootable disk image (not an ISO) containing: Debian 12 minimal,
  Docker + Compose, `network-config-service` (pre-built, its existing systemd unit unchanged),
  the 5 app-stack containers pre-loaded (no registry pull needed after flashing), and SSH access.
- The image must actually boot and bring up the full stack — verified by booting it under QEMU,
  not just by the build script exiting 0.
- No default/shared SSH key baked into every image — the build requires an `authorized_keys`
  file to be supplied per build.

## Non-goals

- A/B partitioning, health-check-gated switchover, automatic rollback — separate follow-up spec.
- Prometheus/Grafana/Alertmanager observability stack — separate follow-up spec.
- Serial/HDMI local console — needs real hardware to test meaningfully; deferred until hardware
  qualification (sub-project 2).
- Fleet-wide SSH key provisioning / per-box identity — future fleet-management sub-project. This
  spec's per-build `authorized_keys` parameter is a single-box mechanism, not a fleet one.
- Changing `network-config-service` or any app-stack service's own code — this spec only
  packages and boots what already exists.

## 1. Build pipeline & OS baseline

New top-level directory `os-image/`, sibling to `backend`/`cms`/`network-config-service`/
`casting-proxy`/`tv-landing`, matching this repo's existing per-subsystem convention.

- `os-image/live-build-config/` — a standard `live-build` config tree:
  - `config/package-lists/hotel-gateway.list.chroot` — `docker.io`, `docker-compose-plugin`,
    `systemd-networkd`, `nftables`, `avahi-daemon`, `openssh-server`, `nodejs`, `ca-certificates`.
  - `config/includes.chroot/` — files copied verbatim into the built rootfs (see Sections 2-3).
  - `config/hooks/live/` — shell scripts run inside the chroot during build: enable
    `network-config-service.service`, enable `casting-platform-load-images.service` (Section 3),
    enable `ssh.service`, disable password auth, set the hostname.
- `os-image/build.sh` — wraps the containerized build:
  `docker run --rm --privileged -v "$(pwd)/os-image:/build" -v "$(pwd):/repo:ro" debian:12
  bash -c "apt-get update && apt-get install -y live-build && cd /build/live-build-config &&
  lb config --architecture amd64 --binary-images hdd ... && lb build"`. `--privileged` is
  required because `live-build` uses loop devices to assemble the disk image. Targets `amd64`
  (matching the parent spec's hardware target — Intel N100/N305-class — cross-arch build via
  Docker's built-in QEMU emulation on this arm64 Mac).
- `network-config-service`'s existing systemd unit
  (`network-config-service/deploy/network-config-service.service`) and a fresh
  `npm run build` output (`network-config-service/dist/`) are copied into
  `config/includes.chroot/opt/network-config-service/` by `build.sh` before invoking `lb build` —
  no changes to that package's own source.

## 2. App stack packaging

For each of `backend`, `cms`, `tv-landing`, `casting-proxy`, and `postgres` (the `db` service's
image, pulled not built): `build.sh` runs `docker build` with an explicit fixed tag (e.g.
`casting-platform/backend:appliance`) — not relying on Compose's implicit
`<project>-<service>` naming, which would silently break if the appliance's compose file ever
lives in a differently-named directory than the one it was built in — then `docker save`s each
tagged image to a tarball in `config/includes.chroot/opt/casting-platform/images/*.tar`.

The base `docker-compose.yml`'s `build: ./backend`-style directives assume the service source
directories are present, which they are not on the appliance (only the pre-built image
tarballs are shipped — see Goals). So the appliance does not ship that file as-is: `build.sh`
generates `config/includes.chroot/opt/casting-platform/docker-compose.yml` from it, replacing
every `build: ...` key with the matching explicit `image: casting-platform/<service>:appliance`
tag used above (and keeping `db: image: postgres:16` unchanged). This generated file has no
build context at all, so `docker compose up -d` on the appliance can only ever use the
already-loaded images, never attempt a rebuild.

A new systemd oneshot unit, `os-image/live-build-config/config/includes.chroot/etc/systemd/system/
casting-platform-load-images.service`, ordered `Before=` the compose-up step and
`After=docker.service`:

```ini
[Unit]
Description=Load casting-platform Docker images from the appliance image
After=docker.service
Before=casting-platform.service
Requires=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/opt/casting-platform/load-images.sh

[Install]
WantedBy=multi-user.target
```

`load-images.sh` loops over `*.tar` in the images directory and runs `docker load -i` only for
images not already present (`docker image inspect <tag> || docker load -i <file>`), so re-runs
on subsequent boots are fast no-ops. A second unit, `casting-platform.service`, runs
`docker compose -f /opt/casting-platform/docker-compose.yml up -d` after it.

## 3. SSH access

`openssh-server` enabled via the package list; a hook script sets `PasswordAuthentication no` in
`sshd_config`. `build.sh` requires an `--authorized-keys <path>` argument — no default is baked
in. If omitted, the build fails immediately with a clear error rather than silently shipping a
key-less (locked-out) or, worse, a shared-default-key image. The supplied file is copied to
`config/includes.chroot/root/.ssh/authorized_keys` (mode `600`) via a hook script.

## 4. Boot verification (QEMU)

`os-image/qemu-test.sh`:
1. Boots the produced `.img` under `qemu-system-x86_64` (software-emulated on this arm64 Mac —
   slow, minutes not seconds, but doesn't need real hardware) with the serial console redirected
   to a log file and a host-forwarded SSH port.
2. Polls the serial log for a login prompt (bounded timeout, fails loudly if not reached).
3. SSHes in using the same test key used to build the image and asserts: `docker ps` lists all 5
   expected containers as `Up`, `systemctl is-enabled network-config-service` reports `enabled`,
   `curl localhost:4000/health` returns `{"ok":true}`.
4. Shuts the VM down cleanly and reports pass/fail with the specific assertion that failed, if
   any.

This is the closest to an automated test suite this spec has — there's no unit-test framework
for a bootable OS image. It proves the image boots and self-starts correctly; it does **not**
prove `network-config-service`'s `nft`/`networkctl` calls work against real NICs (QEMU's virtual
NICs aren't a meaningful stand-in for that) — that remains real-hardware-only verification,
consistent with `network-config-service`'s own plan.

## Testing summary

- Automated: `os-image/qemu-test.sh`, run after every `build.sh` — boot, container health, SSH,
  service-enablement checks (Section 4).
- Manual/deferred to real hardware: actual port role changes taking effect on physical NICs,
  serial console, A/B switchover.

## Open items (future specs, not this one)

- A/B partition scheme, health-check-gated switchover, automatic rollback.
- Prometheus/Grafana/Alertmanager observability stack.
- Serial/HDMI local console (needs hardware qualification, sub-project 2).
- Fleet SSH key provisioning — this spec's per-build key is a stand-in until the fleet
  control-plane work (flagged during the earlier "thousands of hotels" roadmap discussion)
  designs real per-box identity.

**Blocking before any real hardware/network deployment** (found during implementation's final
review, deliberately deferred rather than fixed here — this spec's goal was proving the image
boots and runs the stack, not hardening default network posture):

- `network-config-service` binds to `127.0.0.1` by default
  (`network-config-service/src/index.ts`), but the Dockerized `backend` reaches it via
  `docker-compose.yml`'s `NETWORK_CONFIG_URL: http://host.docker.internal:4200` +
  `extra_hosts: host-gateway` — on the appliance's native Linux Docker (unlike this
  spec's macOS dev/build host), `host-gateway` resolves to the docker0 bridge gateway IP, not
  loopback, so a loopback-only listener refuses that connection. The CMS's port-role UI
  (`network-admin-ui-integration`) would not actually work on real hardware until this is
  resolved — needs `network-config-service` reachable from the docker bridge without being
  exposed more broadly than that.
- No baseline firewall exists before an operator configures anything: `nftables` is installed
  but nothing enables it or stages a ruleset, and `docker-compose.yml` publishes Postgres
  (5432) and the other app ports on `0.0.0.0` — reachable from any connected network segment,
  including the guest Wi-Fi this gateway exists to isolate, until `network-config-service`
  itself generates and applies a real ruleset (which only happens once a port role config is
  submitted). A default-secure baseline for the pre-configuration window needs its own design
  pass, likely alongside whichever spec addresses first-boot/zero-touch provisioning.
