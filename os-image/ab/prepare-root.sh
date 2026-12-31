#!/usr/bin/env bash
set -euo pipefail
if [[ $# != 5 ]]; then
  echo 'Usage: prepare-root.sh STAGING_ROOT KERNEL INITRAMFS TRUST.pem VERSION' >&2
  exit 2
fi
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$1" && pwd -P)
[[ $root != / && -f $root/opt/casting-platform/docker-compose.yml && -x $root/usr/bin/rauc ]]
[[ -f $2 && -f $3 && -f $4 ]]
if [[ ! -f $root/lib/systemd/system/rauc.service ||
      ! -f $root/usr/share/dbus-1/system-services/de.pengutronix.rauc.service ]]; then
  echo 'Install the Debian rauc-service package in the staging root before preparing the A/B image.' >&2
  exit 1
fi
if [[ ! -s "$root/usr/local/sbin/casting-monitor" ||
      ! -L "$root/etc/systemd/system/timers.target.wants/casting-monitor.timer" ]] ||
   ! grep -qF 'CASTING_MONITOR_REQUIRED: "1"' "$root/opt/casting-platform/docker-compose.yml" ||
   ! grep -qF -- '- /var/lib/casting-monitor:/run/casting-monitor:ro' "$root/opt/casting-platform/docker-compose.yml"; then
  echo 'Rebuild the live image with appliance monitoring enabled before packaging a slot.' >&2
  exit 1
fi
# An unanchored export exclusion for /proc or /sys also strips policy includes.
if [[ -e "$root/etc/apparmor.d/tunables/global" ]]; then
  for name in proc sys; do
    if [[ ! -s "$root/etc/apparmor.d/tunables/$name" ]]; then
      echo "Incomplete AppArmor policy in staging root: missing tunables/$name" >&2
      exit 1
    fi
  done
fi
python3 "$here/iptv_payload.py" check "$root"
for tool in ffmpeg ffprobe certbot openssl; do
  if [[ ! -x "$root/usr/bin/$tool" ]]; then
    echo "Missing IPTV runtime dependency $tool" >&2
    exit 1
  fi
done
for file in "$root/opt/casting-platform/.env" "$root/root/.ssh/authorized_keys"; do
  if [[ -e $file || -L $file ]]; then
    echo "Remove the commissioning file from the staging root before packaging: $file" >&2
    exit 1
  fi
done
# An exported Debian root can carry a build-container marker. It causes
# systemd to skip services conditioned on a real machine or VM.
if [[ -e "$root/.dockerenv" || -L "$root/.dockerenv" ]]; then
  [[ -f "$root/.dockerenv" && ! -L "$root/.dockerenv" && ! -s "$root/.dockerenv" ]]
  unlink "$root/.dockerenv"
fi
install -d "$root/etc/rauc" "$root/boot/efi" "$root/root/.ssh" "$root/usr/local/sbin" \
  "$root/etc/systemd/system/multi-user.target.wants" "$root/etc/systemd/system/rauc.service.d" "$root/var/lib/rauc"
install -m 0644 "$here/system.conf" "$root/etc/rauc/system.conf"
install -m 0644 "$4" "$root/etc/rauc/keyring.pem"
install -m 0644 "$2" "$root/boot/casting-vmlinuz"
install -m 0644 "$3" "$root/boot/casting-initrd"
install -m 0755 "$here/casting-boot-health" "$root/usr/local/sbin/casting-boot-health"
install -m 0755 "$here/install-bundle.sh" "$root/usr/local/sbin/casting-install-update"
install -m 0644 "$here/rauc-state-mounts.conf" "$root/etc/systemd/system/rauc.service.d/casting-state-mounts.conf"
for unit in containerd docker casting-backup-health; do
  install -D -m 0644 "$here/$unit-startup.conf" "$root/etc/systemd/system/$unit.service.d/casting-startup.conf"
done
bash "$here/../workloads/stage.sh" "$root"
# The tunnel is opt-in. Credentials stay on the persistent commissioning volume.
install -D -m 0755 "$here/../ha/ha-ready" "$root/usr/local/sbin/ha-ready"
install -D -m 0755 "$here/../support/casting-support" "$root/usr/local/sbin/casting-support"
install -m 0755 "$here/../support/rotate_tls.py" "$root/usr/local/sbin/casting-renew"
install -m 0644 "$here/../support"/casting-renew.{timer,service} "$root/etc/systemd/system/"
install -d "$root/etc/systemd/system/timers.target.wants"
ln -sfn ../casting-renew.timer "$root/etc/systemd/system/timers.target.wants/casting-renew.timer"
for unit in casting-support casting-support-gui; do
  install -m 0644 "$here/../support/$unit.service" "$root/etc/systemd/system/$unit.service"
  ln -sfn "../$unit.service" "$root/etc/systemd/system/multi-user.target.wants/$unit.service"
done
ln -s /srv/casting/commission/platform.env "$root/opt/casting-platform/.env"
ln -s /srv/casting/commission/authorized_keys "$root/root/.ssh/authorized_keys"
cat > "$root/etc/fstab" <<'EOF'
LABEL=HGW-ESP             /boot/efi vfat umask=0077 0 2
PARTLABEL=casting-state   /srv/casting  ext4 defaults    0 2
EOF
case "${CASTING_STATE_MODE:-plain}" in
  plain) ;;
  luks2)
    [[ -x "$root/usr/bin/systemd-cryptenroll" && -x "$root/lib/systemd/systemd-cryptsetup" ]]
    [[ -s "$root/usr/lib/x86_64-linux-gnu/cryptsetup/libcryptsetup-token-systemd-tpm2.so" &&
       -x "$root/usr/sbin/cryptsetup" && -e "$root/usr/lib/x86_64-linux-gnu/libtss2-tcti-device.so.0" ]]
    install -m 0755 "$here/enroll-state-tpm" "$root/usr/local/sbin/casting-enroll-state-tpm"
    install -m 0755 "$here/unlock-state" "$root/usr/local/sbin/casting-unlock-state"
    unit="$root/etc/systemd/system/systemd-cryptsetup@casting\x2dstate.service.d"
    install -d "$unit"
    printf '%s\n' '[Service]' 'ExecStart=' 'ExecStart=/usr/local/sbin/casting-unlock-state casting-state' > "$unit/paired.conf"
    echo 'casting-state /dev/disk/by-partlabel/casting-state none luks,noauto,tpm2-device=auto' >> "$root/etc/crypttab"
    sed -i 's|^PARTLABEL=casting-state |/dev/mapper/casting-state |' "$root/etc/fstab"
    sed -i 's/^compatible=casting-gateway-amd64-ab-v1$/compatible=casting-gateway-amd64-luks2-v1/' "$root/etc/rauc/system.conf"
    ;;
  *) exit 2 ;;
esac
if [[ -n ${CASTING_RELEASE_PQ_PIN:-} ]]; then
  [[ -x "$root/usr/local/bin/node" ]]
  node "$here/release-signature.mjs" pin "$CASTING_RELEASE_PQ_PIN"
  install -m 0644 "$CASTING_RELEASE_PQ_PIN" "$root/etc/rauc/release-pq.pem"
  install -m 0644 "$here/release-signature.mjs" "$root/usr/local/sbin/release-signature.mjs"
  sed -i '/^compatible=/s/$/-pq1/' "$root/etc/rauc/system.conf"
fi
[[ $5 =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
echo "$5" > "$root/etc/casting-release"
"$here/recovery/install.sh" "$root"
# All appliance-owned mutable state lives outside the replaceable system slots.
mkdir -p "$root/srv/casting" "$root/etc/network-config-service"
for name in docker device-manager pms-service portal-service casting-backup casting-backup-status; do
  mkdir -p "$root/var/lib/$name"
  echo "/srv/casting/$name /var/lib/$name none bind,x-systemd.requires-mounts-for=/srv/casting 0 0" >> "$root/etc/fstab"
done
echo '/srv/casting/network /etc/network-config-service none bind,x-systemd.requires-mounts-for=/srv/casting 0 0' >> "$root/etc/fstab"
# Create the directory even on upgrades from a state image predating monitoring.
# Keep the webhook credential outside the directory mounted in the backend.
install -d "$root/etc/tmpfiles.d" "$root/etc/systemd/system/casting-monitor.service.d"
printf 'd /srv/casting/casting-monitor 0755 root root -\n' > "$root/etc/tmpfiles.d/casting-monitor.conf"
ln -sT /srv/casting/casting-monitor "$root/var/lib/casting-monitor"
ln -sT /srv/casting/commission/monitor-webhook.json "$root/etc/casting-monitor-webhook.json"
ln -sT /srv/casting/commission/monitor.pause "$root/etc/casting-monitor.pause"
cat > "$root/etc/systemd/system/casting-monitor.service.d/state.conf" <<'EOF'
[Unit]
RequiresMountsFor=/srv/casting
After=systemd-tmpfiles-setup.service

[Service]
StateDirectory=
ReadWritePaths=/srv/casting/casting-monitor
EOF
# Security, device, headend, guest test, spare device and update settings follow the same pattern, because older state images have no folder for them.
for name in security-service device-status headend-service hotel-guest-check hotel-pair hotel-update; do
printf 'd /srv/casting/%s 0755 root root -\n' "$name" > "$root/etc/tmpfiles.d/$name.conf"
ln -sT "/srv/casting/$name" "$root/var/lib/$name"
install -d "$root/etc/systemd/system/$name.service.d"
cat > "$root/etc/systemd/system/$name.service.d/state.conf" <<EOF
[Unit]
RequiresMountsFor=/srv/casting
After=systemd-tmpfiles-setup.service

[Service]
StateDirectory=
ReadWritePaths=/srv/casting/$name
EOF
done
# The reset above replaces each service's private state path. Security also
# shares guest DNS records with the portal, outside its private state.
printf 'StateDirectory=guest-names\n' >> "$root/etc/systemd/system/security-service.service.d/state.conf"
case "${CASTING_SSH_KEX:-default}" in
  default) ;;
  hybrid)
    # Put this first. sshd keeps the first KexAlgorithms directive it reads.
    conf="$root/etc/ssh/sshd_config"
    [[ -f $conf && ! -L $conf ]]
    install -m 0644 "$here/ssh-hybrid.conf" "$root/etc/ssh/casting-hybrid.conf"
    sed -i '1iInclude /etc/ssh/casting-hybrid.conf' "$conf"
    ;;
  *) echo "Invalid CASTING_SSH_KEX" >&2; exit 2 ;;
esac
for type in rsa ecdsa ed25519; do
  for suffix in "" .pub; do
    key="ssh_host_${type}_key${suffix}"
    ln -s "/srv/casting/identity/etc/ssh/$key" "$root/etc/ssh/$key"
  done
done
sed -i 's|/usr/bin/ssh-keygen -A$|/usr/bin/ssh-keygen -A -f /srv/casting/identity|' "$root/etc/systemd/system/ssh-host-keys.service"
ln -sfn /run/systemd/resolve/stub-resolv.conf "$root/etc/resolv.conf"
echo casting-appliance > "$root/etc/hostname"
for unit in live-tools live-config grow-persistence lock-down-live-console; do
  rm -f "$root/etc/systemd/system/multi-user.target.wants/$unit.service"
  ln -sfn /dev/null "$root/etc/systemd/system/$unit.service"
done
mkdir -p "$root/etc/systemd/system-generators"
ln -s /dev/null "$root/etc/systemd/system-generators/live-config-getty-generator"
printf 'loop\ndm_verity\n' > "$root/etc/modules-load.d/casting-ab.conf"
