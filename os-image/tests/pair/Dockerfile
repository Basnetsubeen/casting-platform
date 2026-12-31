# A small appliance for the takeover drill: systemd, networkd, the firewall, WireGuard, Docker with PostgreSQL, and the real
# network and pair services. The hotel's other services are left out. Context: the repository root.
FROM node:24-bookworm-slim
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
    systemd systemd-sysv dbus nftables iptables iproute2 iputils-ping wireguard-tools python3 docker.io docker-compose curl procps >/dev/null && apt-get clean
# Units that reach for the real computer. The mount one can even remove Docker's emulator for other processors.
RUN systemctl mask systemd-binfmt.service proc-sys-fs-binfmt_misc.automount proc-sys-fs-binfmt_misc.mount systemd-sysctl.service systemd-modules-load.service \
    systemd-udevd.service systemd-udev-trigger.service systemd-logind.service getty.target console-getty.service systemd-networkd-wait-online.service >/dev/null 2>&1
COPY network-config-service/package.json network-config-service/package-lock.json network-config-service/tsconfig.json /opt/network-config-service/
COPY network-config-service/src /opt/network-config-service/src
COPY network-config-service/deploy/aurora-port-check /opt/network-config-service/deploy/
RUN cd /opt/network-config-service && npm ci --silent && npm run build --silent && ln -s /usr/local/bin/node /usr/bin/node
COPY network-config-service/deploy/network-config-service.service /etc/systemd/system/
COPY os-image/live-build-config/config/includes.chroot/etc/systemd/system/ /tmp/units/
COPY os-image/live-build-config/config/includes.chroot/usr/local/sbin/hotel-pair os-image/live-build-config/config/includes.chroot/usr/local/sbin/casting-backup /usr/local/sbin/
RUN cd /tmp/units && cp -r hotel-pair-gate.service hotel-pair.service casting-platform.service network-config-service.service.d casting-platform.service.d /etc/systemd/system/ && rm -r /tmp/units
COPY os-image/tests/pair/compose.yml /opt/casting-platform/docker-compose.yml
COPY os-image/tests/pair/images.service /etc/systemd/system/casting-platform-load-images.service
# The network service waits for udev on its first start.
RUN ln -s /bin/true /usr/bin/udevadm
RUN mkdir -p /etc/network-config-service /var/lib/portal-service && chmod 755 /usr/local/sbin/hotel-pair && \
    printf 'POSTGRES_USER=casting\nPOSTGRES_PASSWORD=drill\nPOSTGRES_DB=casting_platform\n' > /opt/casting-platform/.env && \
    systemctl enable systemd-networkd nftables docker network-config-service hotel-pair-gate hotel-pair casting-platform casting-platform-load-images >/dev/null 2>&1
VOLUME /var/lib/docker
STOPSIGNAL SIGRTMIN+3
# networkd waits for udev unless /sys is read-only, and a container has no udev.
CMD ["sh", "-c", "mount -o remount,ro,bind /sys; exec /lib/systemd/systemd"]
