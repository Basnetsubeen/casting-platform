#!/bin/sh
# Two dummy ports in a private network: signals arrive on wan0 and TVs listen on tv0. Needs root and NET_ADMIN.
set -e
i=8
for p in wan0 tv0; do ip link add $p type dummy; ip addr add 10.$i.$i.1/24 dev $p; ip link set $p up multicast on; i=$((i+1)); done
HEADEND_TEST=1 exec node node_modules/vitest/vitest.mjs run test/linux.test.ts
