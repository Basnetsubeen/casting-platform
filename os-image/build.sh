#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LB_DIR="$REPO_ROOT/os-image/live-build-config"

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

echo "==> Staging SSH key"
mkdir -p "$LB_DIR/config/includes.chroot/root/.ssh"
cp "$AUTHORIZED_KEYS" "$LB_DIR/config/includes.chroot/root/.ssh/authorized_keys"
chmod 600 "$LB_DIR/config/includes.chroot/root/.ssh/authorized_keys"

echo "==> Checking Docker is available"
if ! docker info > /dev/null 2>&1; then
  echo "error: Docker daemon is not running (docker info failed). Start Docker Desktop first." >&2
  exit 1
fi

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
