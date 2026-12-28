#!/bin/bash
# macOS ARM64. Arguments are the prepared Debian routing fixture directory,
# an ARM64 conntrack tools directory, an unused run directory, guests and UDP flows/guest.
set -euo pipefail
base=$1 tools=$2 out=$3
mkdir -m 700 "$out"
for file in root.ext4 kernel initrd-apple; do ln -s "$base/$file" "$out/$file"; done
cd "$(dirname "$0")"
stage=$(mktemp -d "$out/inputs-XXXXXXXX")
cp "$tools"/{conntrack,*.so.*} "$stage"
cp start.sh gateway.py load.py ../../live-build-config/config/includes.chroot/usr/local/sbin/{hotel-pair,casting-backup} "$stage/"
../../../network-config-service/node_modules/.bin/esbuild apps.mjs --platform=node --bundle --format=cjs --outfile="$stage/apps.cjs"
ffmpeg -loglevel error -f lavfi -i testsrc2=size=256x144:rate=25 -f lavfi -i anullsrc=r=48000:cl=stereo -t 1 -c:v mpeg2video -b:v 600k -maxrate 700k -bufsize 300k -c:a mp2 -b:a 96k -f mpegts "$stage/program.ts"
umask 077
case "${6:-single}" in
  single) ;;
  dual) touch "$stage/dual" ;;
  *) echo "Choose single or dual" >&2; exit 2 ;;
esac
printf '%s %s\n' "$4" "$5" > "$stage/counts"
openssl rand -hex 32 > "$stage/key"
COPYFILE_DISABLE=1 tar -cf "$out/test.tar" -C "$stage" .
swiftc -module-cache-path "$TMPDIR/aurora-routing-swift-cache" Peak.swift -o "$out/Peak"
cd "$out"
printf '%s\n' '<plist version="1.0"><dict><key>com.apple.security.virtualization</key><true/></dict></plist>' > vz.plist
codesign -s - --entitlements vz.plist Peak
# Only delete private, newly created scratch disks and ephemeral test keys.
trap 'rm -f a.raw b.raw clients.raw test.tar "$stage/key"' EXIT
./Peak
