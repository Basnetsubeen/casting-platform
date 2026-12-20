#!/usr/bin/env bash
# Run against a private snapshot and separately authenticated public pins.
set -euo pipefail
[[ $# == 3 ]] || { echo 'Usage: verify-root.sh ROOT.ext4 RELEASE.raucb PUBLIC_INPUTS' >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
root=$1 bundle=$2 inputs=$3
for f in "$root" "$bundle" "$bundle.mldsa" "$inputs/trust.pem" "$inputs/pq.pem"; do
  [[ -f $f && ! -L $f && -s $f ]]
done
[[ $(stat -c %s "$root") == 6442450944 ]]
node "$here/release-signature.mjs" verify "$inputs/pq.pem" "$bundle" "$bundle.mldsa"
info=$(rauc --keyring "$inputs/trust.pem" info --output-format=shell "$bundle")
compat=casting-gateway-amd64-luks2-v1-pq1
# Treat manifest fields as data. Never source or eval the shell-format output.
for field in "RAUC_MF_COMPATIBLE='$compat'" RAUC_MF_IMAGES=1 "RAUC_IMAGE_CLASS_0='rootfs'" \
    "RAUC_IMAGE_NAME_0='rootfs.ext4'" RAUC_IMAGE_SIZE_0=6442450944; do
  grep -Fxq "$field" <<<"$info"
done
hash=$(sha256sum < "$root")
grep -Fxq "RAUC_IMAGE_DIGEST_0='${hash%% *}'" <<<"$info" || { echo 'Root digest mismatch' >&2; exit 1; }
version=$(debugfs -R 'cat /etc/casting-release' "$root" 2>/dev/null)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
grep -Fxq "RAUC_MF_VERSION='$version'" <<<"$info"
debugfs -R 'cat /etc/rauc/system.conf' "$root" 2>/dev/null | grep -Fx "compatible=$compat" >/dev/null
debugfs -R 'cat /etc/rauc/keyring.pem' "$root" 2>/dev/null | cmp - "$inputs/trust.pem"
debugfs -R 'cat /etc/rauc/release-pq.pem' "$root" 2>/dev/null | cmp - "$inputs/pq.pem"
echo "Verified signed encrypted profile $version"
