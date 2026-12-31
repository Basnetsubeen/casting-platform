# systemd, the real pretend guest and the real address service. Context: the repository root.
FROM debian:12-slim
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
    systemd systemd-sysv dbus openssl python3 iproute2 nftables dnsmasq-base util-linux procps kmod >/dev/null && apt-get clean
RUN systemctl mask systemd-binfmt.service proc-sys-fs-binfmt_misc.automount proc-sys-fs-binfmt_misc.mount systemd-sysctl.service systemd-modules-load.service \
    systemd-udevd.service systemd-udev-trigger.service getty.target console-getty.service >/dev/null 2>&1
COPY os-image/live-build-config/config/includes.chroot/usr/local/sbin/hotel-guest-check /usr/local/sbin/hotel-guest-check
COPY os-image/live-build-config/config/includes.chroot/etc/systemd/system/hotel-guest-check.service /etc/systemd/system/
COPY os-image/tests/guest-check/hotel.sh /hotel.sh
# The real waits are for a real hotel.
RUN sed -i 's/^EVERY, AFTER_START, AFTER_CHANGE, AGAIN = .*/EVERY, AFTER_START, AFTER_CHANGE, AGAIN = 3600, 3600, 2, 1/' /usr/local/sbin/hotel-guest-check && grep -q '3600, 3600, 2, 1' /usr/local/sbin/hotel-guest-check
STOPSIGNAL SIGRTMIN+3
CMD ["/lib/systemd/systemd"]
