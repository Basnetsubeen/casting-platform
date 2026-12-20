#!/usr/bin/env bash
# For new appliances only. Never replace the state partition during updates.
set -euo pipefail
umask 077
if [[ $# != 3 && $# != 4 ]]; then
  echo 'Usage: state-image.sh PLATFORM.env AUTHORIZED_KEYS NEW_STATE.ext4|NEW_STATE.luks [RECOVERY.scrypt]' >&2
  exit 2
fi
if [[ -f "$1" ]] && grep -Eq 'FLEET_((RECOVERY|LICENSE)_MLDSA_PRIVATE_KEY|RECOVERY_(PRIVATE_KEY|ADMIN_ID)|ADMIN_TOTP|REVIEWER_(ID|TOTP))' "$1"; then
  echo 'Fleet recovery authority belongs on the fleet server only.' >&2
  exit 1
fi
[[ $EUID = 0 && -s "$1" && -s "$2" && ( "$3" = *.ext4 || "$3" = *.luks ) && ! -e "$3" && ! -L "$3" ]]
if [[ $3 = *.luks ]]; then
  key=${CASTING_STATE_KEY_FILE:?Provide a unique offline recovery key}
  [[ ! -L $key && -f $key && $(stat -c %u:%a "$key") = 0:600 &&
     $(stat -c %s "$key") = 64 && $(stat -f -c %T "${TMPDIR:-/tmp}") = tmpfs ]]
  LC_ALL=C grep -Eq '^[0-9a-f]{64}$' "$key"
elif [[ -n ${CASTING_SITE_RECORD:-} || -n ${CASTING_STATE_KEY_FILE:-} || ${CASTING_STATE_MODE:-plain} != plain ]]; then
  echo 'Refusing plaintext output with encryption configured.' >&2
  exit 1
fi
root=$(mktemp -d)
out=$(mktemp "$3.tmp.XXXXXXXX")
mapped=
cleanup() {
  if [[ -n $mapped ]]; then cryptsetup close "$mapped"; fi
  rm -rf "$root"
  rm -f "$out"
}
trap cleanup EXIT
bash "$(dirname "$0")/stage-state.sh" "$root" "$@"
truncate -s 16G "$out"
target=$out
if [[ $3 = *.luks ]]; then
  cryptsetup luksFormat --type luks2 --cipher aes-xts-plain64 --key-size 512 --batch-mode --pbkdf argon2id --pbkdf-memory 65536 \
    --pbkdf-force-iterations 4 --pbkdf-parallel 1 --key-file "$key" "$out"
  name=casting-build-$$
  cryptsetup open --key-file "$key" "$out" "$name"
  mapped=$name
  target=/dev/mapper/$name
fi
mkfs.ext4 -q -F -m 1 -L casting-state -d "$root" "$target"
e2fsck -fn "$target"
if [[ -n $mapped ]]; then
  cryptsetup close "$mapped"
  mapped=
fi
ln -- "$out" "$3"
