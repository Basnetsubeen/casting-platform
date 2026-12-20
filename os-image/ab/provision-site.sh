#!/usr/bin/env bash
# Prepare one factory installation on a trusted, isolated Linux builder.
set -euo pipefail
umask 077
if [[ $EUID != 0 || $# != 7 ]]; then
  echo 'Usage: provision-site.sh SITE DEVICE PUBLIC_INPUTS INVENTORY ROOT.ext4 RELEASE.raucb NEW_DIRECTORY' >&2
  exit 2
fi
here=$(cd "$(dirname "$0")" && pwd)
site=$1 device=$2 inputs=$3 inventory=$4 root=$5 bundle=$6 output=$7
[[ -s $root && -f $root && ! -L $root && ! -e $output && ! -L $output ]]
[[ $(stat -f -c %T /run) == tmpfs ]]
mkdir -m 0700 -- "$output"
work=$(mktemp -d /run/aurora.XXXXXXXX)
stage=
trap 'rm -rf -- "$work" "$stage"' EXIT
stage=$(mktemp -d "$output/.staging.XXXXXXXX")
cp --sparse=always --reflink=auto -- "$root" "$stage/root.ext4"
root="$stage/root.ext4"
bash "$here/verify-root.sh" "$root" "$bundle" "$inputs"
python3 "$here/issue-site.py" "$site" "$device" "$work" "$inventory" "$inputs"
export CASTING_STATE_MODE=luks2 CASTING_STATE_KEY_FILE="$work/offline.key"
export CASTING_SITE_RECORD="$work/site.json" CASTING_CONSOLE_CERT_DIR="$work/console"
TMPDIR=/run bash "$here/state-image.sh" "$work/platform.env" "$work/authorized_keys" "$stage/state.luks" "$work/recovery.scrypt"
cryptsetup open --test-passphrase --type luks2 --key-file "$CASTING_STATE_KEY_FILE" "$stage/state.luks"
bash "$here/factory-image.sh" "$root" "$stage/state.luks" "$stage/factory.img"
cp "$work/site.json" "$stage/site.json"
cryptsetup luksUUID "$stage/state.luks" > "$stage/luks.uuid"
(cd "$stage" && sha256sum factory.img site.json luks.uuid > SHA256SUMS)
# Receipt published last. Any earlier error keeps the device reservation.
for name in site.json luks.uuid factory.img SHA256SUMS; do
  ln -T "$stage/$name" "$output/$name"
done
install -m 0600 "$stage/luks.uuid" "$inventory/$device/luks.uuid"
ln_record="$inventory/$device/complete.sha256"
( set -o noclobber; cat "$stage/SHA256SUMS" > "$ln_record" )
echo "Factory image complete. Verify escrow and check the receipt before installation."
