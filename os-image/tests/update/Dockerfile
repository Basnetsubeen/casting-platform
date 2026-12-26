# systemd, the real update service and stand-ins for RAUC, the backup and the disk. Context: the repository root.
FROM node:24-bookworm-slim
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
    systemd systemd-sysv dbus python3 curl openssl ca-certificates grub-common procps util-linux >/dev/null && apt-get clean
# Units that reach for the real computer. The mount one can even remove Docker's emulator for other processors.
RUN systemctl mask systemd-binfmt.service proc-sys-fs-binfmt_misc.automount proc-sys-fs-binfmt_misc.mount systemd-sysctl.service systemd-modules-load.service \
    systemd-udevd.service systemd-udev-trigger.service getty.target console-getty.service >/dev/null 2>&1
COPY os-image/live-build-config/config/includes.chroot/usr/local/sbin/hotel-update /usr/local/sbin/hotel-update
COPY os-image/live-build-config/config/includes.chroot/etc/systemd/system/hotel-update.service /etc/systemd/system/
COPY os-image/ab/install-bundle.sh /usr/local/sbin/casting-install-update
COPY os-image/ab/release-signature.mjs /usr/local/sbin/
COPY os-image/tests/update/setup.sh /tmp/setup.sh
RUN sh /tmp/setup.sh
STOPSIGNAL SIGRTMIN+3
CMD ["sh", "-c", "mount --bind /etc/fake-cmdline /proc/cmdline; exec /lib/systemd/systemd"]
