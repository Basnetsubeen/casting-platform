#!/bin/sh
# Avoid guest SSH handshakes during emulated boot. Confirm via SSH after
# the serial marker, never grant readiness from a log line alone.
grep -aq 'casting-boot-health.* confirmed' "vm/serial-$1" || exit 1
set -eu
exec ssh -n -F /dev/null -i vm/key -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=12 \
    -o StrictHostKeyChecking=yes -o UserKnownHostsFile=vm/known_hosts -p 2222 root@127.0.0.1 \
    'test -f /run/casting-slot-confirmed && systemctl is-active --quiet casting-platform && curl --max-time 8 -fsS http://127.0.0.1:4000/health >/dev/null'
