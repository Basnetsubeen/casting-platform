#!/usr/bin/env bash
# Inputs are a pristine tar export from the Debian recipe and --release-stage.
# Run inside a disposable amd64 Linux builder, without access to site secrets.
set -euo pipefail
[[ $EUID == 0 && $# == 5 ]] || { echo 'Usage: build-staged-root.sh DEBIAN.tar TRUST.pem MLDSA.pem VERSION NEW.ext4' >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
cfg=$here/../live-build-config/config
stage=$cfg/includes.chroot
[[ $(dpkg --print-architecture) == amd64 && -f $1 && -s $2 && -s $3 && $5 == *.ext4 && ! -e $5 && ! -L $5 ]]
[[ $(find "$stage/opt/casting-platform/images" -name '*.tar.id' |wc -l) == 9 ]]
for name in root/.ssh/authorized_keys opt/casting-platform/.env srv/casting/commission; do
  [[ ! -e "$stage/$name" && ! -L "$stage/$name" ]] || exit 1
done
umask 022
r=$(mktemp -d)
slot=$(mktemp "$5.tmp.XXXXXXXX")
trap 'rm -rf "$r"; rm -f "$slot"' EXIT
tar --numeric-owner --anchored --exclude=dev --exclude=proc --exclude=sys -xf "$1" -C "$r"
mkdir -p "$r"/{dev,proc,sys}
[[ -s $r/etc/debian_version && ! -s $r/etc/machine-id && ! -e $r/etc/casting-release && ! -e $r/srv/casting ]]
! compgen -G "$r/etc/ssh/ssh_host_*" >/dev/null || exit 1
# Shared build mounts may update a directory timestamp just by listing it.
# Keep pipefail so any source modification aborts before hooks or signing.
if [[ ${AURORA_SHARED_STAGE:-0} == 1 ]]; then
  python3 "$here/snapshot-stage.py" "$stage"
else
  tar -C "$stage" --exclude=.DS_Store --exclude='._*' -cf - .
fi | tar --no-same-owner --no-same-permissions -C "$r" -xf -
chmod 0755 "$r" "$r"/{etc,usr,opt,usr/local,usr/local/bin,usr/local/sbin}
chmod 1777 "$r/tmp" "$r/var/tmp"
touch "$r/dev/null"
export SYSTEMD_OFFLINE=1 DEBIAN_FRONTEND=noninteractive
for hook in "$cfg"/hooks/live/*.hook.chroot; do
  if [[ $hook == *0014-single-network-owner* ]]; then
    # No package downloads during assembly.
    if { chroot "$r" dpkg-query -W -f='${Status}\n' ifupdown isc-dhcp-client isc-dhcp-common 2>/dev/null || true; } | grep -Fx 'install ok installed'; then exit 1; fi
    chroot "$r" systemctl enable systemd-resolved
  else
    chroot "$r" /bin/sh -e < "$hook"
  fi
done
chroot "$r" /bin/bash -ec 'systemctl enable docker.service containerd.service; test -z "$(dpkg --audit)"; apt-get --no-download check'
printf '127.0.0.1 localhost\n127.0.1.1 casting-appliance\n::1 localhost ip6-localhost ip6-loopback\n' > "$r/etc/hosts"
export PATH="$r/usr/local/bin:$PATH"
CASTING_STATE_MODE=luks2 CASTING_SSH_KEX=hybrid CASTING_RELEASE_PQ_PIN="$3" bash "$here/prepare-root.sh" "$r" "$r"/boot/vmlinuz-* "$r"/boot/initrd.img-* "$2" "$4"
chroot "$r" systemd-analyze verify boot-healthy.service casting-platform.service casting-monitor.service
grep -qx 'compatible=casting-gateway-amd64-luks2-v1-pq1' "$r/etc/rauc/system.conf"
test -L "$r/opt/casting-platform/.env"
test -L "$r/root/.ssh/authorized_keys"
unlink "$r/dev/null"
truncate -s 6G "$slot"
mkfs.ext4 -q -F -m 1 -L casting-os -d "$r" "$slot"
e2fsck -fn "$slot"
ln -- "$slot" "$5"
