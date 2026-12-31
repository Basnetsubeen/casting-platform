#!/bin/bash
# Apple silicon only. Reuse the network lab's Debian guest, never the host Docker socket.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd -P)
fixture=${1:?Absolute directory of the disposable Debian router fixture}
base=${2:?Absolute private workload lab directory}
[[ $fixture = /* && $base = /* && $base != / && -f "$fixture/root.ext4" ]]
mkdir -p "$base/spool" "$base/vm"
cd "$base/vm"
fresh=0
if [[ -e data.raw || -L data.raw ]]; then
  [[ -f data.raw && ! -L data.raw && -f .lab-disk ]]
  if lsof -t data.raw >/dev/null; then echo 'Workload VM is already running.' >&2; exit 1; fi
else
  fresh=1
fi
if [[ ! -s docker.tar ]];then
  docker run --rm --platform linux/arm64 --pull never --entrypoint sh aurora-router-fixture:local -ec '
    apt-get update >&2
    apt-get install --download-only --no-install-recommends -y docker.io >&2
    mkdir /extras
    for f in /var/cache/apt/archives/*.deb; do dpkg-deb -x "$f" /extras; done
    tar -cf - -C /extras .
  ' >docker.tar.tmp
  mv docker.tar.tmp docker.tar
fi
if [[ ! -s python.tar ]];then
  docker image inspect python:3.12-slim --format '{{.Id}}' >image
  docker save python:3.12-slim >python.tar.tmp
  mv python.tar.tmp python.tar
fi
scratch=$(mktemp -d "$PWD/run.XXXXXXXX")
cd "$scratch"
trap 'rm -f "$scratch"/{boot.raw,test.tar,Guest,vz.plist,kernel,initrd-apple}' EXIT
mkdir boot
if [[ -d "$base/security" ]]; then touch boot/security-share; fi
if [[ $fresh == 1 ]]; then
  # Use an exclusive link. Concurrent launches cannot truncate an existing disk.
  mkfile -n 4g blank.raw
  ln blank.raw ../data.raw
  unlink blank.raw
  touch ../.lab-disk boot/new-disk
fi
cp "$here"/{local,manager,transport,catalog_network,image_review,image_security,image_monitor}.py boot/
cp "$here/lab-start.sh" boot/start.sh
if [[ ${SERVICE_VLAN_TEST:-0} == 1 ]]; then
  node --experimental-strip-types "$here/../tests/service-policy.mjs" >boot/service-rules.nft
  node --experimental-strip-types "$here/../tests/service-policy.mjs" --plan >boot/service-plan.json
  cp "$here/../tests/"{service-network.sh,service-traffic.py} boot/
fi
if [[ ${WORKLOAD_TEST_PROBES:-0} == 1 ]]; then cp "$here/../tests/workload-network.py" boot/; fi
for f in python.tar docker.tar image; do ln "../$f" "boot/$f"; done
COPYFILE_DISABLE=1 tar --no-xattrs -cf test.tar -C boot .
for f in kernel initrd-apple;do ln -s "$fixture/$f" "$f";done
cp -c "$fixture/root.ext4" boot.raw
printf '%s\n' '<plist version="1.0"><dict><key>com.apple.security.virtualization</key><true/></dict></plist>' > vz.plist
swiftc -module-cache-path "$base/swift-cache" "$here/WorkloadLab.swift" -o Guest
codesign -s - --entitlements vz.plist Guest
if [[ -n ${WORKLOAD_FEED_PROBE:-} ]]; then
  test -f "$WORKLOAD_FEED_PROBE"
  python3 -B "$here/refresh_feed.py" --watch "$base/security" "$WORKLOAD_FEED_PROBE" >feed.log 2>&1 &
  updater=$!
  trap 'kill "$updater" 2>/dev/null || true; rm -f "$scratch"/{boot.raw,test.tar,Guest,vz.plist,kernel,initrd-apple}' EXIT
fi
echo "Guest log: $scratch/serial.log"
./Guest
