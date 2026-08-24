# Hotel Gateway OS Image: Base Build + App Stack Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Produce a bootable Debian 12 appliance disk image — Docker, `network-config-service`,
the 5 app-stack containers pre-loaded, and SSH access — built inside a containerized
`live-build` pipeline and verified by actually booting it under QEMU.

**Architecture:** `os-image/build.sh` stages files into a `live-build` config tree
(`os-image/live-build-config/`), then runs `lb build` inside a privileged `debian:12` Docker
container to assemble a raw `.hdd` disk image. App-stack images are `docker build`+`docker
save`'d with fixed tags at build time and loaded on first boot by a systemd oneshot unit — no
registry dependency after flashing. `os-image/qemu-test.sh` boots the produced image under
`qemu-system-x86_64` and asserts it actually comes up correctly.

**Tech Stack:** `live-build` (Debian's official image-building tool) + Docker (for the
containerized build environment) + bash + `qemu-system-x86_64` (boot verification) — all new to
this repo; no changes to existing `backend`/`cms`/`network-config-service`/etc. source.

## Global Constraints

- Target architecture: `amd64` (matches the hardware spec's Intel N100/N305-class target), built
  via Docker's cross-arch emulation since the build host is arm64.
- No default/shared SSH key is ever baked in — `build.sh` requires `--authorized-keys <path>`
  and fails loudly if it's missing, per the spec's Goals.
- The appliance's `docker-compose.yml` never contains a `build:` directive — every service uses
  an explicit `image: casting-platform/<service>:appliance` tag matching what was `docker
  save`'d, so `docker compose up -d` on the appliance can only use already-loaded images, never
  attempt a rebuild (per spec Section 2 — this was a real gap caught in the spec's self-review).
- Every script must be idempotent where the spec says so: `load-images.sh` must skip images
  already present in Docker's local store (spec Section 2).
- Spec: `docs/superpowers/specs/2026-08-14-os-image-base-build-design.md`.

## Prerequisites (check before Task 1)

- Docker Desktop must be running: `docker info` must succeed (not just `docker version` — the
  CLI can be installed with the daemon stopped). If it fails, start Docker Desktop and wait for
  it to report ready before proceeding.
- `qemu-system-x86_64` must be installed before Task 5 (not needed for Tasks 1-4): `brew install
  qemu` if `which qemu-system-x86_64` reports nothing.

---

### Task 1: Containerized live-build harness (prove the pipeline works at all)

**Files:**
- Create: `os-image/live-build-config/config/package-lists/hotel-gateway.list.chroot`
- Create: `os-image/build.sh`
- Create: `os-image/.gitignore`

**Interfaces:**
- Consumes: nothing (first task)
- Produces: `os-image/build.sh` — later tasks add staging steps to this script before its
  `lb build` invocation, and add lines to `hotel-gateway.list.chroot`. Both are edited in place
  by later tasks, not replaced.

This task's only goal is proving the riskiest assumption — that a privileged, containerized
`live-build` run actually produces a disk image on this machine — before adding any
hotel-gateway-specific content on top of it.

- [ ] **Step 1: Confirm Docker is actually running**

Run: `docker info`
Expected: Prints server info (not a connection-refused error). If it errors, start Docker
Desktop and re-run this check before continuing — every later step in this task depends on it.

- [ ] **Step 2: Create the package list**

`os-image/live-build-config/config/package-lists/hotel-gateway.list.chroot`:
```
docker.io
docker-compose-plugin
systemd-networkd
nftables
avahi-daemon
openssh-server
nodejs
ca-certificates
```

- [ ] **Step 3: Create the gitignore for build output**

`os-image/.gitignore`:
```
live-build-config/cache/
live-build-config/chroot/
live-build-config/binary*/
live-build-config/*.hdd
live-build-config/*.img
live-build-config/*.build
live-build-config/*.buildlog
live-build-config/*.packages
```

(`lb build` writes large intermediate/output artifacts directly into the directory it's run
from — none of these belong in git.)

- [ ] **Step 4: Write the build script**

`os-image/build.sh`:
```bash
#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LB_DIR="$REPO_ROOT/os-image/live-build-config"

echo "==> Checking Docker is available"
if ! docker info > /dev/null 2>&1; then
  echo "error: Docker daemon is not running (docker info failed). Start Docker Desktop first." >&2
  exit 1
fi

echo "==> Running live-build"
# NOTE: live-build (debootstrap) must run on a filesystem that supports device
# nodes (mknod) and exec. Docker Desktop's macOS bind mounts (virtiofs/gRPC-FUSE)
# are mounted nodev/noexec, which makes debootstrap fail with
# "Cannot install into target ... mounted with noexec or nodev". So the config/
# tree is copied in from the host bind mount ($LB_DIR -> /build-src) but the
# actual build happens on the container's own writable layer (/build), and only
# the final image is copied back out to the host at the end.
#
# NOTE: the plain `debian:12` image does not include the partitioning/filesystem
# tools live-build's binary_hdd stage shells out to on the BUILD side (not the
# chroot side) to assemble the final image: fdisk (partition table), parted
# (used by some lb helpers), and dosfstools/mkfs.vfat (the EFI system
# partition, since --binary-images hdd here also runs binary_grub-efi). Without
# these, `lb build` fails late (after the full chroot + kernel + hooks stages
# have already run) with "E: You need to install fdisk on your host system."
#
# NOTE: despite the flag being named --binary-images hdd, live-build's actual
# output file for this image type is live-image-amd64.img, not .hdd (confirmed
# by running this build and inspecting /build/ afterward — the plan originally
# assumed .hdd, which is wrong for this live-build version).
docker run --rm --privileged \
  --platform linux/amd64 \
  -v "$LB_DIR:/build-src" \
  debian:12 \
  bash -c "set -e && \
    apt-get update && apt-get install -y live-build fdisk dosfstools parted && \
    mkdir -p /build && cp -a /build-src/config /build/config && \
    cd /build && \
    lb config --distribution bookworm --architectures amd64 --binary-images hdd \
      --archive-areas 'main contrib non-free non-free-firmware' && \
    lb build && \
    cp /build/live-image-amd64.img /build-src/live-image-amd64.img"

echo "==> Build complete: $LB_DIR/live-image-amd64.img"
```

- [ ] **Step 5: Make it executable and run it**

Run:
```bash
chmod +x os-image/build.sh
./os-image/build.sh
```
Expected: takes upwards of 30-60 minutes under amd64 emulation on an arm64 host — considerably
longer than a native build (confirmed by an actual run: debootstrap alone took past 30 minutes,
with the full build completing sometime after that). This is normal for this environment, not a
sign of a hang; the container's log (`docker logs <container-id>` while it's running, or `docker
ps` to find the ID) should show continuous forward progress (package retrieval/unpacking, then
`lb chroot_*`/`lb binary_*` stage markers) if you check on it. Ends with `==> Build complete:
.../live-image-amd64.img` and no error. If `lb build` fails on a missing dependency or an `lb
config` flag this Debian/live-build version doesn't recognize, adjust the flags/packages to
match the error message — the exact flag set and output filename can vary slightly between
`live-build` versions; the goal of this step is a produced image, not matching this plan's
commands byte-for-byte. If iterating on a failure, prefer running with `-d --name <name>`
(detached, named, no `--rm`) instead of the foreground `--rm` form above so a failure's full
`docker logs` output isn't lost when the container would otherwise auto-remove itself —
`docker rm <name>` once you're done inspecting it.

- [ ] **Step 6: Verify the image was actually produced**

Run: `ls -la os-image/live-build-config/live-image-amd64.img`
Expected: the file exists and is at least 200MB (a Debian minimal + the packages in Step 2 is
comfortably larger than that; a file of a few KB means the build silently produced an empty or
truncated image and Step 5's output should be re-checked for a swallowed error).

- [ ] **Step 7: Commit**

```bash
git add os-image/build.sh os-image/.gitignore \
  os-image/live-build-config/config/package-lists/hotel-gateway.list.chroot
git commit -m "feat(os-image): containerized live-build harness producing a bootable image"
```

---

### Task 2: Package `network-config-service` into the image

**Files:**
- Modify: `os-image/build.sh`
- Create: `os-image/live-build-config/config/hooks/live/0010-enable-network-config-service.hook.chroot`

**Interfaces:**
- Consumes: `network-config-service/deploy/network-config-service.service` (already exists, from
  earlier work — do not modify it), `network-config-service`'s own `npm run build` producing
  `dist/`
- Produces: nothing new consumed by later tasks in this plan (Task 3/4 stage unrelated files)

- [ ] **Step 1: Add the staging step to build.sh**

In `os-image/build.sh`, insert this block after the `echo "==> Checking Docker is available"`
check and before the `echo "==> Running live-build"` line:

```bash
echo "==> Building network-config-service"
(cd "$REPO_ROOT/network-config-service" && npm ci && npm run build)

echo "==> Staging network-config-service into the image"
mkdir -p "$LB_DIR/config/includes.chroot/opt/network-config-service"
cp -r "$REPO_ROOT/network-config-service/dist" \
      "$REPO_ROOT/network-config-service/package.json" \
      "$REPO_ROOT/network-config-service/package-lock.json" \
      "$LB_DIR/config/includes.chroot/opt/network-config-service/"
mkdir -p "$LB_DIR/config/includes.chroot/etc/systemd/system"
cp "$REPO_ROOT/network-config-service/deploy/network-config-service.service" \
   "$LB_DIR/config/includes.chroot/etc/systemd/system/network-config-service.service"
```

- [ ] **Step 2: Write the hook script that enables the service at boot**

`os-image/live-build-config/config/hooks/live/0010-enable-network-config-service.hook.chroot`:
```bash
#!/bin/sh
set -e
systemctl enable network-config-service.service
```

(`live-build` runs every `*.hook.chroot` script inside the target chroot during the build, in
filename order — the `0010-` prefix is just a sort key, matching the `0010`/`0020`/... numbering
convention Tasks 3 and 4 continue below.)

- [ ] **Step 3: Make the hook executable**

Run: `chmod +x os-image/live-build-config/config/hooks/live/0010-enable-network-config-service.hook.chroot`

- [ ] **Step 4: Verify the staging logic without a full rebuild**

Run the staged commands directly (this is the same staging block added to `build.sh` in Step 1,
run standalone so this task's verification doesn't require a full multi-minute `lb build`):
```bash
cd network-config-service && npm ci && npm run build && cd ..
mkdir -p os-image/live-build-config/config/includes.chroot/opt/network-config-service
cp -r network-config-service/dist network-config-service/package.json \
      network-config-service/package-lock.json \
      os-image/live-build-config/config/includes.chroot/opt/network-config-service/
mkdir -p os-image/live-build-config/config/includes.chroot/etc/systemd/system
cp network-config-service/deploy/network-config-service.service \
   os-image/live-build-config/config/includes.chroot/etc/systemd/system/

test -f os-image/live-build-config/config/includes.chroot/opt/network-config-service/dist/index.js && echo "dist staged: OK"
test -f os-image/live-build-config/config/includes.chroot/etc/systemd/system/network-config-service.service && echo "unit staged: OK"
bash -n os-image/live-build-config/config/hooks/live/0010-enable-network-config-service.hook.chroot && echo "hook syntax: OK"
grep -q "systemctl enable network-config-service.service" os-image/live-build-config/config/hooks/live/0010-enable-network-config-service.hook.chroot && echo "hook content: OK"
```
Expected: all four `OK` lines print, no errors.

- [ ] **Step 5: Commit**

```bash
git add os-image/build.sh \
  os-image/live-build-config/config/hooks/live/0010-enable-network-config-service.hook.chroot
git commit -m "feat(os-image): package network-config-service into the appliance image"
```

(`config/includes.chroot/` itself is git-ignored per Task 1's `.gitignore` pattern — wait: it
isn't, only `cache/`/`chroot/`/`binary*/`/build artifacts are. `includes.chroot/` is real,
hand-authored config and must be committed. Since Step 4 populated it with a build **output**
(`dist/`, `node_modules`-adjacent files) as a side effect of verification, remove those two
generated entries before staging so only hand-authored config is tracked:
`git rm -r --cached os-image/live-build-config/config/includes.chroot/opt/network-config-service/dist 2>/dev/null; echo "os-image/live-build-config/config/includes.chroot/opt/network-config-service/dist/" >> os-image/.gitignore` —
add this `.gitignore` line and re-run the `git add`/`git commit` above so the generated `dist/`
never gets committed, only re-generated fresh by `build.sh` on every real build.)

---

### Task 3: Package the app stack (build, save, generate appliance compose file)

**Files:**
- Modify: `os-image/build.sh`

**Interfaces:**
- Consumes: `docker-compose.yml` at the repo root (already exists — read-only, never modified)
- Produces: `os-image/live-build-config/config/includes.chroot/opt/casting-platform/` tree,
  consumed by Task 4's `.gitignore` note and Task 5's boot assertions

- [ ] **Step 1: Add the app-stack build/save step to build.sh**

In `os-image/build.sh`, insert this block right after the `network-config-service` staging block
added in Task 2 (still before `echo "==> Running live-build"`):

```bash
echo "==> Building and saving app-stack images"
mkdir -p "$LB_DIR/config/includes.chroot/opt/casting-platform/images"
for svc in backend cms tv-landing casting-proxy; do
  tag="casting-platform/$svc:appliance"
  docker build -t "$tag" "$REPO_ROOT/$svc"
  docker save "$tag" -o "$LB_DIR/config/includes.chroot/opt/casting-platform/images/$svc.tar"
done
docker pull postgres:16
docker save postgres:16 -o "$LB_DIR/config/includes.chroot/opt/casting-platform/images/db.tar"

echo "==> Generating appliance docker-compose.yml"
sed \
  -e 's#build: \./backend#image: casting-platform/backend:appliance#' \
  -e 's#build: \./cms#image: casting-platform/cms:appliance#' \
  -e 's#build: \./tv-landing#image: casting-platform/tv-landing:appliance#' \
  -e 's#build: \./casting-proxy#image: casting-platform/casting-proxy:appliance#' \
  "$REPO_ROOT/docker-compose.yml" \
  > "$LB_DIR/config/includes.chroot/opt/casting-platform/docker-compose.yml"
```

- [ ] **Step 2: Write the first-boot image-loading script**

`os-image/live-build-config/config/includes.chroot/opt/casting-platform/load-images.sh` — add
this creation to `build.sh` right after the block from Step 1 (it's static content, not
generated from anything, so it's simplest to write it via a heredoc in `build.sh` itself):

```bash
cat > "$LB_DIR/config/includes.chroot/opt/casting-platform/load-images.sh" <<'EOF'
#!/bin/sh
set -e
for tarball in /opt/casting-platform/images/*.tar; do
  tag=$(tar -xOf "$tarball" manifest.json | grep -o '"RepoTags":\["[^"]*"' | sed -E 's/.*\["([^"]*)"/\1/')
  if [ -n "$tag" ] && docker image inspect "$tag" > /dev/null 2>&1; then
    echo "already loaded: $tag"
  else
    echo "loading: $tarball"
    docker load -i "$tarball"
  fi
done
EOF
chmod +x "$LB_DIR/config/includes.chroot/opt/casting-platform/load-images.sh"
```

- [ ] **Step 3: Write the two systemd units (load-images, then compose-up)**

Still in `build.sh`, after Step 2's block:

```bash
mkdir -p "$LB_DIR/config/includes.chroot/etc/systemd/system"
cat > "$LB_DIR/config/includes.chroot/etc/systemd/system/casting-platform-load-images.service" <<'EOF'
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
EOF

cat > "$LB_DIR/config/includes.chroot/etc/systemd/system/casting-platform.service" <<'EOF'
[Unit]
Description=casting-platform Docker Compose stack
After=casting-platform-load-images.service
Requires=casting-platform-load-images.service

[Service]
Type=oneshot
RemainAfterExit=yes
WorkingDirectory=/opt/casting-platform
ExecStart=/usr/bin/docker compose up -d
ExecStop=/usr/bin/docker compose down

[Install]
WantedBy=multi-user.target
EOF
```

- [ ] **Step 4: Add the hook script that enables both units**

`os-image/live-build-config/config/hooks/live/0020-enable-casting-platform.hook.chroot`:
```bash
#!/bin/sh
set -e
systemctl enable casting-platform-load-images.service
systemctl enable casting-platform.service
```

Run: `chmod +x os-image/live-build-config/config/hooks/live/0020-enable-casting-platform.hook.chroot`

- [ ] **Step 5: Verify without a full rebuild**

This step needs a running Docker daemon (for real `docker build`/`docker save`) but not
`lb build`. Run the app-stack portion of `build.sh` standalone:
```bash
mkdir -p os-image/live-build-config/config/includes.chroot/opt/casting-platform/images
docker build -t casting-platform/backend:appliance backend
docker save casting-platform/backend:appliance -o os-image/live-build-config/config/includes.chroot/opt/casting-platform/images/backend.tar

test -s os-image/live-build-config/config/includes.chroot/opt/casting-platform/images/backend.tar && echo "tarball staged: OK"
docker rmi casting-platform/backend:appliance
docker load -i os-image/live-build-config/config/includes.chroot/opt/casting-platform/images/backend.tar
docker image inspect casting-platform/backend:appliance > /dev/null && echo "tarball loads back: OK"

sed -e 's#build: \./backend#image: casting-platform/backend:appliance#' docker-compose.yml \
  | grep -q "image: casting-platform/backend:appliance" && echo "compose transform: OK"
! grep -q "build: \./backend" <(sed -e 's#build: \./backend#image: casting-platform/backend:appliance#' docker-compose.yml) && echo "build directive removed: OK"

bash -n os-image/live-build-config/config/includes.chroot/opt/casting-platform/load-images.sh 2>/dev/null || echo "load-images.sh not yet created by this manual check — run full build.sh Step 1-2 blocks to generate it, then re-check with: bash -n <path>"
```
Expected: `tarball staged: OK`, `tarball loads back: OK`, `compose transform: OK`, `build
directive removed: OK` all print. This step only smoke-tests the `backend` service's
build/save/load round-trip and the `sed` transform logic (representative of all 4 built
services) — it does not build all 5 images, to keep this task's verification fast; Task 5's full
build exercises all of them together.

- [ ] **Step 6: Commit**

```bash
git add os-image/build.sh \
  os-image/live-build-config/config/hooks/live/0020-enable-casting-platform.hook.chroot
git commit -m "feat(os-image): package app-stack images with a first-boot load step"
```

(As in Task 2, remove any build-generated files Step 5's manual check left under
`config/includes.chroot/` before this commit — `images/*.tar` and `docker-compose.yml` under
`opt/casting-platform/` are `build.sh` output, not hand-authored config. Add both to
`os-image/.gitignore`: `live-build-config/config/includes.chroot/opt/casting-platform/images/`
and `live-build-config/config/includes.chroot/opt/casting-platform/docker-compose.yml`, and
`git rm --cached` them if `git status` shows them as staged.)

---

### Task 4: SSH access (key-only, no default key)

**Files:**
- Modify: `os-image/build.sh`
- Create: `os-image/live-build-config/config/hooks/live/0030-configure-ssh.hook.chroot`

**Interfaces:**
- Consumes: nothing from earlier tasks
- Produces: nothing consumed by later tasks in this plan (Task 5 boots the image and confirms
  SSH is reachable, but doesn't reference this task's code directly)

- [ ] **Step 1: Add the required-argument handling to build.sh**

In `os-image/build.sh`, add argument parsing right after the `set -euo pipefail` /
`REPO_ROOT`/`LB_DIR` lines, before the Docker check:

```bash
AUTHORIZED_KEYS=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --authorized-keys)
      AUTHORIZED_KEYS="$2"
      shift 2
      ;;
    *)
      echo "error: unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "$AUTHORIZED_KEYS" ]]; then
  echo "error: --authorized-keys <path> is required (no default SSH key is ever baked in)" >&2
  exit 1
fi
if [[ ! -f "$AUTHORIZED_KEYS" ]]; then
  echo "error: authorized_keys file not found at: $AUTHORIZED_KEYS" >&2
  exit 1
fi
```

- [ ] **Step 2: Add the key-staging step**

Add this block right after the argument-parsing block from Step 1 (still before the Docker
check):

```bash
echo "==> Staging SSH key"
mkdir -p "$LB_DIR/config/includes.chroot/root/.ssh"
cp "$AUTHORIZED_KEYS" "$LB_DIR/config/includes.chroot/root/.ssh/authorized_keys"
chmod 600 "$LB_DIR/config/includes.chroot/root/.ssh/authorized_keys"
```

- [ ] **Step 3: Write the hook script that locks down password auth**

`os-image/live-build-config/config/hooks/live/0030-configure-ssh.hook.chroot`:
```bash
#!/bin/sh
set -e
sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/' /etc/ssh/sshd_config
systemctl enable ssh.service
```

Run: `chmod +x os-image/live-build-config/config/hooks/live/0030-configure-ssh.hook.chroot`

- [ ] **Step 4: Verify the required-argument behavior (no Docker needed)**

Run:
```bash
./os-image/build.sh
echo "exit code: $?"
```
Expected: exits non-zero immediately with `error: --authorized-keys <path> is required...`,
before reaching the Docker check — confirming the build fails loudly rather than silently
proceeding without a key.

Run:
```bash
ssh-keygen -t ed25519 -f /tmp/os-image-test-key -N "" -q
./os-image/build.sh --authorized-keys /tmp/os-image-test-key.pub
```
Expected: this now runs past the argument check (it will proceed into the Docker/build steps
from Tasks 1-3 — let it run, or Ctrl-C once past the `==> Staging SSH key` line if you only want
to confirm this task's own step, since Task 5 will run a full build anyway). Confirm the staged
key file exists and matches:
```bash
diff /tmp/os-image-test-key.pub os-image/live-build-config/config/includes.chroot/root/.ssh/authorized_keys && echo "key staged correctly: OK"
bash -n os-image/live-build-config/config/hooks/live/0030-configure-ssh.hook.chroot && echo "hook syntax: OK"
```

- [ ] **Step 5: Commit**

```bash
git add os-image/build.sh \
  os-image/live-build-config/config/hooks/live/0030-configure-ssh.hook.chroot
git commit -m "feat(os-image): key-only SSH access, no default key baked in"
```

(Remove the test key's staged copy and add it to `.gitignore` as in prior tasks:
`live-build-config/config/includes.chroot/root/.ssh/authorized_keys`, then re-add/commit so only
`build.sh`'s ability to stage a key is tracked, never an actual key.)

---

### Task 5: QEMU boot verification (the real integration test)

**Files:**
- Create: `os-image/qemu-test.sh`

**Interfaces:**
- Consumes: the full `os-image/build.sh` from Tasks 1-4 combined, and its output
  `os-image/live-build-config/live-image-amd64.img`
- Produces: nothing — this is the terminal task for this plan

- [ ] **Step 1: Confirm QEMU is installed**

Run: `which qemu-system-x86_64`
Expected: a path prints. If not: `brew install qemu`, then re-check.

- [ ] **Step 2: Run a full build with all four prior tasks' logic combined**

```bash
ssh-keygen -t ed25519 -f /tmp/os-image-test-key -N "" -q
./os-image/build.sh --authorized-keys /tmp/os-image-test-key.pub
```
Expected: this now exercises everything from Tasks 1-4 in one real run — builds and stages
`network-config-service`, builds/saves all 5 app images, generates the appliance compose file,
stages the SSH key, then runs the full containerized `lb build`. This will take considerably
longer than Task 1's run (5 Docker image builds plus the OS bootstrap) — expect this to run for
tens of minutes, not the few minutes Task 1 alone took. Ends with
`os-image/live-build-config/live-image-amd64.img` present, same as Task 1's Step 6 check.

- [ ] **Step 3: Write the QEMU boot test script**

`os-image/qemu-test.sh`:
```bash
#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMG="$REPO_ROOT/os-image/live-build-config/live-image-amd64.img"
SSH_KEY="${1:?usage: qemu-test.sh <path-to-private-key-matching-the-authorized_keys-baked-into-the-image>}"
SERIAL_LOG="$(mktemp)"
SSH_PORT=2222

if [[ ! -f "$IMG" ]]; then
  echo "error: image not found at $IMG — run build.sh first" >&2
  exit 1
fi

echo "==> Booting $IMG under QEMU (serial log: $SERIAL_LOG)"
qemu-system-x86_64 \
  -m 2048 \
  -drive file="$IMG",format=raw,if=virtio \
  -netdev user,id=net0,hostfwd=tcp::"$SSH_PORT"-:22 \
  -device virtio-net-pci,netdev=net0 \
  -serial file:"$SERIAL_LOG" \
  -display none \
  -daemonize \
  -pidfile /tmp/os-image-qemu.pid

cleanup() {
  if [[ -f /tmp/os-image-qemu.pid ]]; then
    kill "$(cat /tmp/os-image-qemu.pid)" 2>/dev/null || true
    rm -f /tmp/os-image-qemu.pid
  fi
}
trap cleanup EXIT

echo "==> Waiting for boot (up to 5 minutes)"
for i in $(seq 1 60); do
  if grep -q "login:" "$SERIAL_LOG" 2>/dev/null; then
    echo "==> Login prompt reached after ~$((i * 5))s"
    break
  fi
  if [[ "$i" -eq 60 ]]; then
    echo "FAIL: no login prompt after 5 minutes. Serial log:" >&2
    cat "$SERIAL_LOG" >&2
    exit 1
  fi
  sleep 5
done

SSH_OPTS="-i $SSH_KEY -p $SSH_PORT -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=10"

echo "==> Waiting for SSH"
for i in $(seq 1 24); do
  if ssh $SSH_OPTS root@localhost true 2>/dev/null; then
    echo "==> SSH reachable after ~$((i * 5))s"
    break
  fi
  if [[ "$i" -eq 24 ]]; then
    echo "FAIL: SSH not reachable after 2 minutes" >&2
    exit 1
  fi
  sleep 5
done

echo "==> Checking network-config-service is enabled"
ssh $SSH_OPTS root@localhost "systemctl is-enabled network-config-service" | grep -q enabled \
  && echo "PASS: network-config-service enabled" \
  || { echo "FAIL: network-config-service not enabled" >&2; exit 1; }

echo "==> Waiting for app containers (up to 3 minutes, first boot loads+starts them)"
for i in $(seq 1 36); do
  RUNNING=$(ssh $SSH_OPTS root@localhost "docker ps --format '{{.Names}}' | wc -l" || echo 0)
  if [[ "$RUNNING" -ge 5 ]]; then
    echo "==> All 5 containers running after ~$((i * 5))s"
    break
  fi
  if [[ "$i" -eq 36 ]]; then
    echo "FAIL: fewer than 5 containers running after 3 minutes (got $RUNNING)" >&2
    ssh $SSH_OPTS root@localhost "docker ps -a" >&2 || true
    exit 1
  fi
  sleep 5
done

echo "==> Checking backend health endpoint"
ssh $SSH_OPTS root@localhost "curl -sf localhost:4000/health" | grep -q '"ok":true' \
  && echo "PASS: backend /health OK" \
  || { echo "FAIL: backend /health did not return ok:true" >&2; exit 1; }

echo "==> ALL CHECKS PASSED"
```

- [ ] **Step 4: Make it executable and run it**

Run:
```bash
chmod +x os-image/qemu-test.sh
./os-image/qemu-test.sh /tmp/os-image-test-key
```
Expected: `==> ALL CHECKS PASSED` at the end, after each intermediate `PASS:`/`==>` line. If a
specific check fails, the script prints which one and exits non-zero — since this is the first
time this exact boot sequence has ever run, treat a failure here as real information about the
image (e.g., a wrong systemd unit ordering, a missing package) to fix in the relevant earlier
task's files, not a bug in this test script alone. QEMU under x86_64 emulation on this arm64
Mac is slow — the timeouts above (5 min boot, 2 min SSH, 3 min containers) are generous
starting points; extend them if the image is just slow rather than actually broken.

- [ ] **Step 5: Commit**

```bash
git add os-image/qemu-test.sh
git commit -m "feat(os-image): QEMU boot verification for the appliance image"
```
