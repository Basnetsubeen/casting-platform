# Local development only: a practice box for the console's root shell. Root here is root of this container, not of your computer.
# It starts systemd like the real device, so systemctl, journalctl and services work.
FROM debian:12-slim
ENV container=docker
COPY os-image/live-build-config/config/package-lists/shell-tools.list.chroot /tmp/tools
# Manual pages are part of what people expect.
RUN rm -f /etc/dpkg/dpkg.cfg.d/docker /etc/dpkg/dpkg.cfg.d/docker-excludes && apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends --reinstall coreutils systemd systemd-sysv dbus python3 ca-certificates openssh-client nftables iptables nodejs $(grep -v '^#' /tmp/tools) \
 && rm -f /tmp/tools \
 && systemctl mask getty.target console-getty.service systemd-logind.service systemd-udevd.service systemd-networkd.service systemd-resolved.service
COPY os-image/live-build-config/config/includes.chroot/usr/local/sbin/os-shell /usr/local/sbin/os-shell
COPY os-image/live-build-config/config/includes.chroot/etc/systemd/system/os-shell.service /etc/systemd/system/os-shell.service
RUN systemctl enable os-shell.service \
 && printf '%s\n' 'command_not_found_handle() { case "$1" in docker|docker-compose|hotelctl|nft|swanctl|vtysh|rauc) echo "$1 works on the real device. This is the practice shell on your computer, which is kept apart from it.";; *) echo "$1: not installed. Try: apt update && apt install $1";; esac >&2; return 127; }' >> /root/.bashrc \
 && printf '%s\n' '. /root/.bashrc' > /root/.bash_profile
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
