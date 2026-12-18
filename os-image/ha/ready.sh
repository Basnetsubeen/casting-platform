#!/bin/sh
# SSH Config must pin the virtual appliance host key. Configure a dedicated
# forced-command diagnostic key for the probe on both profiles.
set -eu
case "$1" in a|b) ;; *) exit 2 ;; esac
exec ssh -nT -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=5 \
    -o ClearAllForwardings=yes "hotel-$1" /usr/local/sbin/ha-ready
