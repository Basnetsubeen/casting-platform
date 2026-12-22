FROM debian:12
ENV DEBIAN_FRONTEND=noninteractive
COPY *.chroot /tmp/
RUN --mount=type=cache,id=dawn-apt,target=/var/cache/apt,sharing=locked rm -f /etc/apt/apt.conf.d/docker-clean && sed -i 's/^Components: main$/Components: main contrib non-free non-free-firmware/' /etc/apt/sources.list.d/debian.sources && \
    apt-get -o Acquire::Retries=6 update && \
    apt-get -o Acquire::Retries=6 install -y --no-install-recommends systemd-sysv linux-image-amd64 initramfs-tools udev systemd-timesyncd kmod dbus dbus-user-session procps psmisc iputils-ping less vim-tiny locales file rsync netcat-openbsd openssh-client tzdata logrotate iptables xz-utils zstd gzip jq sudo python3-venv $(grep -hvE '^(#|$)' /tmp/*.chroot) && \
    test -x /sbin/init && test -s "$(ls /boot/initrd.img-* |head -1)" && \
    apt-get clean && rm -rf /var/lib/apt/lists/* /tmp/*.chroot /etc/ssh/ssh_host_* /usr/sbin/policy-rc.d && \
    truncate -s0 /etc/machine-id && rm -f /var/lib/dbus/machine-id && ln -s /etc/machine-id /var/lib/dbus/machine-id
