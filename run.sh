set -eu
sudo chmod 666 /dev/kvm
sudo apt-get update -qq; sudo apt-get install -y -qq qemu-system-x86 qemu-utils cloud-image-utils >/dev/null
curl -fsSLo d.qcow2 https://cloud.debian.org/images/cloud/bookworm/latest/debian-12-generic-amd64.qcow2
ssh-keygen -q -t ed25519 -N '' -f k
printf '#cloud-config\ndisable_root: false\nusers:\n  - name: root\n    ssh_authorized_keys: ["%s"]\n' "$(cat k.pub)" > u; echo 'instance-id: a' > m
printf 'version: 2\nethernets:\n  a: {match: {macaddress: "52:54:00:12:34:56"}, dhcp4: true}\n' > n
cloud-localds -N n seed.img u m
qemu-system-x86_64 -m 2048 -accel kvm -cpu host -smp 2 -drive file=d.qcow2,if=virtio -drive file=seed.img,format=raw,if=virtio \
  -netdev user,id=n0,hostfwd=tcp::2222-:22 -device virtio-net-pci,netdev=n0,mac=52:54:00:12:34:56 \
  -netdev user,id=n1,restrict=on,net=192.168.41.0/24,dhcpstart=192.168.41.20 -device virtio-net-pci,netdev=n1,mac=52:54:00:12:34:57 \
  -device qemu-xhci -netdev user,id=u0,restrict=on,net=192.168.42.0/24,dhcpstart=192.168.42.20 -device usb-net,netdev=u0,mac=52:54:00:12:34:58 \
  -display none -daemonize
s() { ssh -i k -p 2222 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=5 root@localhost "$@"; }
for i in $(seq 60); do s true 2>/dev/null && break; sleep 3; done
s bash -s < guest.sh
