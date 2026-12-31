#!/bin/bash
set -eu
exec >/dev/hvc0 2>&1
grep -qw aurora_workload_lab /proc/cmdline
test "$(cat /sys/block/vdb/ro)" = 1
test "$PWD" = /lab
# Keep one long-running, networkless guest. The fixture watchdog otherwise ends the test.
sed -i 's|mkdir /lab |mkdir -p /lab |;s/TimeoutStartSec=.*/TimeoutStartSec=infinity/' /etc/systemd/system/probe.service
systemctl daemon-reload
mkdir -p /spool /run/casting-workloads /srv/casting /var/lib/docker
mount -t virtiofs workloads /spool
# Format only a newly allocated blank lab volume. Do not recreate a damaged data disk.
if [[ -f new-disk ]]; then
  test "$(blockdev --getsize64 /dev/vdc)" = 4294967296
  cmp -n 4194304 /dev/vdc /dev/zero
  mkfs.ext4 -q /dev/vdc
fi
mount /dev/vdc /srv/casting
mkdir -p /srv/casting/docker /srv/casting/workloads
mount --bind /srv/casting/docker /var/lib/docker
tar --keep-directory-symlink -xf docker.tar -C /
for name in iptables ip6tables; do
  command -v "$name" >/dev/null || ln -s /usr/sbin/xtables-nft-multi "/usr/sbin/$name"
done
ldconfig
groupadd -f docker
# Recreate physical links before Docker restores persisted macvlan networks.
if [[ -f service-network.sh ]]; then bash service-network.sh links; fi
if [[ -f security-share && ! -f service-network.sh ]]; then
  mkdir -p /srv/casting/workloads/network
  ip link add svc0 type veth peer name lab-peer
  ip link set svc0 up
  ip link set lab-peer up
  echo '[{"parent":"svc0","trunk":"port3","first":400,"last":499,"pool":"172.22.0.0/16"}]' >/srv/casting/workloads/network/uplinks.json
fi
dockerd --storage-driver=overlay2 --bridge=none --ip-forward=true >/tmp/docker.log 2>&1 &
for i in {1..60};do docker info >/dev/null 2>&1 && break; sleep .3;done
docker info >/dev/null || { tail -12 /tmp/docker.log;exit 1; }
docker load -i python.tar
# This guest has no external network device. Only the private bridge can carry test traffic.
test -z "$(ip route show default)"
docker network inspect hotel-net-lab >/dev/null 2>&1 || docker network create --opt com.docker.network.bridge.enable_ip_masquerade=false --label io.casting.appliance.egress=approved --label io.casting.appliance.network=approved --subnet 172.29.99.0/24 hotel-net-lab
if [[ -f service-network.sh ]]; then bash service-network.sh services; fi
if [[ -f security-share ]]; then
  security=/srv/casting/workloads/security
  mkdir -p "$security"
  mount -t virtiofs -o ro security "$security"
  docker image inspect "$(cat "$security/trivy.id")" >/dev/null 2>&1 || docker load -i "$security/trivy.tar"
  if ! command -v openssl >/dev/null; then install -m755 "$security/openssl" /usr/bin/openssl; fi
  openssl version
fi
export LOCAL_IMAGE_ID=$(cat image)
python3 -B local.py serve &
manager=$!
sleep 1
kill -0 "$manager"
if [[ -f workload-network.py ]]; then python3 workload-network.py & fi
echo LAB_MANAGER_READY
python3 transport.py guest &
wait "$manager"
