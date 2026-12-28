#!/bin/bash
# bash compare.sh <absolute path to Debian fixture> <empty private working folder>
set -euo pipefail
cd "$(dirname "$0")"
here=$PWD
[[ "$1" = /* && "$2" = /* && -d "$2" && -z "$(ls -A "$2")" ]]
umask 077
cd "$2"
for file in root.ext4 kernel initrd-apple; do ln -s "$1/$file" "$file"; done
mkdir lab
cp "$here"/{start.sh,replay.mjs} lab/
cp "$here/../../../backend/dist/alerts/experience.js" lab/experience.mjs
if [[ $# -eq 3 ]]; then
  cp "$3"/*.mjs "$3"/jobs.json lab/
fi
chmod 700 lab/start.sh
COPYFILE_DISABLE=1 tar -cf test.tar -C lab .
swiftc -module-cache-path "${TMPDIR:-/tmp}/aurora-routing-swift-cache" "$here/Compare.swift" -o Compare
printf '%s\n' '<plist version="1.0"><dict><key>com.apple.security.virtualization</key><true/></dict></plist>' > vz.plist
codesign -s - --entitlements vz.plist Compare
trap 'rm -f baseline.raw candidate.raw' EXIT
./Compare
