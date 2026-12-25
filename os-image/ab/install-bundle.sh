#!/bin/sh
set -eu
# The second argument is the release somebody expects, so a wrong file at the right address is refused.
if [ "$#" -lt 1 ] || [ "$#" -gt 2 ] || [ ! -f "$1" ]; then
  echo 'Usage: casting-install-update RELEASE.raucb [VERSION]' >&2
  exit 2
fi
expected=${2:-}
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
# Verify a private copy, then pass those exact bytes to both RAUC commands.
# An untrusted source volume must not be able to swap the release during install.
if grep -q '^compatible=.*-pq1$' /etc/rauc/system.conf; then
  umask 077
  private=$(mktemp -d /srv/casting/rauc/verified.XXXXXXXX)
  trap 'rm -f "$private/update.raucb" "$private/update.mldsa"; rmdir "$private"' EXIT
  test -f "$bundle.mldsa"
  test "$(stat -Lc %s "$bundle.mldsa")" = 3309
  size=$(stat -Lc %s "$bundle")
  test "$size" -gt 0 && test "$size" -le 7516192768
  free=$(df -B1 --output=avail "$private" | tail -1)
  test "$free" -gt "$((size+1073741824))"
  head -c 3310 "$bundle.mldsa" > "$private/update.mldsa"
  head -c "$size" "$bundle" > "$private/update.raucb"
  bundle=$private/update.raucb
  /usr/local/bin/node /usr/local/sbin/release-signature.mjs verify /etc/rauc/release-pq.pem "$bundle" "$private/update.mldsa"
elif test -e /etc/rauc/release-pq.pem || test -e "$bundle.mldsa"; then
  echo 'Inconsistent release policy. Check the installed root and update profile.' >&2
  exit 1
fi
info=$(rauc --keyring /etc/rauc/keyring.pem info --output-format=shell "$bundle")
version=$(printf '%s\n' "$info" | sed -n "s/^RAUC_MF_VERSION='\\([0-9.]*\\)'$/\\1/p")
printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'
if [ -n "$expected" ] && [ "$version" != "$expected" ]; then
  echo "The file holds release $version, not $expected" >&2
  exit 1
fi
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
