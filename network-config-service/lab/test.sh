#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
disk=${1:?supply absolute test disk directory}
mode=${2:-standard}
[[ "$mode" == wan || "$mode" == firewall || "$mode" == loop || "$mode" == clock || "$mode" == standard || "$mode" == authenticated || "$mode" == concurrent || "$mode" == bfd || "$mode" == bfd-adaptive || "$mode" == bfd-rapid || "$mode" == loaded || "$mode" == adaptive || "$mode" == rapid || "$mode" == interior ]] || exit 2
printf '%s' "$mode" > "$disk/mode"
node_modules/.bin/tsc
# Bundle only the runtime code used by the three guests.
node_modules/.bin/esbuild lab/probe.mjs --alias:zod=./node_modules/zod --external:../network-config-client.js --platform=node --bundle --format=esm --outfile="$disk/probe.mjs"
extras=(mode)
if [[ "$mode" == wan ]]; then
  cp src/probe.py "$disk/"
  extras+=(probe.py)
fi
if [[ "$mode" == firewall ]]; then
  cp lab/forward.mjs lab/connections.mjs "$disk/"
  extras+=(forward.mjs connections.mjs)
fi
if [[ "$mode" == clock ]]; then
  cp lab/clock.mjs "$disk/"
  extras+=(clock.mjs systemd-timesyncd systemd-timesyncd.service systemd-timesync.conf)
fi
if [[ "$mode" == loaded || "$mode" == adaptive || "$mode" == rapid ]]; then
  node_modules/.bin/esbuild lab/traffic.mjs --platform=node --bundle --format=cjs --outfile="$disk/traffic.cjs"
  ffmpeg -loglevel error -y -f lavfi -i testsrc2=size=256x144:rate=25 -f lavfi -i anullsrc=r=48000:cl=stereo -t 1 -c:v mpeg2video -b:v 600k -maxrate 700k -bufsize 300k -c:a mp2 -b:a 96k -f mpegts "$disk/program.ts"
  extras+=(traffic.cjs program.ts)
  if [[ "${AURORA_LAB_IMPAIR:-0}" == 1 ]]; then
    touch "$disk/impaired"
    extras+=(impaired)
  fi
  if [[ "${AURORA_LAB_SATURATE:-0}" == 1 ]]; then
    touch "$disk/saturate"
    extras+=(saturate)
  fi
fi
# Ephemeral identities for the isolated fixture only.
umask 077
node --input-type=module - "$disk" <<'JS'
import {newKeys} from './dist/vpn.js';
import {writeFileSync} from 'node:fs';
for(const role of ['edge','peer','backup','unknown']){
  const pair=newKeys();
  for(const [name,data] of Object.entries(pair))
    writeFileSync(process.argv[2]+'/'+role+'.'+name,data+'\n');
}
JS
COPYFILE_DISABLE=1 tar -cf "$disk/test.tar" -C "$disk" probe.mjs "${extras[@]}" edge.privateKey edge.publicKey peer.privateKey peer.publicKey backup.privateKey backup.publicKey unknown.publicKey -C "$PWD/deploy" aurora-route@.service aurora-port-check -C "$PWD/lab" start.sh
cp lab/pair.py "$disk/"
if [[ "${AURORA_LAB_RUNNER:-qemu}" == apple ]]; then
  runner="$PWD/lab/native.sh"
  cd "$disk"
  exec /bin/bash "$runner"
fi
docker run --rm --network none -v "$disk:/data" -w /data aurora-router-qemu:local python3 pair.py
