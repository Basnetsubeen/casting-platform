systemctl --version | head -1; uname -r; systemctl is-active systemd-networkd
u=; v=; for p in /sys/class/net/*; do case "$(cat $p/address)" in 52:54:00:12:34:58) u=${p##*/};; 52:54:00:12:34:57) v=${p##*/};; esac; done
echo "usb=$u virtio=$v driver=$(basename $(readlink /sys/class/net/$u/device/driver))"
mkdir -p /run/systemd/system/systemd-networkd.service.d; printf '[Service]\nEnvironment=SYSTEMD_LOG_LEVEL=debug\n' > /run/systemd/system/systemd-networkd.service.d/d.conf
systemctl daemon-reload; systemctl restart systemd-networkd; sleep 3
f() { echo /run/systemd/network/05-$1.network; }
closed() { printf '[Match]\nName=%s\n\n[Network]\nDHCP=no\nLinkLocalAddressing=no\nIPv6AcceptRA=no\n' $1 > $(f $1); }
open() { printf '[Match]\nName=%s\n\n[Network]\nDHCP=ipv4\n\n[DHCPv4]\nRouteTable=12407\n' $1 > $(f $1); }
for p in $u $v; do for mode in reload both; do y=0; shown=
  for k in $(seq 15); do
    closed $p; networkctl reload; sleep .7; t=$(date +%s.%N); open $p; networkctl reload; [ $mode = both ] && networkctl reconfigure $p
    ok=; for i in $(seq 20); do ip -4 -br addr show $p | grep -q '192.168.4[12].20' && { ok=1; break; }; sleep .1; done
    if [ -n "$ok" ]; then y=$((y+1)); elif [ -z "$shown" ]; then shown=1; echo "--- $p $mode failed"; networkctl status $p --no-pager -n 0 | grep -E "State|Address"; journalctl -u systemd-networkd --since "@$t" --no-pager -o short-precise | grep -E "$p|ddress|DHCP" | cut -c17-230 | tail -70; fi
  done; echo "RESULT $p $mode: address in $y of 15"; closed $p; networkctl reload; done; done
