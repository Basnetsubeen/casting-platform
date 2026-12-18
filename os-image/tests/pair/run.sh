#!/usr/bin/env bash
# Run from a private scratch directory. Expects a clone of a four-port acceptance
# fixture with signed-rollback data. Never takes a real block device.
set -euo pipefail
[[ ${1:-} == --disposable && $# -le 2 ]] || exit 2
export PAIR_STORAGE=shared
if [[ $# == 2 ]]; then
  [[ $2 == --mirror ]] || exit 2
  PAIR_STORAGE=mirror
fi
test -f vm/disk.img && test ! -L vm/disk.img && test -f vm/key && test -f vm/known_hosts
test ! -e pair.json && test ! -e vm/serial-a && test ! -e vm/serial-b
umask 077
if [[ $PAIR_STORAGE == mirror ]]; then
  for name in b.img seeded promoted; do
    [[ ! -e vm/$name && ! -L vm/$name ]] || exit 2
  done
  cp --reflink=auto --sparse=always vm/disk.img vm/b.img
  [[ ! vm/disk.img -ef vm/b.img ]]
fi
here=$(cd "$(dirname "$0")" && pwd)
guest() {
  COPYFILE_DISABLE=1 tar -C "$here/.." -cf - full-appliance.py pair-guest.py |
    ssh -F /dev/null -i vm/key -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes \
      -o UserKnownHostsFile=vm/known_hosts -p 2222 root@127.0.0.1 \
      "set -eu; mkdir -p /run/qa; cd /run/qa; tar xf -; python3 -u pair-guest.py $1"
}
ready() {
  for i in {1..240}; do
    kill -0 "$owner"
    if grep -q "\"event\": \"ready\", \"node\": \"$1\"" pair.log; then return 0; fi
    sleep 8
  done
  return 1
}
python3 "$here/../../ha/pair.py" pair.json "$here/launch.sh" "$here/probe.sh" --limit 2 >pair.log &
owner=$!
trap 'kill -TERM "$owner" 2>/dev/null || true; wait "$owner" || true' EXIT
ready a
guest seed
if [[ $PAIR_STORAGE == mirror ]]; then
  (set -C; : >vm/seeded)
fi
# Only a direct child of this test's supervisor in this directory.
python3 - "$owner" <<'PY'
from pathlib import Path
import os,signal,sys
owner=sys.argv[1]
children=Path(f"/proc/{owner}/task/{owner}/children").read_text().split()
matches=[p for p in children if b"\x00-name\x00hotel-a\x00" in Path(f"/proc/{p}/cmdline").read_bytes()
         and Path(f"/proc/{p}/cwd").samefile(".")]
if len(matches)!=1:
    raise SystemExit("Could not identify exactly one owned VM")
os.kill(int(matches[0]),signal.SIGKILL)
PY
ready b
if [[ $PAIR_STORAGE == mirror ]]; then
  test -f vm/promoted
  echo "Standby using only vm/b.img. Primary is stale and must stay offline."
fi
guest verify
cat pair.log
