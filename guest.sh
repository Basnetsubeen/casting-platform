systemctl --version | head -1; uname -r; systemctl is-active systemd-networkd
u=; v=; for p in /sys/class/net/*; do case "$(cat $p/address)" in 52:54:00:12:34:58) u=${p##*/};; 52:54:00:12:34:57) v=${p##*/};; esac; done
echo "usb=$u virtio=$v driver=$(basename $(readlink /sys/class/net/$u/device/driver))"
mkdir -p /run/systemd/system/systemd-networkd.service.d; printf '[Unit]\nStartLimitIntervalSec=0\n' > /run/systemd/system/systemd-networkd.service.d/d.conf
systemctl daemon-reload; systemctl restart systemd-networkd; sleep 3
f() { echo /run/systemd/network/05-$1.network; }
closed() { printf '[Match]\nName=%s\n\n[Network]\nDHCP=no\nLinkLocalAddressing=no\nIPv6AcceptRA=no\n' $1 > $(f $1); }
open() { printf '[Match]\nName=%s\n\n[Network]\nDHCP=ipv4\n\n[DHCPv4]\nRouteTable=12407\n# %s\nRouteMetric=%s\n' $1 $RANDOM ${2:-100} > $(f $1); }
p=$v
has() { for i in $(seq ${1:-15}); do ip -4 -br addr show $p | grep -q '192.168.41.20' && return 0; sleep .1; done; return 1; }
fresh() { closed $p; networkctl reload; sleep .5; open $p; networkctl reload; has 30 || echo "fresh start failed"; sleep .3; }
for mode in change alone restart; do y=0; again=0; bad=0
  for k in $(seq 20); do fresh
    case $mode in change) open $p $((200+k)); networkctl reload;; alone) networkctl reconfigure $p;; restart) systemctl restart systemd-networkd;; esac
    sleep .5; if has 15; then y=$((y+1)); else bad=$((bad+1)); networkctl reconfigure $p; sleep .3; has 20 && again=$((again+1)); fi
  done; echo "RESULT $mode: kept its address in $y of 20; of $bad lost, one more reconfigure brought back $again"; done
