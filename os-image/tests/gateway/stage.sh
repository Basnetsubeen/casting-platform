#!/bin/bash
# Run inside the disposable image. Only /out is shared with the host.
set -euo pipefail
test -d /out && test -d /lab || exit 1
root=$(mktemp -d)
tar --one-file-system --exclude=./proc --exclude=./sys --exclude=./dev --exclude=./run --exclude=./tmp --exclude=./out --exclude=./.dockerenv -C / -cf - . | tar -C "$root" -xf -
mkdir -p "$root"/{proc,sys,dev,run,tmp,etc/network-config-service}
chmod 1777 "$root/tmp"
: > "$root/etc/machine-id"
mkdir -p "$root/lab"
cp /lab/*.sh "$root/lab/"
if [[ -d /mapping ]]; then
  install -Dm755 /mapping/usr/local/sbin/hotelgw-port-name "$root/usr/local/sbin/hotelgw-port-name"
  install -Dm644 /mapping/etc/udev/rules.d/70-hotelgw-ports.rules "$root/etc/udev/rules.d/70-hotelgw-ports.rules"
fi
units="$root/etc/systemd/system"
mkdir -p "$units"/{multi-user.target.wants,systemd-networkd.service.d}
for svc in network-config-service portal-service; do
  cp "/opt/$svc/deploy/$svc.service" "$units/"
done
cat > "$units/lab-links.service" <<'EOF'
[Unit]
Description=Isolated appliance and client ports
DefaultDependencies=no
After=systemd-udevd.service local-fs.target
Before=systemd-networkd.service network-config-service.service

[Service]
Type=oneshot
ExecStart=/bin/bash /lab/links.sh
RemainAfterExit=yes
StandardOutput=journal+console
StandardError=journal+console
EOF
cat > "$units/systemd-networkd.service.d/lab.conf" <<'EOF'
[Unit]
Requires=lab-links.service
After=lab-links.service
EOF
cat > "$units/lab-check.service" <<'EOF'
[Unit]
Description=Gateway integration tests
After=network-config-service.service portal-service.service
Requires=lab-links.service

[Service]
Type=oneshot
ExecStart=/bin/bash /lab/run-guest.sh
StandardOutput=journal+console
StandardError=journal+console
ExecStopPost=/usr/bin/systemctl --no-block poweroff
TimeoutStartSec=480

[Install]
WantedBy=multi-user.target
EOF
cp /opt/portal-service/deploy/portal-block.service "$units/"
systemctl --root="$root" enable portal-block network-config-service portal-service systemd-networkd lab-check
systemctl --root="$root" mask systemd-networkd-wait-online.service
# dnsmasq is configured and started by the portal.
systemctl --root="$root" disable dnsmasq
kernel=$(ls -1 /boot/vmlinuz-* |sort -V |tail -1)
cp "$kernel" /out/kernel
cp "/boot/initrd.img-${kernel#/boot/vmlinuz-}" /out/initrd
truncate -s 2900M /out/root.ext4
mkfs.ext4 -q -F -d "$root" /out/root.ext4
