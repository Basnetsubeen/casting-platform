#!/bin/bash
set -eu
disk=(-drive if=none,id=osdisk,file=vm/disk.img,format=raw,cache=writeback)
if [[ ${PAIR_STORAGE:-shared} == mirror ]]; then
  case "$1" in
    a)
      # Require both disks for successful writes. Never start A on stale data.
      test ! -e vm/promoted
      disk=(-blockdev driver=raw,node-name=primary,file.driver=file,file.filename=vm/disk.img
            -blockdev driver=raw,node-name=secondary,file.driver=file,file.filename=vm/b.img
            -blockdev driver=quorum,node-name=osdisk,children.0=primary,children.1=secondary,vote-threshold=2)
      ;;
    b)
      test -f vm/seeded
      (set -C; : >vm/promoted)
      disk=(-blockdev driver=raw,node-name=osdisk,file.driver=file,file.filename=vm/b.img)
      ;;
    *) exit 2 ;;
  esac
fi
exec qemu-system-x86_64 -name "hotel-$1" -machine q35 -accel tcg,tb-size=128 -cpu max -m 1408 -smp 4 -display none -drive if=pflash,format=raw,readonly=on,file=vm/OVMF_CODE_4M.fd -drive if=pflash,format=raw,file=vm/OVMF_VARS_4M.fd -monitor unix:vm/monitor,server=on,wait=off -chardev socket,id=uart,path=vm/uart,server=on,wait=off,logfile=vm/serial-$1,logappend=on -serial chardev:uart "${disk[@]}" -device virtio-blk-pci,drive=osdisk,bootindex=1 -device virtio-scsi-pci,id=scsi0 \
-netdev user,id=wan,restrict=on -device virtio-net-pci,netdev=wan,mac=52:54:00:00:11:01 \
-netdev user,id=guest,restrict=on,ipv6=off,net=192.0.2.0/24 -device virtio-net-pci,netdev=guest,mac=52:54:00:00:11:02 \
-netdev user,id=tv,restrict=on,ipv6=off,net=198.51.100.0/24 -device virtio-net-pci,netdev=tv,mac=52:54:00:00:11:03 \
-netdev user,id=mgmt,restrict=on,net=10.10.40.0/24,host=10.10.40.2,dns=10.10.40.3,dhcpstart=10.10.40.15,hostfwd=tcp:127.0.0.1:2222-10.10.40.1:22 -device virtio-net-pci,netdev=mgmt,mac=52:54:00:00:11:04
