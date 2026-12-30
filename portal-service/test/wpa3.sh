#!/bin/bash
# WPA2 and WPA3 with real access point and phone software (hostapd and wpa_supplicant) on simulated radios, asking our server for each password.
# Needs a kernel with mac80211_hwsim, so .github/workflows/drills.yml starts it as the first program of a virtual machine.
if [ $$ = 1 ]; then
  export PATH=/usr/sbin:/usr/bin:/sbin:/bin; mount -t proc p /proc; mount -t sysfs s /sys; mount -t devtmpfs d /dev 2>/dev/null; mount -t tmpfs t /run; mount -t tmpfs t /tmp; ip link set lo up
  modprobe mac80211_hwsim radios=3; sleep 1; timeout 240 bash "$0"; sync; echo o > /proc/sysrq-trigger; sleep 10
fi
cd /tmp; mkdir -p state; FAILED=0
ok() { if [ "$2" = "$3" ]; then echo "PASS $1"; else echo "FAIL $1: $2"; tail -12 /tmp/sta.log; grep -iE "sae|radius|psk|acl" /tmp/ap.log | tail -12; FAILED=1; fi; }
RADIO=($(for p in /sys/class/ieee80211/*; do [[ $(readlink -f $p/device) == *hwsim* ]] && ls $p/device/net; done | sort)); [ ${#RADIO[@]} -ge 3 ] || { echo "FAIL no simulated radios"; exit 1; }
AP2=${RADIO[0]} AP3=${RADIO[1]} STA=${RADIO[2]}
cat > serve.mjs <<'JS'
import { writeFileSync } from "node:fs";
import { Access } from "/portal/dist/radius.js";
const a = new Access("/tmp/state", [18120, 18130], { apply: async () => {}, ask: async () => null, close: async () => {}, up: true, error: null }, async () => null);
const setup = { on: true, ssid: "Hotel Guest", unknown: null, clients: [{ name: "AP", address: "127.0.0.1/32", secret: "an-access-point-secret", unsigned: false }], keys: [{ id: "r1206", key: "ROOM1206KEYX", vlan: null }, { id: "r1207", key: "ROOM1207KEYX", vlan: null }], devices: [],
  accounts: [{ id: "0a1b2c3d4e5f", name: "printer-1", password: "Kd83hfKqPz72mnXa", vlan: null, mac: "02:00:00:00:00:41" }] };
await a.apply(setup);
console.log(a.error ?? "ready");
process.on("SIGUSR1", async () => { await a.apply({ ...setup, keys: setup.keys.slice(0, 1) }); writeFileSync("/tmp/out", "1"); });
process.on("SIGUSR2", async () => writeFileSync("/tmp/log", (await a.read()).answers.map((x) => `${x.mac} ${x.why}`).join("\n") + "\n"));
JS
node serve.mjs > ready 2>&1 & P=$!; for _ in $(seq 40); do [ -s ready ] && break; sleep .25; done; cat ready
# The same Wi-Fi name twice: WPA2 on 2.4 GHz, WPA3 on 5 GHz. sae_pwe=0, because hostapd can't use a password from RADIUS with hash-to-element ("No PT available").
ap() { printf 'interface=%s\ndriver=nl80211\nssid=Hotel Guest\nwpa=2\nrsn_pairwise=CCMP\nauth_server_addr=127.0.0.1\nauth_server_port=18120\nauth_server_shared_secret=an-access-point-secret\nnas_identifier=ap\n%b' "$1" "$2" > $1.conf; }
ap $AP2 'hw_mode=g\nchannel=1\nwpa_key_mgmt=WPA-PSK\nwpa_psk_radius=3\n'
ap $AP3 'hw_mode=a\nchannel=36\nwpa_key_mgmt=SAE\nieee80211w=2\nsae_pwe=0\nmacaddr_acl=2\nwpa_psk_radius=2\n'
hostapd -v 2>&1 | head -1; iw reg set US; hostapd -d $AP2.conf $AP3.conf > ap.log 2>&1 & H=$!; for _ in $(seq 40); do [ "$(grep -c AP-ENABLED ap.log)" = 2 ] && break; sleep .25; done; grep -E "AP-ENABLED|AP-DISABLED|rror" ap.log | head
# join <address> <password> <WPA-PSK or SAE>. It scans only the two channels in use: all of them take longer than a try. "refused" counts only when it really asked to join.
join() {
  ip link set $STA down; ip link set $STA address $1; printf 'ctrl_interface=/run/wpa\nsae_pwe=2\nnetwork={\n ssid="Hotel Guest"\n key_mgmt=%s\n psk="%s"\n ieee80211w=1\n mac_addr=0\n scan_freq=2412 5180\n}\n' "$3" "$2" > sta.conf
  wpa_supplicant -i $STA -D nl80211 -c sta.conf -d > sta.log 2>&1 & S=$!
  for _ in $(seq ${4:-48}); do grep -q "CTRL-EVENT-CONNECTED" sta.log && break; sleep .25; done
  R="never tried"; grep -q "Trying to authenticate with" sta.log && R=refused; grep -q "CTRL-EVENT-CONNECTED" sta.log && R=$(wpa_cli -p /run/wpa -i $STA status | sed -n 's/^key_mgmt=//p'); kill $S; wait $S 2>/dev/null; echo $R
}
PHONE=02:00:00:00:00:21 PRINTER=02:00:00:00:00:41
ok "a printer entered beforehand joins WPA3 at its first try" "$(join $PRINTER Kd83hfKqPz72mnXa SAE)" SAE
ok "with a wrong password it doesn't" "$(join $PRINTER WrongWrongWrong1 SAE 24)" refused
ok "a phone nobody has seen can't start with WPA3" "$(join $PHONE ROOM1207KEYX SAE 24)" refused
ok "it joins WPA2 with its room's password" "$(join $PHONE ROOM1207KEYX WPA-PSK)" WPA2-PSK
sleep 31 # hostapd remembers each answer, a refusal too, for 30 seconds
ok "and from then on WPA3 with the same one" "$(join $PHONE ROOM1207KEYX SAE)" SAE
ok "another room's password isn't taken for it" "$(join $PHONE ROOM1206KEYX SAE 24)" refused
kill -USR1 $P; for _ in $(seq 40); do [ -f out ] && break; sleep .25; done; sleep 31
ok "after check-out it is out" "$(join $PHONE ROOM1207KEYX SAE 24)" refused
ok "the printer isn't" "$(join $PRINTER Kd83hfKqPz72mnXa SAE)" SAE
kill -USR2 $P; sleep .5; ok "the log says why each got in" "$(grep -cE "$PRINTER own-key" log | sed 's/[1-9].*/some/') $(grep -cx "$PHONE key" log) $(grep -c "$PHONE known-key" log | sed 's/[1-9].*/some/')" "some 1 some"; cat log
[ $FAILED = 0 ] && echo ALL-PASS
kill $P $H; exit $FAILED
