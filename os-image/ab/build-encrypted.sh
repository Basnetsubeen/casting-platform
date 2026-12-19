#!/usr/bin/env bash
# New encrypted appliances only. Do not replace an installed state partition.
set -euo pipefail
umask 077
if [[ $# != 7 ]]; then
  echo 'Usage: build-encrypted.sh LIVE.img TRUST.pem VERSION PLATFORM.env AUTHORIZED_KEYS RECOVERY.scrypt NEW_DIRECTORY' >&2
  exit 2
fi
here=$(cd "$(dirname "$0")" && pwd)
export CASTING_STATE_MODE=luks2
: "${CASTING_STATE_KEY_FILE:?Provide the unique, escrowed volume key in a protected tmpfs file}"
: "${CASTING_RELEASE_PQ_PIN:?Provide the release ML-DSA public key}"
key=$CASTING_STATE_KEY_FILE
[[ $EUID == 0 && -f "$key" && ! -L "$key" && $(stat -c %u:%a:%s "$key") == 0:600:64 &&
   $(stat -f -c %T "$key") == tmpfs && -s "$CASTING_RELEASE_PQ_PIN" ]]
LC_ALL=C grep -Eq '^[0-9a-f]{64}$' "$key"
# Keep only the small commissioning files in tmpfs. OS extraction and factory
# assembly need several GiB and use the builder's private work area instead.
[[ $(stat -f -c %T /run) == tmpfs ]]
mkdir -m 0700 -- "$7"
out=$(cd "$7" && pwd -P)
bash "$here/build-root.sh" "$1" "$2" "$3" "$out/root.ext4"
debugfs -R 'cat /etc/rauc/system.conf' "$out/root.ext4" 2>/dev/null |
  grep -x 'compatible=casting-gateway-amd64-luks2-v1-pq1' >/dev/null
TMPDIR=/run bash "$here/state-image.sh" "$4" "$5" "$out/state.luks" "$6"
cryptsetup open --test-passphrase --type luks2 --key-file "$key" "$out/state.luks"
bash "$here/factory-image.sh" "$out/root.ext4" "$out/state.luks" "$out/factory.img"
echo "Encrypted factory disk created. Commission this disk on one appliance only."
