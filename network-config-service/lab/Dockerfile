FROM node:22-bookworm-slim AS node
FROM debian:bookworm-slim
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends frr wireguard-tools iproute2 iputils-ping nftables netcat-openbsd tcpdump systemd-sysv dbus udev linux-image-arm64 initramfs-tools kmod e2fsprogs libstdc++6 python3-minimal procps && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/bin/node
COPY stage.sh /stage.sh
ENTRYPOINT ["/bin/bash","/stage.sh"]
