#!/bin/bash
# Interoperability with FreeRADIUS's own client. Run from portal-service/ after `npm run build`:
#   docker run --rm --network none -v "$PWD:/portal:ro" -v "$PWD/test/access.sh:/t.sh:ro" --entrypoint bash casting-services-radius:local /t.sh
mkdir /tmp/state
cat > /tmp/serve.mjs <<'JS'
import { Access } from "/portal/dist/radius.js";
const a = new Access("/tmp/state");
const keys = [...Array.from({ length: 1999 }, (_, i) => ({ id: "x" + i, key: "SPARE" + String(i).padStart(7, "0"), vlan: null })), { id: "r1207", key: "ROOM1207KEYX", vlan: 120 }];
let t = Date.now();
await a.apply({ on: true, ssid: "Hotel Guest", unknown: null, clients: [{ name: "AP", address: "127.0.0.1/32", secret: "an-access-point-secret", unsigned: false }], keys, devices: [{ mac: "02:00:00:00:00:77", vlan: 30 }] });
console.log(a.error ?? "ready after " + (Date.now() - t) + " ms");
JS
node /tmp/serve.mjs > /tmp/ready & for _ in $(seq 60); do [ -s /tmp/ready ] && break; sleep .5; done; echo "2000 keys $(cat /tmp/ready)"
FAILED=0
has() { if grep -qiF -- "$3" <<<"$2"; then echo "PASS $1"; else echo "FAIL $1: $2"; FAILED=1; fi; }
ask() { printf '%b\n' "$1" | radclient -x -r 1 -t 3 "127.0.0.1:${3:-1812}" "${2:-auth}" "${4:-an-access-point-secret}" 2>&1; }
W='User-Name = "020000000077"\nUser-Password = "020000000077"\nCalling-Station-Id = "02-00-00-00-00-77"\nMessage-Authenticator = 0x00'
R=$(ask "$W"); has "a listed device is accepted" "$R" "Access-Accept"; has "on its VLAN" "$R" 'Tunnel-Private-Group-Id:0 = "30"'; has "as an Ethernet VLAN" "$R" "Tunnel-Type:0 = VLAN"
has "a stranger is refused" "$(ask "${W//77/78}")" "Access-Reject"
has "the server answers a check" "$(ask 'Message-Authenticator = 0x00' status)" "Access-Accept"
has "a wrong secret gets silence" "$(ask "$W" auth 1812 wrong-secret-wrong)" "No reply"
has "accounting is acknowledged" "$(ask 'Acct-Status-Type = Start\nAcct-Session-Id = "1"' acct 1813)" "Accounting-Response"
AN=0x7978f506baa16285f4f3f6cee4f425c0bd5e06883e37ede4a8d8e62c03d660ef
FR=0x0103007502010a0000000000000000000145569da57f4b7bf472d7a864ef4781451cae6383fee9fb0ae40c59aa1ce475b7000000000000000000000000000000000000000000000000000000000000000041966b0cd212726961d660472103ade7001630140100000fac040100000fac040100000fac020000
P='User-Name = "3a11223344f5"\nCalling-Station-Id = "3A-11-22-33-44-F5"\nCalled-Station-Id = "02-00-00-00-0A-01:Hotel Guest"\nMessage-Authenticator = 0x00'
S=$(date +%s%N); R=$(ask "$P\nFreeRADIUS-802.1X-Anonce = $AN\nFreeRADIUS-802.1X-EAPoL-Key-Msg = $FR"); E=$(( ($(date +%s%N) - S) / 1000000 ))
has "a guest's handshake finds their key among 2000" "$R" 'Tunnel-Password:0 = "ROOM1207KEYX"'; has "and their VLAN" "$R" 'Tunnel-Private-Group-Id:0 = "120"'; echo "answered in $E ms, client start included"
R=$(ask "$P\nRuckus-DPSK-Anonce = $AN\nRuckus-DPSK-EAPOL-Key-Frame = $FR"); has "Ruckus's fields work too" "$R" "Ruckus-DPSK = 0x00efae672a80aece25"
[ $FAILED = 0 ] && echo ALL-PASS
kill %1; exit $FAILED
