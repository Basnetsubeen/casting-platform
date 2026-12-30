#!/bin/bash
# 802.1X with real clients: hostapd's eapol_test signs in through our server the way a laptop does, with FreeRADIUS behind it.
# Run from portal-service/ after `npm run build`, on an image with nodejs, freeradius, eapoltest and openssl:
#   docker build -t portal-signin - < test/sign-in.Dockerfile && docker run --rm --network none -v "$PWD:/portal:ro" portal-signin bash /portal/test/sign-in.sh
mkdir -p /tmp/state /run/portal-signin; chmod 755 /run/portal-signin; cd /tmp
cat > /tmp/serve.mjs <<'JS'
import { writeFileSync, readFileSync } from "node:fs";
import { Access } from "/portal/dist/radius.js";
const a = new Access("/tmp/state");
const accounts = [{ id: "0a1b2c3d4e5f", name: "till-1", password: "Kd83hfKqPz72mnXa", vlan: 30 }, { id: "0a1b2c3d4e60", name: "frontdesk", password: "Qm27sPwLtR95hkBv", vlan: null }, { id: "0a1b2c3d4e61", name: "laptop-7", password: "Zr48hdLqPz91mnXc", vlan: 40 }];
const setup = { on: true, ssid: "Hotel Guest", unknown: null, clients: [{ name: "AP", address: "127.0.0.1/32", secret: "an-access-point-secret", unsigned: false }], keys: [], devices: [], accounts };
await a.apply(setup);
const up = async () => { for (let i = 0; i < 200 && !(await a.read()).signIn.up; i++) await new Promise((r) => setTimeout(r, 50)); const s = (await a.read()).signIn; writeFileSync("/tmp/ca.pem", s.ca); return s; };
// Two for the same laptop. Only the second is listed, as after a replacement.
for (const [i, n] of ["old", "new"].entries()) { const c = await a.certify("laptop-7"); accounts[2].cert = c.serial; writeFileSync(`/tmp/${n}.p12`, Buffer.from(c.file, "base64")); writeFileSync(`/tmp/${n}.word`, c.password); }
await a.apply(setup);
await new Promise((r) => setTimeout(r, 1500));
console.log(JSON.stringify(await up()));
process.on("SIGUSR1", async () => { await a.apply({ ...setup, accounts: accounts.slice(1) }); await new Promise((r) => setTimeout(r, 1500)); await up(); writeFileSync("/tmp/changed", "1"); });
process.on("SIGUSR2", async () => writeFileSync("/tmp/log", (await a.read()).answers.map((x) => `${x.ok} ${x.why} ${x.account ?? ""} ${x.vlan ?? ""}`).join("\n")));
JS
node /tmp/serve.mjs > /tmp/ready 2>/tmp/err & P=$!; for _ in $(seq 60); do [ -s /tmp/ready ] && break; sleep .5; done; cut -c1-90 /tmp/ready; cat /tmp/err
FAILED=0
ok() { if [ "$2" = "$3" ]; then echo "PASS $1"; else echo "FAIL $1"; tail -25 /tmp/out; FAILED=1; fi; }
# sign <name> <password> <outer> <inner> [ca] [server name]
sign() {
  cat > /tmp/who <<C
network={
 key_mgmt=WPA-EAP
 eap=$3
 identity="$1"
 anonymous_identity="someone"
 password="$2"
 phase2="$4"
 ca_cert="${5:-/tmp/ca.pem}"
 domain_match="${6:-signin.hotel.internal}"
}
C
  eapol_test -c /tmp/who -a 127.0.0.1 -p "${7:-1812}" -s an-access-point-secret -M 02:00:00:00:00:55 -t 4 >/tmp/out 2>&1; tail -1 /tmp/out
}
ok "a laptop signs in with PEAP" "$(sign till-1 Kd83hfKqPz72mnXa PEAP auth=MSCHAPV2)" SUCCESS
ok "and both sides hold the same Wi-Fi key" "$(grep -c 'MPPE keys OK: 1  mismatch: 0' /tmp/out)" 1
ok "on its own network" "$(grep -A1 'Attribute 81' /tmp/out | grep -ciE '3330')" 1
ok "and asked again within the hour" "$(grep -A1 'Attribute 27 ' /tmp/out | grep -c 'Value: 3600')" 1
ok "with TTLS and MSCHAPv2" "$(sign frontdesk Qm27sPwLtR95hkBv TTLS auth=MSCHAPV2)" SUCCESS
ok "without a network of its own" "$(grep -c 'Attribute 81' /tmp/out)" 0
ok "with TTLS and PAP" "$(sign till-1 Kd83hfKqPz72mnXa TTLS auth=PAP)" SUCCESS
# tls <old or new> [ca]: the file is opened by wpa_supplicant itself.
tls() {
  printf 'network={\n key_mgmt=WPA-EAP\n eap=TLS\n identity="%s"\n private_key="/tmp/%s.p12"\n private_key_passwd="%s"\n ca_cert="/tmp/ca.pem"\n domain_match="signin.hotel.internal"\n}\n' "${2:-laptop-7}" "$1" "$(cat /tmp/$1.word)" > /tmp/who
  eapol_test -c /tmp/who -a 127.0.0.1 -s an-access-point-secret -M 02:00:00:00:00:56 -t 4 >/tmp/out 2>&1; tail -1 /tmp/out
}
ok "a laptop signs in with its certificate" "$(tls new)" SUCCESS
ok "on its own network, with the same Wi-Fi key on both sides" "$(grep -A1 'Attribute 81' /tmp/out | grep -ci 3430):$(grep -c 'MPPE keys OK: 1  mismatch: 0' /tmp/out)" 1:1
ok "whatever name it gives" "$(tls new till-1)$(grep -A1 'Attribute 81' /tmp/out | grep -ci 3430)" SUCCESS1
ok "one that was replaced is refused" "$(tls old)" FAILURE
ok "its password no longer works" "$(sign laptop-7 Zr48hdLqPz91mnXc PEAP auth=MSCHAPV2)" FAILURE
# The gateway's own certificate comes from the same authority, but isn't a device's.
openssl pkcs12 -export -inkey /run/portal-signin/radius/key.pem -in /run/portal-signin/radius/cert.pem -passout pass:x -out /tmp/server.p12; printf x > /tmp/server.word
ok "the gateway's own certificate is refused" "$(tls server)" FAILURE
ok "a wrong password is refused" "$(sign till-1 wrong-password PEAP auth=MSCHAPV2)" FAILURE
ok "an unknown name is refused" "$(sign nobody Kd83hfKqPz72mnXa PEAP auth=MSCHAPV2)" FAILURE
openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/x.key -out /tmp/x.pem -days 2 -subj /CN=other 2>/dev/null
ok "a device that trusts another hotel gives nothing away" "$(sign till-1 Kd83hfKqPz72mnXa PEAP auth=MSCHAPV2 /tmp/x.pem)" FAILURE
ok "FreeRADIUS itself refuses anyone but us" "$(sign till-1 Kd83hfKqPz72mnXa PEAP auth=MSCHAPV2 /tmp/ca.pem signin.hotel.internal 18120)" FAILURE
ok "and doesn’t run as root" "$(ps -o user= -C freeradius | sort -u | tr -d ' ')" freerad
ok "its passwords are for it alone" "$(stat -c '%U %a' /run/portal-signin/radius /run/portal-signin/radius/accounts | sort -u | tr '\n' ' ')" "freerad 600 freerad 700 "
kill -USR2 $P; sleep .5; ok "the log says who got in and why" "$(grep -c 'true account 0a1b2c3d4e5f 30' /tmp/log):$(grep -c 'false wrong-account' /tmp/log):$(grep -c 'true certificate 0a1b2c3d4e61 40' /tmp/log)" "2:4:1"; cat /tmp/log
kill -USR1 $P; for _ in $(seq 40); do [ -f /tmp/changed ] && break; sleep .25; done
ok "a removed device is out" "$(sign till-1 Kd83hfKqPz72mnXa PEAP auth=MSCHAPV2)" FAILURE
ok "the others stay, with the same certificate" "$(sign frontdesk Qm27sPwLtR95hkBv PEAP auth=MSCHAPV2)" SUCCESS
pkill -KILL freeradius; sleep 7; ok "it comes back after a crash" "$(sign frontdesk Qm27sPwLtR95hkBv PEAP auth=MSCHAPV2)" SUCCESS
[ $FAILED = 0 ] && echo ALL-PASS
kill $P; exit $FAILED
