ARG BASE=debian:bookworm-slim
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS build
WORKDIR /src
COPY shared-local/runner.ts shared-local/runner.ts
COPY network-config-service/package*.json network-config-service/
COPY portal-service/package*.json portal-service/
RUN for dir in network-config-service portal-service; do (cd "$dir" && npm ci) || exit 1; done
COPY network-config-service/ network-config-service/
COPY portal-service/ portal-service/
RUN for dir in network-config-service portal-service; do (cd "$dir" && npm run build && npm prune --omit=dev) || exit 1; done

FROM node:22-bookworm-slim AS node
FROM ${BASE}
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    dbus libstdc++6 procps systemd-sysv linux-image-amd64 initramfs-tools udev kmod e2fsprogs iproute2 nftables dnsmasq wireguard-tools \
    busybox isc-dhcp-client iputils-ping curl python3 netcat-openbsd && \
    rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/bin/node
COPY --from=build /src /opt/
COPY os-image/tests/gateway/ /lab/
ENTRYPOINT ["/bin/bash","/lab/stage.sh"]
