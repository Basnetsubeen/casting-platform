#!/usr/bin/env bash
set -euo pipefail
if [[ $# != 6 ]]; then
  echo 'Usage: sign-bundle.sh ROOTFS.ext4 VERSION SIGNER.pem SIGNER.key TRUST.pem OUTPUT.raucb' >&2
  exit 2
fi
rootfs=$1 version=$2 cert=$3 key=$4 trust=$5 output=$6
[[ -f $rootfs && -f $cert && -f $key && -f $trust && $output == *.raucb && ! -e $output ]]
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
command -v rauc >/dev/null
command -v mksquashfs >/dev/null
# Bind the signed version to the OS version used for the next upgrade decision.
[[ $(debugfs -R 'cat /etc/casting-release' "$rootfs" 2>/dev/null) == "$version" ]]
[[ $(stat -c %s "$rootfs") == 6442450944 ]]
[[ $(blkid -p -s TYPE -o value "$rootfs") == ext4 ]]
stage=$(mktemp -d)
temporary=$(mktemp "${output}.tmp.XXXXXXXX")
trap 'rm -rf "$stage"; rm -f "$temporary" "$temporary.mldsa"' EXIT
rm "$temporary" # RAUC creates the bundle itself and rejects an existing target.
cp --sparse=always -- "$rootfs" "$stage/rootfs.ext4"
compat=$(debugfs -R 'cat /etc/rauc/system.conf' "$rootfs" 2>/dev/null | sed -n 's/^compatible=//p')
[[ $compat =~ ^casting-gateway-amd64-(ab|luks2)-v1(-pq1)?$ ]]
if [[ $compat == *-pq1 ]]; then
  : "${CASTING_RELEASE_PQ_KEY:?Provide an offline ML-DSA-65 release key}"
  [[ ! -e "$output.mldsa" && ! -L "$output.mldsa" ]]
elif [[ -n ${CASTING_RELEASE_PQ_KEY:-} ]]; then
  echo 'Refusing a non-hybrid root for a hybrid signing request.' >&2
  exit 1
fi
cat > "$stage/manifest.raucm" <<EOF
[update]
compatible=$compat
version=$version

[bundle]
format=verity

[image.rootfs]
filename=rootfs.ext4
EOF
rauc --mksquashfs-args="-comp zstd -Xcompression-level 1 -processors 2 -mem 128M" --cert "$cert" --key "$key" bundle "$stage" "$temporary"
rauc --keyring "$trust" info "$temporary"
# Publish the verified result without overwriting another release writer's artifact.
if [[ $compat == *-pq1 ]]; then
  helper=$(dirname "$0")/release-signature.mjs
  debugfs -R 'cat /etc/rauc/release-pq.pem' "$rootfs" > "$stage/public.pem" 2>/dev/null
  node "$helper" sign "$CASTING_RELEASE_PQ_KEY" "$temporary" "$temporary.mldsa"
  node "$helper" verify "$stage/public.pem" "$temporary" "$temporary.mldsa"
  ln -T -- "$temporary.mldsa" "$output.mldsa"
fi
ln -T -- "$temporary" "$output"
