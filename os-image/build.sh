#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LB_DIR="$REPO_ROOT/os-image/live-build-config"

RELEASE_STAGE=0
AUTHORIZED_KEYS=""
ENV_FILE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --release-stage)
      RELEASE_STAGE=1
      shift
      ;;
    --authorized-keys)
      AUTHORIZED_KEYS="$2"
      shift 2
      ;;
    --env-file)
      ENV_FILE="$2"
      shift 2
      ;;
    *)
      echo "error: unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

# A reusable A/B release never takes installation credentials. Refuse a
# dirty staging area rather than packaging a previous site's configuration.
if [[ $RELEASE_STAGE == 1 ]]; then
  if [[ -n $AUTHORIZED_KEYS || -n $ENV_FILE ]]; then
    echo "Release staging takes no site credentials" >&2
    exit 2
  fi
  for file in root/.ssh/authorized_keys opt/casting-platform/.env srv/casting/commission; do
    path="$LB_DIR/config/includes.chroot/$file"
    [[ ! -e $path && ! -L $path ]] || { echo "Use a clean checkout for a release" >&2; exit 1; }
  done
  export OS_STAGE_ONLY=1 OS_SERVICE_CATALOG=1 OS_CONSOLE_TLS=1
else
  if [[ -z "$AUTHORIZED_KEYS" ]]; then
    echo "error: --authorized-keys <path> is required (no default SSH key is ever baked in)" >&2
    exit 1
  fi
  if [[ ! -f "$AUTHORIZED_KEYS" ]]; then
    echo "error: authorized_keys file not found at: $AUTHORIZED_KEYS" >&2
    exit 1
  fi
  if [[ -z "$ENV_FILE" ]]; then
    # NOTE: .env.example's values (JWT_SECRET, ADMIN_PASSWORD,
    # PROXY_SHARED_SECRET, POSTGRES_PASSWORD, ...) are development defaults,
    # not real secrets — baking them into every appliance image built from
    # this script would put the same hardcoded application credentials on
    # every unit, the exact class of problem --authorized-keys already
    # guards against for SSH. Same policy here: no default, fail loudly.
    echo "error: --env-file <path> is required (no default app secrets are ever baked in — .env.example's values are dev-only defaults, not real secrets)" >&2
    exit 1
  fi
  if [[ ! -f "$ENV_FILE" ]]; then
    echo "error: env file not found at: $ENV_FILE" >&2
    exit 1
  fi

  if grep -Eq 'FLEET_((RECOVERY|LICENSE)_MLDSA_PRIVATE_KEY|RECOVERY_(PRIVATE_KEY|ADMIN_ID)|ADMIN_TOTP|REVIEWER_(ID|TOTP))' "$ENV_FILE"; then
    echo 'Fleet recovery authority belongs on the fleet server only.' >&2
    exit 1
  fi
  echo "==> Staging SSH key"
  mkdir -p "$LB_DIR/config/includes.chroot/root/.ssh"
  cp "$AUTHORIZED_KEYS" "$LB_DIR/config/includes.chroot/root/.ssh/authorized_keys"
  chmod 600 "$LB_DIR/config/includes.chroot/root/.ssh/authorized_keys"
fi

echo "==> Checking Docker is available"
if ! docker info > /dev/null 2>&1; then
  echo "error: Docker daemon is not running (docker info failed). Start Docker Desktop first." >&2
  exit 1
fi

# NOTE: fail fast when Docker's VM disk is nearly full. This build writes several GB
# of image tarballs plus a multi-GB chroot and squashfs inside Docker's VM. When that
# disk fills, apt inside the build container gets truncated downloads and reports a
# misleading "At least one invalid signature was encountered" (or the container dies
# with "unexpected EOF") an hour or more into the build — this actually happened,
# three times, with ~32GB of stale stopped build containers filling the VM disk.
# Staging alone writes the image archives to the checkout and does not
# create a live-build chroot, squashfs or live disk in Docker.
minimum=20
if [[ $RELEASE_STAGE == 1 ]]; then minimum=8; fi
MIN_FREE_KB=$((minimum * 1024 * 1024))
FREE_KB=$(docker run --rm debian:12 df -Pk / 2>/dev/null | awk 'NR==2 {print $4}' || true)
if [[ -z "$FREE_KB" || "$FREE_KB" -lt "$MIN_FREE_KB" ]]; then
  echo "error: Docker's VM has only $((${FREE_KB:-0} / 1024 / 1024))GB free; this build needs at least ${minimum}GB. Free space first (e.g. remove stopped containers: docker ps -a --size; docker system df) and re-run." >&2
  exit 1
fi

echo "==> Building network-config-service"
(cd "$REPO_ROOT/network-config-service" && npm ci && npm run build)

echo "==> Staging network-config-service into the image"
# NOTE: staging dist/package.json/package-lock.json alone is NOT enough to
# run the service — tsc doesn't bundle, so dist/*.js still has bare
# `import fastify from "fastify"` etc. that need a real node_modules/ at
# runtime, and nothing installed it on the appliance (npm isn't even in the
# package list). Without this, ExecStart dies with ERR_MODULE_NOT_FOUND and
# Restart=on-failure crash-loops it forever — invisible to a boot-time test
# that only checks `systemctl is-enabled` (which reports "enabled" for a
# unit that has never once successfully started; is-active or a real port
# probe is what actually proves it's running — see qemu-test.sh).
# `npm ci --prefix <dir>` installs into <dir>/node_modules using
# <dir>/package.json + package-lock.json without touching this repo's own
# node_modules (already staged into the image dir before this runs), and
# `--omit=dev` keeps it to the 3 real runtime deps (fastify,
# @fastify/sensible, zod) and their transitive deps only — confirmed
# pure-JS, no native .node binaries, so a tree built on this arm64 host is
# safe to run on the amd64 appliance.
mkdir -p "$LB_DIR/config/includes.chroot/opt/network-config-service"
cp -r "$REPO_ROOT/network-config-service/dist" \
      "$REPO_ROOT/network-config-service/package.json" \
      "$REPO_ROOT/network-config-service/package-lock.json" \
      "$LB_DIR/config/includes.chroot/opt/network-config-service/"
npm ci --omit=dev --prefix "$LB_DIR/config/includes.chroot/opt/network-config-service"
mkdir -p "$LB_DIR/config/includes.chroot/etc/systemd/system"
cp "$REPO_ROOT/network-config-service/deploy/network-config-service.service" \
   "$LB_DIR/config/includes.chroot/etc/systemd/system/network-config-service.service"

cp "$REPO_ROOT/network-config-service/deploy/aurora-route@.service" \
   "$LB_DIR/config/includes.chroot/etc/systemd/system/aurora-route@.service"

echo "==> Building and staging device-manager"
# Same pattern as network-config-service above: tsc output plus a production-only
# node_modules (fastify, @fastify/sensible, multicast-dns, zod; all pure JS).
(cd "$REPO_ROOT/device-manager" && npm ci && npm run build)
mkdir -p "$LB_DIR/config/includes.chroot/opt/device-manager"
cp -r "$REPO_ROOT/device-manager/dist" \
      "$REPO_ROOT/device-manager/package.json" \
      "$REPO_ROOT/device-manager/package-lock.json" \
      "$LB_DIR/config/includes.chroot/opt/device-manager/"
npm ci --omit=dev --prefix "$LB_DIR/config/includes.chroot/opt/device-manager"
cp "$REPO_ROOT/device-manager/deploy/device-manager.service" \
   "$LB_DIR/config/includes.chroot/etc/systemd/system/device-manager.service"

echo "==> Building and staging portal-service"
# Same pattern again (fastify, @fastify/sensible, zod; all pure JS).
(cd "$REPO_ROOT/portal-service" && npm ci && npm run build)
mkdir -p "$LB_DIR/config/includes.chroot/opt/portal-service"
cp -r "$REPO_ROOT/portal-service/dist" \
      "$REPO_ROOT/portal-service/package.json" \
      "$REPO_ROOT/portal-service/package-lock.json" \
      "$LB_DIR/config/includes.chroot/opt/portal-service/"
npm ci --omit=dev --prefix "$LB_DIR/config/includes.chroot/opt/portal-service"
cp "$REPO_ROOT/portal-service/deploy/portal-service.service" \
   "$LB_DIR/config/includes.chroot/etc/systemd/system/portal-service.service"
mkdir -p "$LB_DIR/config/includes.chroot/opt/portal-service/deploy"
cp "$REPO_ROOT/portal-service/deploy/portal-block.nft" "$LB_DIR/config/includes.chroot/opt/portal-service/deploy/"
cp "$REPO_ROOT/portal-service/deploy/portal-block.service" \
   "$LB_DIR/config/includes.chroot/etc/systemd/system/portal-block.service"

echo "==> Building and staging pms-service"
# Same pattern again (fastify, @fastify/sensible, zod; all pure JS).
(cd "$REPO_ROOT/pms-service" && npm ci && npm run build)
mkdir -p "$LB_DIR/config/includes.chroot/opt/pms-service"
cp -r "$REPO_ROOT/pms-service/dist" \
      "$REPO_ROOT/pms-service/package.json" \
      "$REPO_ROOT/pms-service/package-lock.json" \
      "$LB_DIR/config/includes.chroot/opt/pms-service/"
npm ci --omit=dev --prefix "$LB_DIR/config/includes.chroot/opt/pms-service"
cp "$REPO_ROOT/pms-service/deploy/pms-service.service" \
   "$LB_DIR/config/includes.chroot/etc/systemd/system/pms-service.service"

echo "==> Building and staging iptv-probe"
# Same pattern (fastify, zod; pure JS).
(cd "$REPO_ROOT/iptv-probe" && npm ci && npm run build)
mkdir -p "$LB_DIR/config/includes.chroot/opt/iptv-probe"
cp -r "$REPO_ROOT/iptv-probe/dist" \
      "$REPO_ROOT/iptv-probe/package.json" \
      "$REPO_ROOT/iptv-probe/package-lock.json" \
      "$LB_DIR/config/includes.chroot/opt/iptv-probe/"
npm ci --omit=dev --prefix "$LB_DIR/config/includes.chroot/opt/iptv-probe"
cp "$REPO_ROOT/iptv-probe/deploy/iptv-probe.service" \
   "$LB_DIR/config/includes.chroot/etc/systemd/system/iptv-probe.service"

echo "==> Building and staging iptv-hls"
(cd "$REPO_ROOT/iptv-hls" && npm ci && npm run build)
mkdir -p "$LB_DIR/config/includes.chroot/opt/iptv-hls"
cp -r "$REPO_ROOT/iptv-hls/dist" \
      "$REPO_ROOT/iptv-hls/package.json" \
      "$REPO_ROOT/iptv-hls/package-lock.json" \
      "$LB_DIR/config/includes.chroot/opt/iptv-hls/"
npm ci --omit=dev --prefix "$LB_DIR/config/includes.chroot/opt/iptv-hls"
cp "$REPO_ROOT/iptv-hls/deploy/iptv-hls.service" \
   "$LB_DIR/config/includes.chroot/etc/systemd/system/iptv-hls.service"

echo "==> Building and staging headend-service"
(cd "$REPO_ROOT/headend-service" && npm ci && npm run build)
mkdir -p "$LB_DIR/config/includes.chroot/opt/headend-service"
cp -r "$REPO_ROOT/headend-service/dist" \
      "$REPO_ROOT/headend-service/package.json" \
      "$REPO_ROOT/headend-service/package-lock.json" \
      "$LB_DIR/config/includes.chroot/opt/headend-service/"
npm ci --omit=dev --prefix "$LB_DIR/config/includes.chroot/opt/headend-service"
cp "$REPO_ROOT/headend-service/deploy/headend-service.service" \
   "$LB_DIR/config/includes.chroot/etc/systemd/system/headend-service.service"

echo "==> Building and staging security-service"
(cd "$REPO_ROOT/security-service" && npm ci && npm run build)
mkdir -p "$LB_DIR/config/includes.chroot/opt/security-service"
cp -r "$REPO_ROOT/security-service/dist" \
      "$REPO_ROOT/security-service/package.json" \
      "$REPO_ROOT/security-service/package-lock.json" \
      "$LB_DIR/config/includes.chroot/opt/security-service/"
npm ci --omit=dev --prefix "$LB_DIR/config/includes.chroot/opt/security-service"
cp "$REPO_ROOT/security-service/deploy/"security-{service,engine,tls}.service \
   "$REPO_ROOT/security-service/deploy/security-tls.socket" \
   "$LB_DIR/config/includes.chroot/etc/systemd/system/"

echo "==> Building and staging device-status"
(cd "$REPO_ROOT/device-status" && npm ci && npm run build)
mkdir -p "$LB_DIR/config/includes.chroot/opt/device-status"
cp -r "$REPO_ROOT/device-status/dist" \
      "$REPO_ROOT/device-status/package.json" \
      "$REPO_ROOT/device-status/package-lock.json" \
      "$LB_DIR/config/includes.chroot/opt/device-status/"
npm ci --omit=dev --prefix "$LB_DIR/config/includes.chroot/opt/device-status"
cp "$REPO_ROOT/device-status/deploy/device-status.service" "$LB_DIR/config/includes.chroot/etc/systemd/system/"
cp "$REPO_ROOT/device-status/deploy/casting-factory-reset.service" "$LB_DIR/config/includes.chroot/etc/systemd/system/"
install -m 0755 "$REPO_ROOT/device-status/deploy/casting-factory-reset" "$LB_DIR/config/includes.chroot/usr/local/sbin/casting-factory-reset"
mkdir -p "$LB_DIR/config/includes.chroot/etc/systemd/logind.conf.d"
cp "$REPO_ROOT/device-status/deploy/reset-button.conf" "$LB_DIR/config/includes.chroot/etc/systemd/logind.conf.d/"
install -m 0755 "$REPO_ROOT/device-status/deploy/device-console" "$LB_DIR/config/includes.chroot/usr/local/sbin/device-console"
# The second screen (Alt+F2) keeps the ordinary login for maintenance accounts.
for screen in serial-getty@.service:serial getty@tty1.service:screen; do
  mkdir -p "$LB_DIR/config/includes.chroot/etc/systemd/system/${screen%:*}.d"  # macOS install has no -D
  install -m 0644 "$REPO_ROOT/device-status/deploy/${screen#*:}-menu.conf" "$LB_DIR/config/includes.chroot/etc/systemd/system/${screen%:*}.d/menu.conf"
done

echo "==> Building and saving app-stack images"
# NOTE: --platform linux/amd64 is required here even though this script is
# usually run on an arm64 host (Apple Silicon). The appliance image is always
# amd64 (see `lb config --architectures amd64` below); without an explicit
# --platform, `docker build`/`docker pull` default to the host's native arch,
# which would stage arm64 image tarballs that fail with "exec format error"
# when `docker load`/`docker run` on the booted amd64 appliance. Docker
# Desktop's bundled QEMU-based emulation handles the cross-build transparently.
#
# NOTE: `rm -rf` + recreate rather than trusting `docker save -o` to cleanly
# overwrite an existing file at the same path. On this Docker Desktop/macOS
# setup, re-running the build repeatedly left behind numbered duplicates
# (`db 2.tar`, `db 3.tar`, ...) instead of overwriting in place, and the
# LATER `cp -a` that copies this whole tree into the build container failed
# reading them ("Resource deadlock avoided") — a real, reproduced failure
# across multiple rebuilds, not a one-off. Wiping the directory first avoids
# whatever virtiofs/bind-mount write-conflict causes this, regardless of its
# exact mechanism.
rm -rf "$LB_DIR/config/includes.chroot/opt/casting-platform/images"
mkdir -p "$LB_DIR/config/includes.chroot/opt/casting-platform/images"
for svc in backend cms tv-landing casting-proxy; do
  tag="casting-platform/$svc:appliance"
  recipe="$REPO_ROOT/$svc/Dockerfile"
  if [[ -f "$recipe.appliance" ]]; then recipe="$recipe.appliance"; fi
  docker build --platform linux/amd64 -f "$recipe" -t "$tag" "$REPO_ROOT/$svc"
  # Match the catalog packs. docker load detects gzip. The loader still verifies the exact ID.
  docker save "$tag" | gzip -1 > "$LB_DIR/config/includes.chroot/opt/casting-platform/images/$svc.tar"
done
if [[ "${OS_LOCAL_POSTGRES:-0}" != 1 ]]; then docker pull --platform linux/amd64 postgres:16; fi
test "$(docker image inspect postgres:16 --format '{{.Architecture}}')" = amd64
docker save postgres:16 | gzip -1 > "$LB_DIR/config/includes.chroot/opt/casting-platform/images/db.tar"

stage="$LB_DIR/config/includes.chroot"
# Verify exact image IDs, even when a subsequent release reuses an appliance tag.
for svc in backend cms tv-landing casting-proxy db; do
  tag="casting-platform/$svc:appliance"
  if [[ "$svc" == db ]]; then tag=postgres:16; fi
  id=$(bash "$REPO_ROOT/os-image/image-id.sh" "$stage/opt/casting-platform/images/$svc.tar")
  echo "$tag $id" > "$stage/opt/casting-platform/images/$svc.tar.id"
done

# Stage matching native age tools for backups and restores in both A/B roots.
docker build --platform linux/amd64 -t casting-platform/age:appliance - < "$REPO_ROOT/os-image/age.Dockerfile"
mkdir -p "$stage/usr/local/bin"
for binary in age age-keygen; do
  docker run --rm --network none --platform linux/amd64 --entrypoint cat casting-platform/age:appliance "/usr/local/bin/$binary" > "$stage/usr/local/bin/$binary"
  chmod 0755 "$stage/usr/local/bin/$binary"
done

# The traffic inspection engine, built from the checked source release.
docker build --platform linux/amd64 --target engine --output "type=local,dest=$stage" "$REPO_ROOT/security-service/engine"
test -x "$stage/opt/suricata/bin/suricata"

# Bookworm's distribution Node is too old for the appliance services.
mkdir -p "$stage/usr/local/bin"
docker run --rm --network none --platform linux/amd64 --entrypoint cat casting-platform/backend:appliance /usr/local/bin/node > "$stage/usr/local/bin/node"
chmod 755 "$stage/usr/local/bin/node" "$stage/opt/device-manager/dist/cli.js"
for svc in network-config-service device-manager portal-service pms-service security-service security-tls device-status iptv-probe iptv-hls headend-service; do
  unit="$stage/etc/systemd/system/$svc.service"
  sed 's|=/usr/bin/node |=/usr/local/bin/node |' "$unit" > "$unit.new"
  mv "$unit.new" "$unit"
done

python3 "$REPO_ROOT/os-image/ab/iptv_payload.py" record "$stage"

echo "==> Generating appliance docker-compose.yml"
# NOTE: the repo's docker-compose.yml has no top-level `version:` key (it's
# written for the Compose v2 CLI, which infers the schema from `services:`
# alone). The appliance only has the Debian-native `docker-compose` v1 CLI
# available (see the package-lists comment for why: docker-compose-plugin/v2
# isn't in Debian 12's apt repos without adding Docker's own repo). Without an
# explicit version key, docker-compose v1 defaults to the legacy v1 schema,
# which doesn't understand a top-level `services:` key at all. Prepending a
# `version: "3.8"` line makes v1 parse it as the same schema Compose v2 uses.
#
# NOTE: the last sed expression bakes the backend's socket bind-mount source to
# the real /run/network-config-service, where network-config-service.service
# creates its socket (RuntimeDirectory), instead of the repo compose file's
# ${NETWORK_CONFIG_SOCKET_DIR:-/tmp/network-config-service} dev default — so the
# appliance needs no environment variable indirection for it.
{
  echo 'version: "3.8"'
  # BSD sed lacks GNU basic-regex alternation. Strip development restart
  # policies by service before adding each appliance policy exactly once.
  awk '
    /^  [^ ]+:$/ { app = ($1 ~ /^(backend|cms|tv-landing|casting-proxy):$/) }
    !(app && /^    restart:/)
  ' "$REPO_ROOT/docker-compose.yml" | sed \
    -e 's#NETWORK_CONFIG_SOCKET_PATH: /run/network-config-service/network-config.sock#NETWORK_CONFIG_SOCKET_PATH: /run/network-config-service/network-config.sock\n      REQUIRE_GUEST_POLICY: "1"\n      CASTING_MONITOR_REQUIRED: "1"#' \
    -e 's#- media:/data/media#- media:/data/media\n      - /var/lib/casting-monitor:/run/casting-monitor:ro#' \
    -e 's#- media:/data/media#- media:/data/media\n      - /srv/casting/fleet-device:/run/fleet-device:ro#' \
    -e 's#FLEET_TLS_MODE:#FLEET_DEVICE_TLS_DIR: ${FLEET_DEVICE_TLS_DIR:-}\n      FLEET_TLS_MODE:#' \
    -e 's#build: \./backend#image: casting-platform/backend:appliance\n    restart: on-failure#' \
    -e 's#build: \./cms#image: casting-platform/cms:appliance\n    restart: "on-failure:2"#' \
    -e 's#build: \./tv-landing#image: casting-platform/tv-landing:appliance\n    restart: "on-failure:2"#' \
    -e 's#build: \./casting-proxy#image: casting-platform/casting-proxy:appliance\n    restart: "on-failure:2"#' \
    -e 's#\${NETWORK_CONFIG_SOCKET_DIR:-/tmp/network-config-service}#/run/network-config-service#' \
    -e 's#\${DEVICE_MANAGER_SOCKET_DIR:-/tmp/device-manager}#/run/device-manager#' \
    -e 's#\${PORTAL_SERVICE_SOCKET_DIR:-/tmp/portal-service}#/run/portal-service#' \
    -e 's#\${PMS_SERVICE_SOCKET_DIR:-/tmp/pms-service}#/run/pms-service#' \
    -e 's#\${SECURITY_SERVICE_SOCKET_DIR:-/tmp/security-service}#/run/security-service#' \
    -e 's#\${DEVICE_STATUS_SOCKET_DIR:-/tmp/device-status}#/run/device-status#' \
    -e 's#\${IPTV_PROBE_SOCKET_DIR:-/tmp/iptv-probe}#/run/iptv-probe#' \
    -e 's#\${IPTV_HLS_SOCKET_DIR:-/tmp/iptv-hls}#/run/iptv-hls#' \
    -e 's#\${HEADEND_SOCKET_DIR:-/tmp/headend-service}#/run/headend-service#' \
    -e 's#\${OS_SHELL_SOCKET_DIR:-/tmp/os-shell}#/run/os-shell#' \
    -e 's#\${BACKUP_CONTROL_DIR:-/tmp/casting-backup-control}#/run/casting-backup-control#' \
    -e 's#\${BACKUP_STATUS_DIR:-/tmp/casting-backup-status}#/var/lib/casting-backup-status#'
} > "$LB_DIR/config/includes.chroot/opt/casting-platform/docker-compose.yml"
if ! grep -qF -- '/srv/casting/fleet-device:/run/fleet-device:ro' "$stage/opt/casting-platform/docker-compose.yml" ||
   ! grep -qF 'FLEET_DEVICE_TLS_DIR:' "$stage/opt/casting-platform/docker-compose.yml"; then
  echo "Missing appliance TLS identity mount or switch" >&2
  exit 1
fi
# Each app has one appliance restart policy. Duplicates may be silently
# overridden by old Compose versions and are a parse error in recent ones.
awk '
  /^  [^ ]+:$/ { service=$1 }
  /^    restart:/ { if (++count[service] > 1) exit 1 }
' "$stage/opt/casting-platform/docker-compose.yml" || {
  echo "Duplicate service restart policy in appliance Compose" >&2
  exit 1
}
# Always remove the generated override when switching back to a base build.
override="$stage/opt/casting-platform/docker-compose.override.yml"
if [[ -e "$override" || -L "$override" ]]; then
  if [[ -L "$override" ]] || ! grep -qx '# Generated by stage-catalog.sh' "$override"; then
    echo "Refusing to overwrite an unmanaged Compose override" >&2
    exit 1
  fi
  rm -f "$override"
fi
if [[ ${OS_CONSOLE_TLS:-0} != 0 && ( ${OS_CONSOLE_TLS} != 1 || ${OS_SERVICE_CATALOG:-0} != 1 ) ]]; then
  echo "OS_CONSOLE_TLS=1 needs OS_SERVICE_CATALOG=1" >&2
  exit 1
fi
case ${OS_SERVICE_CATALOG:-0} in
  0) ;;
  1) bash "$REPO_ROOT/os-image/stage-catalog.sh" "$stage/opt/casting-platform" ;;
  *) echo "OS_SERVICE_CATALOG must be 0 or 1" >&2; exit 1 ;;
esac
# NOTE: the socket-dir sed above only works while the repo compose file's default string is
# exactly what it matches; if someone edits that default the appliance would silently keep the
# /tmp dev path and backend could never reach the daemon. Fail the build instead.
if ! grep -q -- '- /run/network-config-service:/run/network-config-service' \
     "$LB_DIR/config/includes.chroot/opt/casting-platform/docker-compose.yml"; then
  echo "error: generated appliance docker-compose.yml does not bind-mount /run/network-config-service — the sed for NETWORK_CONFIG_SOCKET_DIR no longer matches docker-compose.yml" >&2
  exit 1
fi

if ! grep -q -- '- /run/device-manager:/run/device-manager' \
     "$LB_DIR/config/includes.chroot/opt/casting-platform/docker-compose.yml"; then
  echo "error: generated appliance docker-compose.yml does not bind-mount /run/device-manager — the sed for DEVICE_MANAGER_SOCKET_DIR no longer matches docker-compose.yml" >&2
  exit 1
fi

if ! grep -q -- '- /run/os-shell:/run/os-shell' \
     "$LB_DIR/config/includes.chroot/opt/casting-platform/docker-compose.yml"; then
  echo "error: generated appliance docker-compose.yml does not bind-mount /run/os-shell — the sed for OS_SHELL_SOCKET_DIR no longer matches docker-compose.yml" >&2
  exit 1
fi

if ! grep -q -- '- /run/portal-service:/run/portal-service' \
     "$LB_DIR/config/includes.chroot/opt/casting-platform/docker-compose.yml"; then
  echo "error: generated appliance docker-compose.yml does not bind-mount /run/portal-service — the sed for PORTAL_SERVICE_SOCKET_DIR no longer matches docker-compose.yml" >&2
  exit 1
fi

if ! grep -q -- '- /run/pms-service:/run/pms-service' \
     "$LB_DIR/config/includes.chroot/opt/casting-platform/docker-compose.yml"; then
  echo "error: generated appliance docker-compose.yml does not bind-mount /run/pms-service — the sed for PMS_SERVICE_SOCKET_DIR no longer matches docker-compose.yml" >&2
  exit 1
fi

if ! grep -q -- '- /run/security-service:/run/security-service' \
     "$LB_DIR/config/includes.chroot/opt/casting-platform/docker-compose.yml"; then
  echo "error: generated appliance docker-compose.yml does not bind-mount /run/security-service — the sed for SECURITY_SERVICE_SOCKET_DIR no longer matches docker-compose.yml" >&2
  exit 1
fi

if ! grep -q -- '- /run/device-status:/run/device-status' \
     "$LB_DIR/config/includes.chroot/opt/casting-platform/docker-compose.yml"; then
  echo "error: generated appliance docker-compose.yml does not bind-mount /run/device-status — the sed for DEVICE_STATUS_SOCKET_DIR no longer matches docker-compose.yml" >&2
  exit 1
fi

if ! grep -q -- '- /run/iptv-probe:/run/iptv-probe' \
     "$LB_DIR/config/includes.chroot/opt/casting-platform/docker-compose.yml"; then
  echo "error: generated appliance docker-compose.yml does not bind-mount /run/iptv-probe — the sed for IPTV_PROBE_SOCKET_DIR no longer matches docker-compose.yml" >&2
  exit 1
fi

if ! grep -q -- '- /run/iptv-hls:/run/iptv-hls' \
     "$LB_DIR/config/includes.chroot/opt/casting-platform/docker-compose.yml"; then
  echo "error: generated appliance docker-compose.yml does not bind-mount /run/iptv-hls — the sed for IPTV_HLS_SOCKET_DIR no longer matches docker-compose.yml" >&2
  exit 1
fi

if ! grep -q -- '- /run/headend-service:/run/headend-service' \
     "$LB_DIR/config/includes.chroot/opt/casting-platform/docker-compose.yml"; then
  echo "error: generated appliance docker-compose.yml does not bind-mount /run/headend-service — the sed for HEADEND_SOCKET_DIR no longer matches docker-compose.yml" >&2
  exit 1
fi

if ! grep -qF -- '- /run/casting-backup-control:/run/casting-backup-control:ro' \
     "$LB_DIR/config/includes.chroot/opt/casting-platform/docker-compose.yml"; then
  echo "error: generated appliance docker-compose.yml lacks the backup request socket mount" >&2
  exit 1
fi

if ! grep -qF -- '- /var/lib/casting-backup-status:/run/casting-backup-status:ro' \
     "$LB_DIR/config/includes.chroot/opt/casting-platform/docker-compose.yml"; then
  echo "error: generated appliance docker-compose.yml lacks the read-only backup status mount" >&2
  exit 1
fi

if [[ $RELEASE_STAGE == 0 ]]; then
  echo "==> Staging appliance .env"
  # The repo's docker-compose.yml reads several vars (DATABASE_URL, JWT_SECRET,
  # PROXY_SHARED_SECRET, ADMIN_PASSWORD, ...) with no compose-level default for
  # some of them (e.g. DATABASE_URL). Without a .env file next to
  # docker-compose.yml on the appliance, `docker-compose up -d` would pass an
  # empty DATABASE_URL to the backend container, and Prisma throws at client
  # construction ("environment variable not found: DATABASE_URL"), crash-looping
  # the backend and failing the /health check. The caller-supplied --env-file
  # (real per-deployment secrets, required — see the argument check above) is
  # staged here, never .env.example's dev-only placeholder values.
  cp "$ENV_FILE" "$LB_DIR/config/includes.chroot/opt/casting-platform/.env"
  chmod 600 "$LB_DIR/config/includes.chroot/opt/casting-platform/.env"
fi

# These files are tracked in includes.chroot. Keep one copy of the slot
# transition logic so staging cannot overwrite it with an older startup policy.
test -x "$stage/opt/casting-platform/load-images.sh"
test -s "$stage/etc/systemd/system/casting-platform-load-images.service"
test -s "$stage/etc/systemd/system/casting-platform.service"

if [[ "${OS_STAGE_ONLY:-0}" == 1 ]]; then
  echo "==> Staged host services, Compose configuration and offline images"
  exit 0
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
# output file for this image type is live-image-amd64.img, not .hdd.
#
# NOTE: --hdd-size explicitly overrides live-build's default "auto" sizing
# (`du -ms` of the built chroot content, see /usr/lib/live/build/binary_hdd).
# Auto-sizing produced an image too small to actually boot successfully: the
# app-stack Docker tarballs baked into includes.chroot require additional
# room for their full uncompressed contents at first boot, since `docker load`
# expands each tarball into Docker's own image store on top of the space the
# tarball itself already occupies — auto-sizing doesn't account for this
# runtime-only requirement, only for the static content size. Confirmed by an
# actual boot: casting-platform-load-images.service failed with "no space
# left on device" partway through loading images on an auto-sized image.
# 8192 (MB) comfortably covers the ~936MB base OS + ~2.6GB of tarballs +
# ~2.6GB for their loaded/expanded copies + headroom.
# NOTE: net.ifnames=0 biosdevname=0 keep the kernel's own eth0..ethN names instead of udev's
# predictable names (ens3, enp1s0, ...). The physical ports are then renamed port1..port6 by
# includes.chroot/etc/udev/rules.d/70-hotelgw-ports.rules (PCI address order, or a per-board
# /etc/hotelgw/port-map), which is what network-config-service's port model is keyed on; ethN
# order alone is kernel probe order and not stable across boards. NICs beyond the six ports keep
# their ethN name.
# NOTE: --bootappend-live's value REPLACES the entire kernel append line
# (live-build substitutes it wholesale into @APPEND_LIVE@ in live.cfg — see
# /usr/lib/live/build/binary_syslinux — it does not add to a base string).
# Confirmed the hard way: `--bootappend-live 'persistence'` alone produced
# `append persistence` with `boot=live components` gone entirely, so the
# initramfs never took the live-boot code path at all and dropped to a
# BusyBox rescue shell ("No root device specified. Boot arguments must
# include a root= parameter.") — diagnosed via a QEMU monitor screendump
# since this image's kernel doesn't mirror console output to serial. The
# live-amd64-failsafe entry's own literal append line confirms
# `boot=live components` is the real baseline to preserve. `persistence`
# itself is the parameter live-boot needs to activate persistent storage —
# without it this is a plain live/RAM system: the whole root filesystem is
# a read-only squashfs with a tmpfs overlay for writes, discarded on every
# shutdown, which would silently discard network-config-service's config
# changes and all other appliance state on every reboot.
# Installed servers must never auto-login a live user or wait for media removal.
# Separate persistence sources keep Docker on ext4, outside the live root overlay.
docker run --rm --privileged \
  --platform linux/amd64 \
  -v "$LB_DIR:/build-src" \
  -v "$REPO_ROOT/os-image/add-uefi.sh:/add-uefi.sh:ro" \
  debian:12 \
  bash -c "set -e && \
    apt-get update && apt-get install -y live-build fdisk dosfstools parted kpartx e2fsprogs mtools grub-common grub-efi-amd64-bin && \
    mkdir -p /build && cp -a /build-src/config /build/config && \
    cd /build && \
    lb config --distribution bookworm --architectures amd64 --binary-images hdd \
      --hdd-size 8192 \
      --bootappend-live 'boot=live live-config.noautologin noeject components persistence net.ifnames=0 biosdevname=0' \
      --archive-areas 'main contrib non-free non-free-firmware' && \
    lb build && \
    cp /build/live-image-amd64.img /build-src/live-image-amd64.img && \
    echo '==> Adding the UEFI start file' && \
    bash /add-uefi.sh /build-src/live-image-amd64.img && \
    echo '==> Adding a persistence partition' && \
    IMG=/build-src/live-image-amd64.img && \
    CURRENT_SIZE=\$(stat -c%s \"\$IMG\") && \
    NEW_SIZE=\$((CURRENT_SIZE + 4294967296)) && \
    truncate -s \"\$NEW_SIZE\" \"\$IMG\" && \
    END_SECTOR=\$(parted -s \"\$IMG\" unit s print | awk '/^ 1/ {print \$3}' | tr -d 's') && \
    parted -s \"\$IMG\" mkpart primary ext4 \"\$((END_SECTOR + 1))s\" 100% && \
    LOOP=\$(losetup -f) && \
    losetup -P \"\$LOOP\" \"\$IMG\" && \
    kpartx -av \"\$LOOP\" && \
    sleep 1 && \
    MAPDEV=/dev/mapper/\$(basename \"\$LOOP\")p2 && \
    mkfs.ext4 -L persistence \"\$MAPDEV\" && \
    mkdir -p /mnt/persist && \
    mount \"\$MAPDEV\" /mnt/persist && \
    printf '%s\n' '/ union,source=rootfs' '/var/lib/docker bind,source=containers' > /mnt/persist/persistence.conf && \
    umount /mnt/persist && \
    kpartx -d \"\$LOOP\" && \
    losetup -d \"\$LOOP\""

echo "==> Build complete: $LB_DIR/live-image-amd64.img"
