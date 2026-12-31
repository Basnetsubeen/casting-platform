#!/bin/bash
# Run in the prepared disposable disk directory. The scratch disks are private copies.
set -eu
tmp=$(mktemp -d "$PWD/.guest-XXXXXXXX")
trap 'rm -f "$tmp"/{peer,backup,edge,alpha,beta}.raw "$tmp/NativeLab" "$tmp/vz.plist"; rmdir "$tmp"' EXIT
printf '%s\n' '<plist version="1.0"><dict><key>com.apple.security.virtualization</key><true/></dict></plist>' > "$tmp/vz.plist"
swiftc -module-cache-path "$TMPDIR/aurora-routing-swift-cache" "$(dirname "$0")/NativeLab.swift" -o "$tmp/NativeLab"
codesign -s - --entitlements "$tmp/vz.plist" "$tmp/NativeLab"
status=0
"$tmp/NativeLab" "$(basename "$tmp")" "$@" || status=$?
grep -a 'LAB ' edge.log
exit "$status"
