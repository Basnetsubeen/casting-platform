#!/bin/bash
set -eu
exec >/dev/hvc0 2>&1
trap 'echo REVIEW FAILED' ERR
role=$(sed -n 's/.*review=\([a-z]*\).*/\1/p' /proc/cmdline)
ip link set lo up
node replay.mjs "$role"
echo REVIEW COMPLETE
