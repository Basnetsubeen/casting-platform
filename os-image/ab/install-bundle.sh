#!/bin/sh
set -eu
if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
  echo 'Usage: casting-install-update RELEASE.raucb' >&2
  exit 2
fi
bundle=$(realpath "$1")
mountpoint -q /boot/efi
mountpoint -q /srv/casting
test -f /run/casting-slot-confirmed
slot=
for argument in $(cat /proc/cmdline); do
  case "$argument" in rauc.slot=A|rauc.slot=B) slot=${argument#rauc.slot=} ;; esac
done
if [ -z "$slot" ]; then
  echo 'This appliance is not running from the A/B profile.' >&2
  exit 1
fi
exec 9>/run/casting-install-update.lock
flock -n 9
state=$(grub-editenv /boot/efi/EFI/BOOT/grubenv list)
if ! printf '%s\n' "$state" | grep -qx "${slot}_OK=1" ||
   ! printf '%s\n' "$state" | grep -qx "${slot}_TRY=0"; then
  echo 'The current slot must pass its health checks before it can become the fallback.' >&2
  exit 1
fi
if printf '%s\n' "$state" | grep -qx "ORDER=$slot [AB]"; then :; else
  echo "Another update is already staged." >&2
  exit 1
fi
info=$(rauc --keyring /etc/rauc/keyring.pem info --output-format=shell "$bundle")
version=$(printf '%s\n' "$info" | sed -n "s/^RAUC_MF_VERSION='\\([0-9.]*\\)'$/\\1/p")
printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'
if ! dpkg --compare-versions "$version" gt "$(cat /etc/casting-release)"; then
  echo "Refusing stale or same-version release" >&2
  exit 1
fi
rauc install "$bundle"
# A new image in the inactive slot must earn its own confirmation.
if grep -qw casting.resilient=1 /proc/cmdline; then
  case "$slot" in A) target=B ;; B) target=A ;; esac
  grub-editenv /boot/efi/EFI/BOOT/grubenv unset "confirmed_$target"
  sync -f /boot/efi
fi
echo 'Update staged. Reboot during the maintenance window to validate the new slot.'
