#!/usr/bin/env bash
# Build a full slot from the application's Debian live-build output on a matching Linux builder.
set -euo pipefail
umask 077
if [[ $# != 4 ]]; then
  echo 'Usage: build-root.sh LIVE.img TRUST.pem VERSION NEW.ext4' >&2
  exit 2
fi
here=$(cd "$(dirname "$0")" && pwd)
[[ -f "$1" && -f "$2" && "$4" = *.ext4 && ! -e "$4" && ! -L "$4" && $EUID = 0 ]]
[[ $(dpkg --print-architecture) == amd64 ]]
work=$(mktemp -d)
out=$(mktemp "$4.tmp.XXXXXXXX")
trap 'rm -rf "$work"; rm -f "$out"' EXIT
for file in vmlinuz initrd.img filesystem.squashfs; do
  mcopy -i "$1@@1048576" "::live/$file" "$work/$file"
done
root=$work/root
unsquashfs -no-progress -d "$root" -excludes "$work/filesystem.squashfs" \
  'dev/*' root/.ssh opt/casting-platform/.env
bash "$here/prepare-root.sh" "$root" "$work/vmlinuz" "$work/initrd.img" "$2" "$3"
truncate -s 6G "$out"
mkfs.ext4 -q -F -m 1 -L casting-os -d "$root" "$out"
e2fsck -fn "$out"
ln -- "$out" "$4"
