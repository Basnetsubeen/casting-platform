set -eu
root=$(mktemp -d)
tar --one-file-system --exclude=./proc --exclude=./sys --exclude=./dev --exclude=./run --exclude=./tmp --exclude=./out --exclude=./.dockerenv -C / -cf - . | tar -C "$root" -xf -
mkdir -p "$root"/{proc,sys,dev,run,tmp}
chmod 1777 "$root/tmp"
: > "$root/etc/machine-id"
systemctl --root="$root" disable frr
cat >"$root/etc/systemd/system/probe.service" <<'UNIT'
[Unit]
After=systemd-udev-settle.service
Wants=systemd-udev-settle.service
[Service]
Type=oneshot
ExecStart=/bin/bash -ec "mkdir /lab && cd /lab && tar xf /dev/vdb && bash start.sh"
ExecStopPost=/bin/systemctl --no-block poweroff
StandardOutput=journal+console
StandardError=journal+console
TimeoutStartSec=490
[Install]
WantedBy=multi-user.target
UNIT
systemctl --root="$root" enable probe
cp /boot/vmlinuz-* /out/kernel
cp /boot/initrd.img-* /out/initrd
truncate -s 2200M /out/root.ext4
mkfs.ext4 -q -F -d "$root" /out/root.ext4
