#!/bin/bash
# Apple silicon. No bridged networking or port forwarding. Supply the same
# disposable Debian fixture used by the native routing tests.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
lab="$PWD/network-config-service/lab"
fixture=${1:?pass the absolute path to the prepared Debian test fixture}
[[ $fixture == /* && -f "$fixture/root.ext4" && -f "$fixture/kernel" && -f "$fixture/initrd-apple" ]]
scratch=$(mktemp -d "${TMPDIR:-/tmp}/wan-continuity.XXXXXXXX")
echo "Isolated test logs in $scratch"
mkdir "$scratch/boot"
cd "$scratch"
for f in kernel initrd-apple; do ln -s "$fixture/$f" "$f"; done
# The VM launcher copies the root disk. Never give it a symlink to the original.
cp -c "$fixture/root.ext4" root.ext4
trap 'rm -rf "$scratch/boot/edge" "$scratch/boot/hub"; rm -f "$scratch/root.ext4" "$scratch/test.tar" "$scratch"/boot/*; rmdir "$scratch/boot"' EXIT
cd "$lab/../.."
export T="$scratch"
if [[ -n ${GATEWAY_EXTRAS:-} ]];then
  cp "$GATEWAY_EXTRAS" "$scratch/boot/extras.tar"
else
  # Only this package staging container needs a network. The VMs have none outside the pair.
  docker run --platform linux/arm64 --pull never --rm --entrypoint sh aurora-router-fixture:local -ec '
    apt-get update >&2
    apt-get install --download-only --no-install-recommends -y dnsmasq isc-dhcp-client curl conntrack ppp pppoe >&2
    mkdir /extras
    for f in /var/cache/apt/archives/*.deb; do dpkg-deb -x "$f" /extras; done
    tar -cf - -C /extras .
  ' > "$scratch/boot/extras.tar"
fi
for svc in network-config-service portal-service; do
  (cd "$svc"; npm run build
    COPYFILE_DISABLE=1 tar --no-xattrs -cf "$scratch/boot/$svc.tar" dist deploy package.json node_modules)
done
node --input-type=module <<'KEY'
import {newKeys} from './network-config-service/dist/vpn.js'
import {writeFileSync} from 'node:fs'
for (const name of ["hotel", "hub"]) {
  const pair = newKeys();
  for (const [ext,value] of [[".key",pair.privateKey],[".pub",pair.publicKey]])
    writeFileSync(process.env.T+"/boot/"+name+ext, value+"\n", {mode:0o600});
}
KEY
if [[ ${CONTINUITY_RELAY:-0} == 1 ]]; then
  cp "$lab/../deploy/aurora-continuity" "$lab/continuity/providers.sh" "$scratch/boot/"
  mkdir "$scratch/boot"/{edge,hub}
  if [[ ${RELAY_PAIR:-0} == 1 ]]; then
    if [[ ${THIRD_WAN:-0} == 1 ]]; then
      cp os-image/live-build-config/config/includes.chroot/etc/systemd/system/hotel-pppoe@.service "$scratch/boot/"
    fi
    cp "$lab/../deploy/relay_pair.py" "$scratch/boot/"
    cp "${RELAY_ARP:?provide Linux iputils-arping tar}" "$scratch/boot/arp.tar"
  fi
  node --input-type=module <<'KEY'
import {newKeys} from './network-config-service/dist/vpn.js'
import {writeFileSync} from 'node:fs'
const paired = process.env.RELAY_PAIR === "1";
for (const dev of paired ? ["leg0","leg1","leg2","leg3",...(process.env.THIRD_WAN==="1"?["leg4","leg5"]:[]),"au-relay"] : ["au-path1", "au-path2", "au-relay"]) {
  for (const [local,remote] of [["edge","hub"],["hub","edge"]]) {
    if (paired && (dev === "au-relay") !== (local === "edge")) continue;
    const pair = newKeys();
    writeFileSync(process.env.T+"/boot/"+local+"/"+dev+".key", pair.privateKey+"\n",{mode:0o600});
    writeFileSync(process.env.T+"/boot/"+remote+"/"+dev+".peer", pair.publicKey+"\n");
  }
}
KEY
fi

ffmpeg -loglevel error -f lavfi -i testsrc2=size=640x360:rate=25 -f lavfi -i anullsrc=r=48000:cl=stereo \
  -t 1 -c:v mpeg2video -b:v 2M -c:a mp2 -f mpegts "$scratch/boot/program.ts"
network-config-service/node_modules/.bin/esbuild "$lab/traffic.mjs" --platform=node --bundle --format=cjs --outfile="$scratch/boot/traffic.cjs"
cp "$lab"/continuity/{check.mjs,flows.mjs,start.sh} os-image/tests/gateway/clients.mjs "$scratch/boot/"
cd "$scratch"
COPYFILE_DISABLE=1 tar --no-xattrs -cf test.tar -C boot .
if [[ -f boot/relay_pair.py ]]; then
  caffeinate -i bash "$lab/native.sh" --dual --pair
else
  caffeinate -i bash "$lab/native.sh" --dual
fi
