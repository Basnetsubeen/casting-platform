#!/bin/bash
# Run only in the disposable Debian router fixture. Load virtio before switching root.
set -eu
[ -f /.dockerenv ] && [ -d /out ] || { echo 'Use the isolated router fixture container'; exit 1; }
printf '%s\n' virtio_pci virtio_blk virtio_console >> /etc/initramfs-tools/modules
sed -i '/^exec run-init /s+/dev/console+/dev/hvc0+g' /usr/share/initramfs-tools/init
cat > /etc/initramfs-tools/scripts/init-bottom/serial <<'SERIAL'
#!/bin/sh
case "$1" in prereqs) exit 0;; esac
sed -i -e 's|^StandardOutput=.*|StandardOutput=tty|' -e 's|^StandardError=.*|StandardError=inherit\nTTYPath=/dev/hvc0|' /root/etc/systemd/system/probe.service
echo 'Lab boot' >/dev/hvc0
SERIAL
chmod +x /etc/initramfs-tools/scripts/init-bottom/serial
mkinitramfs -o /out/initrd-apple "$(ls /lib/modules)"
