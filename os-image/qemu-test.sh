#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC_IMG="$REPO_ROOT/os-image/live-build-config/live-image-amd64.img"
IMG="$(mktemp -t os-image-grow.XXXXXX)"
SSH_KEY="${1:?usage: qemu-test.sh <path-to-private-key-matching-the-authorized_keys-baked-into-the-image>}"
SERIAL_LOG="$(mktemp)"
SSH_PORT=2222

if [[ ! -f "$SRC_IMG" ]]; then
  echo "error: image not found at $SRC_IMG — run build.sh first" >&2
  exit 1
fi

cleanup() {
  rm -f "$IMG"
  if [[ -f /tmp/os-image-qemu.pid ]]; then
    kill "$(cat /tmp/os-image-qemu.pid)" 2>/dev/null || true
    rm -f /tmp/os-image-qemu.pid
  fi
}
trap cleanup EXIT

# NOTE: boot a copy grown to 24G (partition 1 is 8192 MB, so 24G leaves persistence ~15 GiB, over the 8 GiB check; the built one is 4 GB) so grow-persistence
# has something to grow; the same copy is reused across every reboot below.
echo "==> Copying the image and resizing the copy to 24G"
cp "$SRC_IMG" "$IMG"
qemu-img resize -f raw "$IMG" 24G

# A real Intel machine runs this in minutes. Emulation, as on a Mac, takes far longer.
if [ -w /dev/kvm ]; then ACCEL=(-accel kvm -cpu host -smp 2); else ACCEL=(-accel tcg,tb-size=128); fi
# GUEST_TAP (needs root) puts this machine on the guest port, so the break-in checks can run too.
if [[ -n "${GUEST_TAP:-}" ]]; then GUEST_NET="tap,id=net1,ifname=$GUEST_TAP,script=no,downscript=no"; else GUEST_NET=user,id=net1,restrict=on; fi

STAFF_PORT=()
start_machine() { qemu-system-x86_64 \
  -m "${QEMU_MEMORY:-2048}" "${ACCEL[@]}" \
  -drive file="$IMG",format=raw,if=virtio \
  -netdev user,id=net0,hostfwd=tcp::"$SSH_PORT"-:22 \
  -device virtio-net-pci,netdev=net0 \
  -netdev "$GUEST_NET" \
  -device virtio-net-pci,netdev=net1 \
  -device qemu-xhci -netdev user,id=usb0,restrict=on,net=192.168.42.0/24,dhcpstart=192.168.42.20 -device usb-net,netdev=usb0 \
  "${STAFF_PORT[@]}" \
  -serial file:"$SERIAL_LOG" \
  -display none \
  -monitor tcp:127.0.0.1:4444,server,nowait \
  -daemonize \
  -pidfile /tmp/os-image-qemu.pid
}
echo "==> Booting $IMG under QEMU (serial log: $SERIAL_LOG)"
start_machine

# NOTE: this image's kernel is not configured to mirror console output to
# ttyS0 (confirmed during investigation — the serial log stays empty through
# a fully successful boot, not just a slow one), so grepping the serial log
# for a login prompt never works regardless of how long we wait. SSH
# reachability is used as the boot-readiness signal instead. The syslinux
# boot menu's timeout is set to 5s (config/bootloaders/syslinux/syslinux.cfg
# overrides live-build's own default of `timeout 0`, which means "wait
# forever for a keypress" — confirmed from live-build's stock template —
# and would otherwise hang an unattended boot indefinitely, on real hardware
# as much as under QEMU) so no interaction is needed here either.
# Give up on an appliance that froze, instead of waiting for it forever.
SSH_OPTS=(-i "$SSH_KEY" -p "$SSH_PORT" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=8)

NCS_SOCK=/run/network-config-service/network-config.sock

# NOTE: retrying rather than checking once — is-active only proves the process
# forked, not that Fastify has finished binding its listener on the socket yet
# (and, after a restart, that the startup ruleset apply has finished — the
# daemon applies its nftables ruleset before it starts listening). Usage:
# wait_ncs_health <label>; exits the whole script with diagnostics on failure.
wait_ncs_health() {
  local label="$1" i health
  for i in $(seq 1 12); do
    health=$(ssh "${SSH_OPTS[@]}" root@localhost "curl -sf --unix-socket $NCS_SOCK http://localhost/health" 2>/dev/null || true)
    if echo "$health" | grep -q '"ok":true'; then
      echo "PASS: network-config-service /health OK over its socket ($label) after ~$((i * 5))s"
      return 0
    fi
    sleep 5
  done
  echo "FAIL: network-config-service /health over $NCS_SOCK did not return ok:true after 1 minute ($label)" >&2
  ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u network-config-service --no-pager -l | tail -30; ss -xlnp | grep network-config.sock" >&2 || true
  exit 1
}

# NOTE: proves the original bug is fixed, end to end on real Linux: it runs the
# REAL backend client code (src/network-config-client.ts, undici over a Unix
# socket) inside the REAL backend container, over the bind-mounted socket, against
# the REAL daemon, and requires HTTP 200 with the 6 default ports. Deliberately
# NOT done via the backend's HTTP login + /api/network/ports: on the appliance the
# backend's own server process is currently unreliable for a reason unrelated to
# this path — nothing applies the Prisma schema, so its session-cleanup job hits a
# missing public."CastSession" table and crashes, and `tsx watch` keeps the
# container "Up" with nothing listening (a separate, pre-existing gap). Going
# through the client directly tests exactly what broke — bind mount, socket
# permissions, client transport, daemon — deterministically. Usage:
# check_backend_to_daemon <label>; exits the whole script on failure.
BACKEND_PORTS_EXPECTED=6
check_backend_to_daemon() {
  local label="$1" i out
  for i in $(seq 1 12); do
    out=$(ssh "${SSH_OPTS[@]}" root@localhost 'bash -s' 2>&1 <<'REMOTE' || true
BE=$(docker ps -q --filter name=backend | head -1)
[ -n "$BE" ] || { echo "RESULT error=no-backend-container"; exit 0; }
docker exec "$BE" node -e 'import("./dist/network-config-client.js").then(async (m) => { const r = await m.fetchPorts("/run/network-config-service/network-config.sock"); console.log("RESULT status=" + r.status + " ports=" + (Array.isArray(r.body.ports) ? r.body.ports.length : "none")); await m.closeNetworkConfigAgents(); }).catch((e) => { console.log("RESULT error=" + ((e.cause && e.cause.code) || e.message)); })' 2>&1 | tail -3
REMOTE
)
    if echo "$out" | grep -q "^RESULT status=200 ports=$BACKEND_PORTS_EXPECTED$"; then
      echo "PASS: backend client -> network-config-service over the bind-mounted socket returned 200 with $BACKEND_PORTS_EXPECTED ports ($label, attempt $i)"
      return 0
    fi
    sleep 5
  done
  echo "FAIL: backend client did not get 200 with $BACKEND_PORTS_EXPECTED ports from network-config-service over the socket ($label). Last result: $out" >&2
  ssh "${SSH_OPTS[@]}" root@localhost "docker ps -a; ls -la /run/network-config-service; docker exec \$(docker ps -q --filter name=backend | head -1) ls -la /run/network-config-service" >&2 || true
  exit 1
}

echo "==> Waiting for SSH (up to 6 minutes)"
for i in $(seq 1 72); do
  if ssh "${SSH_OPTS[@]}" root@localhost true 2>/dev/null; then
    echo "==> SSH reachable after ~$((i * 5))s"
    break
  fi
  if [[ "$i" -eq 72 ]]; then
    echo "FAIL: SSH not reachable after 6 minutes. Serial log (likely empty, see NOTE above):" >&2
    cat "$SERIAL_LOG" >&2
    exit 1
  fi
  sleep 5
done

# NOTE: grow-persistence is a oneshot, so a healthy run ends "inactive" with Result=success.
# The persistence mount is found via its label rather than guessed (live-boot mounts it under
# /run/live/persistence/<dev>). Used for the first boot (real grow) and the second (NOCHANGE).
check_grow_persistence() {
  local label="$1" want_nochange="$2" res mnt size
  res=$(ssh "${SSH_OPTS[@]}" root@localhost "systemctl show -p Result -p ActiveState grow-persistence.service" 2>/dev/null || true)
  if ! grep -q "^Result=success" <<<"$res"; then
    echo "FAIL: grow-persistence did not succeed ($label): $res" >&2
    ssh "${SSH_OPTS[@]}" root@localhost "journalctl -b -u grow-persistence --no-pager -l | tail -30" >&2 || true
    exit 1
  fi
  mnt=$(ssh "${SSH_OPTS[@]}" root@localhost "findmnt -no TARGET -S LABEL=persistence | head -1" 2>/dev/null || true)
  size=$(ssh "${SSH_OPTS[@]}" root@localhost "df --output=size -B1 '$mnt' | tail -1 | tr -d ' '" 2>/dev/null || true)
  if [[ -z "$mnt" || ! "$size" =~ ^[0-9]+$ || "$size" -le 8589934592 ]]; then
    echo "FAIL: persistence mount '$mnt' is '$size' bytes, expected > 8 GiB ($label)" >&2
    exit 1
  fi
  echo "PASS: grow-persistence succeeded and $mnt is $size bytes ($label)"
  if [[ "$want_nochange" == nochange ]]; then
    ssh "${SSH_OPTS[@]}" root@localhost "journalctl -b -u grow-persistence --no-pager" 2>/dev/null | grep -q NOCHANGE \
      && echo "PASS: grow-persistence logged NOCHANGE ($label)" \
      || { echo "FAIL: grow-persistence did not log NOCHANGE ($label)" >&2; exit 1; }
  fi
}

echo "==> Checking the persistence partition was grown to fill the 24G disk (first boot)"
check_grow_persistence "first boot" grow

echo "==> Checking password authentication is disabled"
ssh "${SSH_OPTS[@]}" root@localhost "sshd -T | grep -i passwordauthentication" | grep -qi "passwordauthentication no" \
  && echo "PASS: password authentication disabled" \
  || { echo "FAIL: password authentication is not disabled" >&2; exit 1; }

# NOTE: this checks the FIX, not just the bug's absence by inference — a
# prior investigation in this branch found live-config's default `user`
# account had automatic console login AND passwordless sudo to root
# (confirmed via `sudo -n id` -> uid=0 at an actual console). The fix
# (lock-down-live-console.service) was verified only by reasoning about its
# ExecStart at the time, not by re-checking a real boot — the same class of
# blind spot as the original is-enabled-vs-is-active bug. Checking for real
# here: the account must not exist, and its sudoers grant must be gone.
echo "==> Checking live-config's default console account was removed"
if ssh "${SSH_OPTS[@]}" root@localhost "id user" 2>/dev/null; then
  echo "FAIL: the 'user' account still exists — console lockdown did not run or failed" >&2
  exit 1
fi
echo "PASS: 'user' account does not exist"
ssh "${SSH_OPTS[@]}" root@localhost "test ! -e /etc/sudoers.d/live" \
  && echo "PASS: /etc/sudoers.d/live grant file does not exist" \
  || { echo "FAIL: /etc/sudoers.d/live still exists" >&2; exit 1; }

# systemd breaks a loop by leaving out a service, and not the same one on every boot.
check_start_order() {
  local loops; loops=$(ssh "${SSH_OPTS[@]}" root@localhost 'journalctl -b --no-pager -o cat > /tmp/boot.log && [ -s /tmp/boot.log ] && { grep -i "ordering cycle" /tmp/boot.log || true; }; r=$?; rm -f /tmp/boot.log; exit $r' 2>/dev/null) || { echo "FAIL: could not read the start-up log ($1)" >&2; exit 1; }
  [ -z "$loops" ] && echo "PASS: no service waits for itself ($1)" || { echo "FAIL: start-up loop ($1): $loops" >&2; exit 1; }
}
check_start_order "first boot"

# NOTE: is-enabled only proves the unit is configured to start, not that it
# stayed running — a unit whose ExecStart dies instantly (e.g. a missing
# runtime dependency) still reports "enabled" while Restart=on-failure
# crash-loops it forever. is-active plus a real request against the
# service's own health endpoint (over its Unix socket) is what actually
# proves it's alive.
echo "==> Checking network-config-service is active and serving"
ssh "${SSH_OPTS[@]}" root@localhost "systemctl is-active network-config-service" | grep -q "^active$" \
  && echo "PASS: network-config-service active" \
  || { echo "FAIL: network-config-service not active" >&2; ssh "${SSH_OPTS[@]}" root@localhost "systemctl status network-config-service --no-pager -l" >&2 || true; exit 1; }
wait_ncs_health "at boot"

echo "==> Checking the gateway connection test (the emulator's own router answers pings)"
REACH=$(ssh "${SSH_OPTS[@]}" root@localhost "curl -s --unix-socket $NCS_SOCK -H 'content-type: application/json' -d '{\"target\":\"10.0.2.2\"}' http://localhost/reach" 2>/dev/null || true)
[[ "$REACH" == *'"received":4'*'"hops":["10.0.2.2"]'* ]] && echo "PASS: the gateway connection test gets replies and a route" \
  || { echo "FAIL: connection test answered '$REACH'" >&2; exit 1; }

echo "==> Checking device-manager is active and serving, and hotelctl works"
DM_OK=""
for i in $(seq 1 12); do
  if ssh "${SSH_OPTS[@]}" root@localhost "curl -sf --unix-socket /run/device-manager/device-manager.sock http://localhost/health" 2>/dev/null | grep -q '"ok":true'; then
    DM_OK=1; break
  fi
  sleep 5
done
[ -n "$DM_OK" ] && echo "PASS: device-manager /health OK over its socket" \
  || { echo "FAIL: device-manager /health did not answer" >&2; ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u device-manager --no-pager -l | tail -30" >&2 || true; exit 1; }
SHELL_SAID=$(ssh "${SSH_OPTS[@]}" root@localhost "python3 -" 2>/dev/null <<'EOF' || true
import base64, http.client, json, os, signal, socket, stat
signal.alarm(60)
P = "/run/os-shell/shell.sock"
def ask(method, path, body=None):
    c = http.client.HTTPConnection("localhost", timeout=20); c.sock = socket.socket(socket.AF_UNIX); c.sock.settimeout(20); c.sock.connect(P)
    c.request(method, path, body and json.dumps(body)); return c.getresponse()
key = json.loads(ask("POST", "/shells?owner=t", {"cols": 80, "rows": 24}).read())["id"]
out, text = ask("GET", f"/shells/{key}/output?owner=t"), ""
ask("POST", f"/shells/{key}/input?owner=t", {"text": 'touch /etc/shell-check && rm /etc/shell-check && systemctl is-active portal-service && docker ps -q >/dev/null && command -v journalctl lsof htop strace tcpdump nmap dig netstat git vim man sudo crontab smartctl hotelctl >/dev/null && lsof -p 1 >/dev/null && echo "uid=$(id -u) all=works"\r'}).read()
while "uid=0 all=works" not in text: text += base64.b64decode(json.loads(out.readline()).get("data", "")).decode(errors="replace")
ask("DELETE", f"/shells/{key}?owner=t").read()
print("root", oct(stat.S_IMODE(os.stat(P).st_mode)), oct(stat.S_IMODE(os.stat("/run/os-shell").st_mode)))
EOF
)
[ "$SHELL_SAID" = "root 0o600 0o700" ] && echo "PASS: the console's shell has full control of the device, and only root can reach it" \
  || { echo "FAIL: the console's shell said '$SHELL_SAID'" >&2; ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u os-shell --no-pager -l | tail -20" >&2 || true; exit 1; }
ssh "${SSH_OPTS[@]}" root@localhost "hotelctl summary --json" | grep -q '"total"' \
  && echo "PASS: hotelctl summary" \
  || { echo "FAIL: hotelctl summary" >&2; exit 1; }
ssh "${SSH_OPTS[@]}" root@localhost "command -v adb" >/dev/null \
  && echo "PASS: adb installed" \
  || { echo "FAIL: adb missing from the image" >&2; exit 1; }

echo "==> Checking portal-service: guest DHCP/DNS, sign-in redirect, allowlist and speed limits"
# The second, isolated QEMU NIC becomes port2 (= HOTSPOT), so the guest network exists here.
PS_SOCK=/run/portal-service/portal.sock
PS_OK=""
for i in $(seq 1 12); do
  if ssh "${SSH_OPTS[@]}" root@localhost "curl -sf --unix-socket $PS_SOCK http://localhost/health" 2>/dev/null | grep -q '"ok":true'; then
    PS_OK=1; break
  fi
  sleep 5
done
[ -n "$PS_OK" ] && echo "PASS: portal-service /health OK over its socket" \
  || { echo "FAIL: portal-service /health did not answer" >&2; ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u portal-service --no-pager -l | tail -30" >&2 || true; exit 1; }
SETUP_ERR=$(ssh "${SSH_OPTS[@]}" root@localhost "journalctl -b -u portal-service --no-pager | grep -E 'setup failed|restore failed'" 2>/dev/null || true)
[ -z "$SETUP_ERR" ] && echo "PASS: portal-service started without setup errors" \
  || { echo "FAIL: portal-service logged a setup error: $SETUP_ERR" >&2; exit 1; }
BLOCK=$(ssh "${SSH_OPTS[@]}" root@localhost "systemctl show -p Result -p ActiveState portal-block.service" 2>/dev/null || true)
grep -q "^Result=success" <<<"$BLOCK" && grep -q "^ActiveState=active" <<<"$BLOCK" \
  && echo "PASS: guest forwarding was blocked at boot (portal-block.service ran)" \
  || { echo "FAIL: portal-block.service did not run" >&2; ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u portal-block --no-pager -l | tail -20" >&2 || true; exit 1; }
ssh "${SSH_OPTS[@]}" root@localhost "nft list table inet hotelgw_portal" >/dev/null 2>&1 \
  && echo "PASS: portal table inet hotelgw_portal loaded" \
  || { echo "FAIL: no inet hotelgw_portal table" >&2; ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u portal-service --no-pager -l | tail -30" >&2 || true; exit 1; }
DNSMASQ=$(ssh "${SSH_OPTS[@]}" root@localhost "ss -lnup | grep dnsmasq" 2>/dev/null || true)
if echo "$DNSMASQ" | grep -q "10.10.20.1:53 " && echo "$DNSMASQ" | grep -q ":67 "; then
  echo "PASS: dnsmasq serves DNS on 10.10.20.1 and DHCP on the guest port"
else
  echo "FAIL: dnsmasq is not serving the guest port:" >&2; echo "$DNSMASQ" >&2
  ssh "${SSH_OPTS[@]}" root@localhost "systemctl status dnsmasq --no-pager -l | tail -20" >&2 || true; exit 1
fi
REDIRECT=$(ssh "${SSH_OPTS[@]}" root@localhost "curl -s -o /dev/null -w '%{http_code} %{redirect_url}' http://10.10.20.1:8080/hotspot-detect.html" 2>/dev/null || true)
[[ "$REDIRECT" == "302 http://10.10.20.1:5173/?view=portal" ]] && echo "PASS: responder redirects probes to the portal" \
  || { echo "FAIL: responder answered '$REDIRECT'" >&2; exit 1; }
# The appliance's own backend pushes its (empty) list every 60 s and would overwrite the test
# entry mid-check: freeze it for these checks if it's already up.
ssh "${SSH_OPTS[@]}" root@localhost 'B=$(docker ps -q --filter name=backend); [ -z "$B" ] || docker pause $B' >/dev/null 2>&1 || true
ssh "${SSH_OPTS[@]}" root@localhost "curl -sf -X PUT --unix-socket $PS_SOCK -H 'content-type: application/json' -d '{\"entries\":[{\"mac\":\"02:00:0a:0a:14:25\",\"ip\":\"10.10.20.37\",\"downKbps\":10000,\"upKbps\":5000}]}' http://localhost/allowlist" \
  || { echo "FAIL: PUT /allowlist was refused" >&2; ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u portal-service --no-pager -l | tail -30" >&2 || true; exit 1; }
ALLOWED=$(ssh "${SSH_OPTS[@]}" root@localhost "nft list set inet hotelgw_portal allowed; tc class show dev port2; tc class show dev ifb-guest" 2>/dev/null || true)
if echo "$ALLOWED" | grep -q "02:00:0a:0a:14:25 . 10.10.20.37" && echo "$ALLOWED" | grep -q "class htb 1:25 .*rate 10Mbit" && echo "$ALLOWED" | grep -q "class htb 1:25 .*rate 5Mbit"; then
  echo "PASS: allowlist loaded into nftables and the device has 10/5 Mbit classes"
else
  echo "FAIL: allowlist or shaping missing:" >&2; echo "$ALLOWED" >&2; exit 1
fi
# Allowed devices (printers, phones) without a fixed IP are found by the address they lease.
LEASES=/var/lib/portal-service/dnsmasq.leases
FOUND=$(ssh "${SSH_OPTS[@]}" root@localhost "echo '9999999999 02:00:0a:0a:14:50 10.10.20.80 printer *' >> $LEASES; curl -s --unix-socket $PS_SOCK 'http://localhost/lookup?mac=02:00:0A:0A:14:50'; sed -i '/02:00:0a:0a:14:50/d' $LEASES" 2>/dev/null || true)
[[ "$FOUND" == '{"ip":"10.10.20.80"}' ]] && echo "PASS: portal-service finds the guest IP an allowed device leases" \
  || { echo "FAIL: MAC lookup answered '$FOUND'" >&2; exit 1; }

echo "==> Checking security-service: off by default, app rules start the engine, off removes it"
# App rules only: the threat list needs internet access and more memory than this machine has.
SEC=$(ssh "${SSH_OPTS[@]}" root@localhost 'bash -s' <<'EOF' 2>/dev/null || true
api() { curl -s -m 20 --unix-socket /run/security-service/security.sock "$@"; }
state() { api http://localhost/status | grep -o '"state":"[a-z]*","applying":[a-z]*'; }
wait_for() { for i in $(seq 60); do [ "$(state)" = "\"state\":\"$1\",\"applying\":false" ] && return 0; sleep 2; done; return 1; }
queues() { nft list table inet hotelgw_security 2>/dev/null | grep -c queue; }
for i in $(seq 12); do api http://localhost/health | grep -q '"ok":true' && break; sleep 5; done
api http://localhost/health | grep -q '"ok":true' && echo health
wait_for off && [ "$(queues)" = 0 ] && ! systemctl is-active --quiet security-engine && echo idle
api -X PUT -H 'content-type: application/json' -d '{"networks":{"port2":{"mode":"block","apps":["netflix"],"sites":[]}}}' http://localhost/policy >/dev/null
wait_for running && [ "$(queues)" -gt 0 ] && [ "$(ps -o user= -C Suricata-Main | sort -u)" = security-engine ] && echo running
api -X PUT -H 'content-type: application/json' -d '{"traffic":true,"tls":{"networks":["port5"]}}' http://localhost/policy >/dev/null
for i in $(seq 60); do api http://localhost/status | grep -q '"tls":{"state":"running"' && break; sleep 2; done
# The opener can connect before its firewall rules are in place, so name what is missing and give it time.
missing() {
  [ "$(state)" = '"state":"running","applying":false' ] || echo not-applied
  [ "$(ps -o user= -p "$(systemctl show -p MainPID --value security-tls)" | tr -d ' ')" = security-tls ] || echo own-user
  nft list table inet hotelgw_security | grep -q 'tproxy ip to 127.0.0.1:9443' || echo firewall-rule
  ip rule show priority 90 | grep -q fwmark || echo routing-rule
  api http://localhost/certificate | grep -q 'BEGIN CERTIFICATE' || echo certificate
  conntrack -L -f ipv4 >/dev/null 2>&1 || echo connection-list
}
for i in $(seq 30); do
  LEFT=$(missing); [ -z "$LEFT" ] && break
  echo "SSL inspection, look $i, not ready:" $LEFT | logger -t security-check
  sleep 2
done
[ -z "$LEFT" ] && echo opened || printf 'no-%s\n' $LEFT
api -X PUT -H 'content-type: application/json' -d '{}' http://localhost/policy >/dev/null
wait_for off && [ "$(queues)" = 0 ] && ! systemctl is-active --quiet security-engine && ! systemctl is-active --quiet security-tls.socket && echo stopped
EOF
)
[ "$(echo $SEC)" = "health idle running opened stopped" ] && echo "PASS: security-service is off by default, inspects when an app is blocked, opens HTTPS for a staff network, and stops cleanly" \
  || { echo "FAIL: security-service only reached '$(echo $SEC)'" >&2; ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u security-service -u security-engine -u security-tls --no-pager -l | tail -40; journalctl -t security-check --no-pager -o cat" >&2 || true; exit 1; }
ssh "${SSH_OPTS[@]}" root@localhost "journalctl -t security-check --no-pager -o cat" 2>/dev/null || true
# The backend can start during or just after the check above and then empties the list, so wait for it before freezing it.
ssh "${SSH_OPTS[@]}" root@localhost 'for i in $(seq 90); do B=$(docker ps -q --filter name=backend); [ -z "$B" ] || break; sleep 2; done; docker pause $B; docker inspect -f "backend frozen: {{.State.Paused}}" $B' 2>/dev/null || true
ssh "${SSH_OPTS[@]}" root@localhost "curl -sf -X PUT --unix-socket $PS_SOCK -H 'content-type: application/json' -d '{\"entries\":[{\"mac\":\"02:00:0a:0a:14:25\",\"ip\":\"10.10.20.37\",\"downKbps\":10000,\"upKbps\":5000}]}' http://localhost/allowlist" \
  || { echo "FAIL: PUT /allowlist was refused before re-applying ports" >&2; exit 1; }
ssh "${SSH_OPTS[@]}" root@localhost "curl -sf -X PUT --unix-socket $NCS_SOCK -H 'content-type: application/json' -d '{\"role\":\"HOTSPOT\",\"mode\":\"ACCESS\",\"vlanIds\":[20]}' http://localhost/ports/port2" >/dev/null \
  || { echo "FAIL: re-applying port2 via network-config-service failed" >&2; exit 1; }
# Up to 3 looks, each reported, to tell a real gap in the set from a failed ssh call.
KEPT=""
for try in 1 2 3; do
  SET=$(ssh "${SSH_OPTS[@]}" root@localhost "nft list set inet hotelgw_portal allowed" 2>&1); RC=$?
  if grep -q "02:00:0a:0a:14:25 . 10.10.20.37" <<<"$SET"; then KEPT=$try; break; fi
  echo "re-apply check, look $try: ssh exit $RC, entry missing:" >&2; echo "$SET" | tail -8 >&2
  sleep 2
done
if [ "$KEPT" = 1 ]; then
  echo "PASS: re-applying network ports keeps signed-in guests"
else
  if [ -n "$KEPT" ]; then
    echo "FAIL: allowlist entry was missing right after re-applying ports and came back on look $KEPT" >&2
  else
    echo "FAIL: re-applying network ports cleared the portal allowlist" >&2
  fi
  ssh "${SSH_OPTS[@]}" root@localhost "docker ps --format '{{.Names}} {{.Status}}'; journalctl -u portal-service -u network-config-service --no-pager -l | tail -40" >&2 || true
  exit 1
fi
ssh "${SSH_OPTS[@]}" root@localhost "curl -sf -X PUT --unix-socket $PS_SOCK -H 'content-type: application/json' -d '{\"entries\":[]}' http://localhost/allowlist" \
  || { echo "FAIL: clearing the test allowlist failed" >&2; exit 1; }
ssh "${SSH_OPTS[@]}" root@localhost 'B=$(docker ps -q --filter name=backend --filter status=paused); [ -z "$B" ] || docker unpause $B' >/dev/null 2>&1 || true

# NOTE: QEMU gives the VM two virtio NICs (WAN and an isolated guest NIC), so the udev rule
# (70-hotelgw-ports.rules) must have renamed them port1 (= WAN) and port2 (= HOTSPOT): the whole
# port model and firewall are keyed on port1..port6.
echo "==> Checking iptv-probe is active and answering on its socket"
IP_OK=""
IP_LAST=""
for i in $(seq 1 12); do
  # Keep the last attempt's output and ssh errors so a failure says why.
  IP_LAST=$(ssh "${SSH_OPTS[@]}" root@localhost "systemctl is-active iptv-probe && test -S /run/iptv-probe/probe.sock && curl -sf --unix-socket /run/iptv-probe/probe.sock http://localhost/results" 2>&1 || true)
  if echo "$IP_LAST" | grep -q '"results"'; then
    IP_OK=1; break
  fi
  sleep 5
done
[ -n "$IP_OK" ] && echo "PASS: iptv-probe is active and /results answers over its socket" \
  || { echo "FAIL: iptv-probe is not active or its socket did not answer. Last attempt:" >&2; echo "$IP_LAST" | tail -20 >&2; ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u iptv-probe --no-pager -l | tail -30" >&2 || true; exit 1; }

echo "==> Checking iptv-hls is active, answering on its socket, and ffmpeg runs"
HLS_OK=""
HLS_LAST=""
for i in $(seq 1 12); do
  # Keep the last attempt's output and ssh errors so a failure says why.
  HLS_LAST=$(ssh "${SSH_OPTS[@]}" root@localhost "systemctl is-active iptv-hls && test -S /run/iptv-hls/hls.sock && curl -sf --unix-socket /run/iptv-hls/hls.sock http://localhost/status && echo && ffmpeg -version | head -1" 2>&1 || true)
  if echo "$HLS_LAST" | grep -q '"max"' && echo "$HLS_LAST" | grep -q '^ffmpeg version'; then
    HLS_OK=1; break
  fi
  sleep 5
done
[ -n "$HLS_OK" ] && echo "PASS: iptv-hls is active, /status answers over its socket and ffmpeg runs" \
  || { echo "FAIL: iptv-hls is not active, its socket did not answer, or ffmpeg is missing. Last attempt:" >&2; echo "$HLS_LAST" | tail -20 >&2; ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u iptv-hls --no-pager -l | tail -30" >&2 || true; exit 1; }

echo "==> Checking headend-service answers and its receiver program is installed"
HE_LAST=$(ssh "${SSH_OPTS[@]}" root@localhost 'for i in $(seq 12); do curl -sf --unix-socket /run/headend-service/headend.sock http://localhost/status && break; sleep 5; done; [ "$(stat -c %a:%u /run/headend-service/headend.sock)" = 600:0 ] && command -v dvblast dvblastctl dvb-fe-tool' 2>&1 || true)
echo "$HE_LAST" | grep -qE '"engine":"[^"]+"' && echo "$HE_LAST" | grep -q dvb-fe-tool \
  && echo "PASS: headend-service answers on its root-only socket and finds its receiver program" \
  || { echo "FAIL: headend-service did not answer or its programs are missing:" >&2; echo "$HE_LAST" | tail -20 >&2; ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u headend-service --no-pager -l | tail -30" >&2 || true; exit 1; }

echo "==> Checking hotel-multicast runs and reports"
ssh "${SSH_OPTS[@]}" root@localhost 'for i in $(seq 12); do systemctl is-active --quiet hotel-multicast && grep -q "\"channels\"" /run/hotel-multicast/status.json && exit 0; sleep 5; done; exit 1' \
  && echo "PASS: hotel-multicast is active and writes its report" \
  || { echo "FAIL: hotel-multicast is not running:" >&2; ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u hotel-multicast --no-pager -l | tail -30" >&2 || true; exit 1; }

echo "==> Checking the pretend guest gets a network space of its own with the few rights its service has"
ssh "${SSH_OPTS[@]}" root@localhost 'systemd-run -q --wait --pipe -p CapabilityBoundingSet=CAP_NET_ADMIN -p NoNewPrivileges=yes unshare --user --keep-caps --net ip link set lo up' \
  && echo "PASS: the pretend guest can start on this kernel" \
  || { echo "FAIL: this kernel refuses the pretend guest its own network space" >&2; exit 1; }

echo "==> Checking hotel-guest-check runs and reports"
ssh "${SSH_OPTS[@]}" root@localhost 'for i in $(seq 50); do systemctl is-active --quiet hotel-guest-check && grep -q "\"networks\"" /run/hotel-guest-check/status.json && exit 0; sleep 5; done; exit 1' \
  && echo "PASS: hotel-guest-check is active and writes its report" \
  || { echo "FAIL: hotel-guest-check is not running:" >&2; ssh "${SSH_OPTS[@]}" root@localhost "cat /run/hotel-guest-check/status.json; journalctl -u hotel-guest-check --no-pager -l | tail -30" >&2 || true; exit 1; }

echo "==> Checking a network adapter on USB is port7, stays closed until it is chosen, and can carry a line"
ssh "${SSH_OPTS[@]}" root@localhost 'set -e
  test "$(cat /sys/class/net/port7/address)"; readlink -f /sys/class/net/port7/device | grep -q /usb
  test -z "$(ip -o addr show port7)"; if nft list table inet hotelgw | grep -q port7; then exit 1; fi
  command -v usb_modeswitch; for m in rndis_host cdc_ether cdc_ncm; do modinfo -n $m; done
  printf "[Match]\nName=port7\n\n[Network]\nDHCP=ipv4\nLinkLocalAddressing=no\nIPv6AcceptRA=no\n\n[DHCPv4]\nRouteTable=12407\n" > /run/systemd/network/05-usb-test.network
  networkctl reload; for i in $(seq 20); do ip -4 -br addr show port7 | grep -q 192.168.42.20 && break; sleep 1; done
  ip -4 -br addr show port7 | grep -q 192.168.42.20; ip route show table 12407 | grep -q 192.168.42.0/24
  printf "[Match]\nName=port7\n\n[Network]\nLinkLocalAddressing=no\nIPv6AcceptRA=no\n" > /run/systemd/network/05-usb-test.network; networkctl reload; sleep 3; test -z "$(ip -o addr show port7)"
  rm /run/systemd/network/05-usb-test.network; networkctl reload' \
  && echo "PASS: a USB network adapter is named port7, closed by default, and gets an address when it is used" \
  || { echo "FAIL: the USB network adapter is not ready:" >&2; ssh "${SSH_OPTS[@]}" root@localhost "ip -br addr; networkctl status port7 --no-pager; dmesg | grep -iE 'usb|cdc|rndis' | tail -20" >&2 || true; exit 1; }

echo "==> Checking FreeRADIUS is ready for device sign-in and off until it is needed"
ssh "${SSH_OPTS[@]}" root@localhost 'set -e
  test -x /usr/sbin/freeradius; getent passwd freerad >/dev/null; test "$(systemctl is-enabled freeradius || true)" = masked; ! pgrep -x freeradius
  test -d /run/portal-signin
  body() { printf "{\"on\":%s,\"ssid\":\"Boot\",\"clients\":[],\"keys\":[],\"devices\":[],\"unknown\":null,\"accounts\":[{\"id\":\"0a1b2c3d4e5f\",\"name\":\"boot\",\"password\":\"BootTestPassword1\",\"vlan\":null}]}" "$1"; }
  put() { body "$1" | curl -fsS --unix-socket /run/portal-service/portal.sock -X PUT -H "content-type: application/json" -d @- http://localhost/access >/dev/null; }
  put true; for i in $(seq 20); do pgrep -x -u freerad freeradius >/dev/null && break; sleep 1; done; pgrep -x -u freerad freeradius
  put false; sleep 4; ! pgrep -x freeradius' \
  && echo "PASS: FreeRADIUS starts under its own user when devices sign in, and stops after" \
  || { echo "FAIL: device sign-in is not ready:" >&2; ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u portal-service --no-pager -l | tail -30; ls -la /run/portal-signin" >&2 || true; exit 1; }

echo "==> Checking IPsec links can be made: the kernel's interface type, the settings reader and staying off until there is a link"
ssh "${SSH_OPTS[@]}" root@localhost 'set -e
  ip link add ipsec50 type xfrm if_id 1050 && ip link del ipsec50
  test "$(systemctl is-enabled strongswan)" = enabled && ! systemctl is-active --quiet strongswan
  printf "connections {\n boot { version = 2\n remote_addrs = 192.0.2.1\n if_id_in = 1050\n local { auth = psk\n }\n remote { auth = psk\n }\n children { net { remote_ts = 192.0.2.0/24\n } } }\n}\n" > /etc/network-config-service/ipsec.conf
  systemctl restart strongswan; swanctl --list-conns | grep -q "^boot:"
  rm /etc/network-config-service/ipsec.conf; systemctl stop strongswan' \
  && echo "PASS: IPsec works on this kernel and is off without a link" \
  || { echo "FAIL: IPsec is not ready:" >&2; ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u strongswan --no-pager -l | tail -30; dmesg | grep -i apparmor | tail -5" >&2 || true; exit 1; }

echo "==> Checking OSPF and BGP can start, read the gateway's settings and stay off until there is another router"
ssh "${SSH_OPTS[@]}" root@localhost 'set -e
  test "$(systemctl is-enabled frr)" = enabled && ! systemctl is-active --quiet frr
  printf "router ospf\n ospf router-id 192.0.2.7\n passive-interface default\nexit\nrouter bgp 65010\n bgp router-id 192.0.2.7\nexit\n" > /etc/network-config-service/frr.conf; chmod 600 /etc/network-config-service/frr.conf
  systemctl restart frr; vtysh -c "show ip ospf" | grep -q 192.0.2.7; vtysh -c "show running-config" | grep -q "router bgp 65010"
  ! ss -Hltn | grep -E ":26[0-9][0-9]" | grep -qv 127.0.0.1
  rm /etc/network-config-service/frr.conf; systemctl stop frr; ! pgrep -x zebra' \
  && echo "PASS: OSPF and BGP start with the gateway's settings and are off without another router" \
  || { echo "FAIL: dynamic routing is not ready:" >&2; ssh "${SSH_OPTS[@]}" root@localhost "ls -la /etc/frr; journalctl -u frr --no-pager -l | tail -30" >&2 || true; exit 1; }

echo "==> Checking iptv-hls falls back to software conversion (no render node in QEMU) and vainfo runs"
HLS_ENC=$(ssh "${SSH_OPTS[@]}" root@localhost "curl -sf --unix-socket /run/iptv-hls/hls.sock http://localhost/status" 2>/dev/null || true)
if echo "$HLS_ENC" | grep -q '"encoder":"software"' && echo "$HLS_ENC" | grep -qE '"encoderReason":"[^"]+"' \
  && ssh "${SSH_OPTS[@]}" root@localhost "command -v vainfo" >/dev/null 2>&1; then
  echo "PASS: iptv-hls reports the software encoder with a reason, and vainfo runs"
else
  echo "FAIL: expected encoder software with an encoderReason and a working vainfo, got:" >&2; echo "$HLS_ENC" >&2; exit 1
fi

echo "==> Checking the NIC was renamed to its stable port name"
LINKS=$(ssh "${SSH_OPTS[@]}" root@localhost "ip -br link" 2>/dev/null || true)
if echo "$LINKS" | grep -q "^port1 " && ! echo "$LINKS" | grep -q "^eth"; then
  echo "PASS: NIC is port1, no ethN left"
else
  echo "FAIL: expected port1 and no ethN, got:" >&2; echo "$LINKS" >&2; exit 1
fi

# NOTE: systemd-networkd must be the only network manager (hook 0014 purges ifupdown/dhclient),
# and DNS must come from systemd-resolved, fed by networkd's DHCP lease.
echo "==> Checking systemd-networkd is the only network manager and DNS comes from its lease"
ssh "${SSH_OPTS[@]}" root@localhost "! dpkg -s ifupdown >/dev/null 2>&1 && ! dpkg -s isc-dhcp-client >/dev/null 2>&1 && ! pgrep -x dhclient" >/dev/null \
  && echo "PASS: ifupdown/dhclient not installed or running" \
  || { echo "FAIL: ifupdown or dhclient still present" >&2; exit 1; }
NETWORKD=$(ssh "${SSH_OPTS[@]}" root@localhost "networkctl status port1 --no-pager" 2>/dev/null || true)
if echo "$NETWORKD" | grep -q "Network File: /etc/systemd/network/10-port1.network" && echo "$NETWORKD" | grep -q "(DHCP4"; then
  echo "PASS: networkd manages port1 from 10-port1.network with a DHCP lease"
else
  echo "FAIL: networkd is not managing port1 with a DHCP lease:" >&2; echo "$NETWORKD" >&2; exit 1
fi
RESOLV=$(ssh "${SSH_OPTS[@]}" root@localhost "readlink /etc/resolv.conf; resolvectl dns port1" 2>/dev/null || true)
if echo "$RESOLV" | grep -q "^../run/systemd/resolve/stub-resolv.conf$" && echo "$RESOLV" | grep -qE "port1\): [0-9]"; then
  echo "PASS: /etc/resolv.conf is resolved's stub and port1 has DNS from its lease"
else
  echo "FAIL: DNS not wired through systemd-resolved:" >&2; echo "$RESOLV" >&2; exit 1
fi

echo "==> Checking the iptv-hls socket is owner-only (0600, root)"
HLS_STAT=$(ssh "${SSH_OPTS[@]}" root@localhost "stat -c '%a %U' /run/iptv-hls/hls.sock" 2>/dev/null || true)
if [[ "$HLS_STAT" == "600 root" ]]; then
  echo "PASS: /run/iptv-hls/hls.sock is mode 600 owned by root"
else
  echo "FAIL: /run/iptv-hls/hls.sock should be 600 root, got: '$HLS_STAT'" >&2; exit 1
fi

# NOTE: the backend container runs as root, so a regression to a world-writable socket would
# still pass every functional check; assert the mode/owner explicitly (root-only, 0600).
echo "==> Checking the daemon's socket is owner-only (0600, root)"
SOCK_STAT=$(ssh "${SSH_OPTS[@]}" root@localhost "stat -c '%a %U' $NCS_SOCK" 2>/dev/null || true)
if [[ "$SOCK_STAT" == "600 root" ]]; then
  echo "PASS: $NCS_SOCK is mode 600 owned by root"
else
  echo "FAIL: expected '600 root' for $NCS_SOCK, got '$SOCK_STAT'" >&2
  exit 1
fi

# NOTE: proves the daemon applies its nftables baseline on its own at start
# (persisted-or-default ruleset), with no operator/CMS interaction — the whole
# point of the fix: before it, a fresh appliance had NO firewall until someone
# configured a port. `nft list ruleset` runs as root over SSH on the VM.
echo "==> Checking a baseline nftables ruleset is applied before any operator configuration"
BASELINE_RULESET=$(ssh "${SSH_OPTS[@]}" root@localhost "nft list ruleset" 2>/dev/null || true)
if echo "$BASELINE_RULESET" | grep -q "table inet hotelgw {" && echo "$BASELINE_RULESET" | grep -q "table ip hotelgw_nat {"; then
  echo "PASS: baseline nftables ruleset (table inet hotelgw + table ip hotelgw_nat) present at boot"
else
  echo "FAIL: no hotelgw nftables table found before any CMS interaction" >&2
  echo "$BASELINE_RULESET" >&2
  exit 1
fi

# NOTE: 8 minutes was not enough on a genuinely cold first boot — loading all
# 5 Docker image tarballs (~2.6GB total) via the devicemapper storage driver
# under amd64 emulation is slow. Confirmed by direct observation: a cold boot
# was still mid-way through `docker load db.tar` (the last of 5) at the
# 8-minute mark. 20 minutes gives real headroom; a warm boot (state already
# persisted from a prior run) completes in under 2 minutes.
echo "==> Waiting for app containers (up to 20 minutes, first boot loads+starts them)"
for i in $(seq 1 240); do
  RUNNING=$(ssh "${SSH_OPTS[@]}" root@localhost "docker ps --format '{{.Names}}' | wc -l" || echo 0)
  if [[ "$RUNNING" -ge 5 ]]; then
    echo "==> All 5 containers running after ~$((i * 5))s"
    break
  fi
  if [[ "$i" -eq 240 ]] || ssh "${SSH_OPTS[@]}" root@localhost "systemctl is-failed --quiet casting-platform-load-images"; then
    echo "FAIL: fewer than 5 containers running after ~$((i * 5))s (got $RUNNING)" >&2
    ssh "${SSH_OPTS[@]}" root@localhost "docker ps -a; docker images --no-trunc; df -h / /var/lib/docker; journalctl --no-pager -n 40 -u casting-platform-load-images -u casting-platform" >&2 || true
    exit 1
  fi
  sleep 5
done

# NOTE: retrying rather than checking once — confirmed by direct observation
# that `docker ps` reporting 5 "Up" containers doesn't mean the stack is
# actually stable yet. docker-compose has no health-check-aware
# `depends_on`, so backend/cms/tv-landing/casting-proxy can start racing
# postgres, crash, and get cycled by `restart: unless-stopped` a few times
# before settling — a real, reproduced startup race, not a hang. It
# self-heals within about 2-3 minutes.
echo "==> Checking backend health endpoint (up to 3 minutes, allowing for restart-policy startup races)"
for i in $(seq 1 36); do
  HEALTH=$(ssh "${SSH_OPTS[@]}" root@localhost "curl -sf localhost:4000/health" 2>/dev/null || true)
  if echo "$HEALTH" | grep -q '"ok":true'; then
    echo "PASS: backend /health OK after ~$((i * 5))s"
    break
  fi
  if [[ "$i" -eq 36 ]]; then
    echo "FAIL: backend /health did not return ok:true after 3 minutes" >&2
    ssh "${SSH_OPTS[@]}" root@localhost "docker ps -a; docker logs casting-platform_backend_1 --tail 40" >&2 || true
    exit 1
  fi
  sleep 5
done

echo "==> Checking the real backend client reaches network-config-service over the bind-mounted socket (fetchPorts inside the backend container)"
check_backend_to_daemon "initial"

echo "==> Checking what the console's command line reads and restarts"
CLI=$(ssh "${SSH_OPTS[@]}" root@localhost 'bash -s' <<'EOF' 2>/dev/null || true
ask() { curl -s -m 40 --unix-socket /run/device-status/status.sock "$@"; }
up() { ask http://x/services | grep -o "{\"id\":\"$1\"[^}]*}" | grep -q '"state":"running"'; }
up backend && up portal-service && up nftables && up db && echo services
P=$(ask http://x/processes); grep -q '"owner":"backend"' <<<"$P" && grep -q '"owner":"device-status"' <<<"$P" && grep -q '"place":"/"' <<<"$P" && echo processes
n=0; for s in backend device-status kernel system; do ask "http://x/logs?service=$s&lines=5" | grep -q '"lines":\["' && n=$((n + 1)); done; [ $n = 4 ] && echo logs
post() { ask -X POST -o /dev/null -w '%{http_code}' "http://x/services/$1/restart"; }
[ "$(post nftables)$(post db)$(post nothing)" = 409409409 ] && echo refused
old=$(systemctl show -p MainPID --value iptv-probe); box=$(docker inspect -f '{{.State.StartedAt}}' casting-platform_tv-landing_1)
[ "$(post iptv-probe)$(post iptv-probe)$(post tv-landing)" = 200409200 ] && for i in $(seq 30); do sleep 2
  new=$(systemctl show -p MainPID --value iptv-probe); [ "$new" != 0 ] && [ "$new" != "$old" ] && [ "$(docker inspect -f '{{.State.StartedAt}}' casting-platform_tv-landing_1)" != "$box" ] && up iptv-probe && up tv-landing && curl -sf -m 5 -o /dev/null http://localhost:5173/ && echo restarted && break
done
EOF
)
[ "$(echo $CLI)" = "services processes logs refused restarted" ] && echo "PASS: the command line sees services, processes and logs, restarts a service and a container, and leaves the firewall and database alone" \
  || { echo "FAIL: the command line only reached '$(echo $CLI)'" >&2; ssh "${SSH_OPTS[@]}" root@localhost "for p in services processes 'logs?service=backend&lines=3' 'logs?service=kernel&lines=3'; do curl -s -m 40 --unix-socket /run/device-status/status.sock \"http://x/\$p\" | head -c 1500; echo; done; docker ps --format '{{.Names}} {{.Status}}'; journalctl -u device-status --no-pager -n 20" >&2 || true; exit 1; }

echo "==> Checking container logs are rotated"
LOGS=$(ssh "${SSH_OPTS[@]}" root@localhost "docker inspect -f '{{index .HostConfig.LogConfig.Config \"max-size\"}}' \$(docker ps -q) | sort -u" 2>/dev/null || true)
[[ "$LOGS" == 10m ]] && echo "PASS: every container log is limited to 10 MB a file" \
  || { echo "FAIL: container log limits are '$LOGS'" >&2; exit 1; }

echo "==> Checking break-in protections (SSH policy, kernel settings, containers, firewall limits, staff routes)"
SSHD=$(ssh "${SSH_OPTS[@]}" root@localhost "sshd -T" 2>/dev/null || true)
KERNEL=$(ssh "${SSH_OPTS[@]}" root@localhost "sysctl -n net.ipv4.tcp_syncookies net.ipv4.conf.all.accept_redirects kernel.kptr_restrict kernel.unprivileged_bpf_disabled | tr '\n' ' '" 2>/dev/null || true)
CAPS=$(ssh "${SSH_OPTS[@]}" root@localhost "docker inspect -f '{{.HostConfig.CapDrop}} {{.HostConfig.SecurityOpt}}' \$(docker ps -q) | sort -u" 2>/dev/null || true)
LIMITS=$(ssh "${SSH_OPTS[@]}" root@localhost "nft list table inet hotelgw | grep -c 'limit rate over'" 2>/dev/null || true)
if grep -qx "maxauthtries 4" <<<"$SSHD" && grep -qx "passwordauthentication no" <<<"$SSHD" \
  && [[ "$KERNEL" == "1 0 2 1 " && "$CAPS" == "[ALL] [no-new-privileges:true]" && "$LIMITS" -ge 2 ]]; then
  echo "PASS: SSH, kernel, container and firewall protections are active"
else
  echo "FAIL: protections missing. kernel='$KERNEL' containers='$CAPS' limits='$LIMITS'" >&2
  exit 1
fi
SIGNS=""
for _ in $(seq 1 24); do
  SIGNS=$(ssh "${SSH_OPTS[@]}" root@localhost "python3 -c 'import json; s=json.load(open(\"/var/lib/casting-monitor/status.json\"))[\"security\"]; print(s[\"changed\"], s[\"suspicious\"])'" 2>/dev/null || true)
  [[ "$SIGNS" =~ ^(0|None)\ 0$ ]] && break
  sleep 5
done
[[ "$SIGNS" =~ ^(0|None)\ 0$ ]] && echo "PASS: no false break-in signs on a clean system" \
  || { echo "FAIL: break-in check reports '$SIGNS' on a clean system" >&2; ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u casting-monitor --no-pager | grep security: | tail -20" >&2 || true; exit 1; }

if [[ -n "${GUEST_TAP:-}" ]]; then
  echo "==> Attacking the appliance from its guest port"
  GUEST_TAP="$GUEST_TAP" bash "$REPO_ROOT/os-image/tests/guest-attack.sh" "${SSH_OPTS[@]}"
  bash "$REPO_ROOT/os-image/tests/guest-website.sh" "${SSH_OPTS[@]}"
fi

echo "==> Checking the media volume exists (compose prefixes the project name)"
VOLS=$(ssh "${SSH_OPTS[@]}" root@localhost "docker volume ls --format '{{.Name}}'" 2>/dev/null || true)
if grep -qE '(^|_)media$' <<<"$VOLS"; then
  echo "PASS: docker volume media present"
else
  echo "FAIL: no media docker volume; volumes: $VOLS" >&2
  exit 1
fi

# NOTE: simulates a missing baseline (e.g. an operator flushed it, or it was
# never applied), then proves two things on real Linux: (1) the daemon applies
# its ruleset at every START, not just first boot, and (2) restarting the
# daemon does not break the backend container's bind mount of the socket
# directory (RuntimeDirectoryPreserve=yes keeps the directory inode, so the
# mount stays valid across the restart — without it systemd would delete and
# recreate the directory and the container would keep a stale mount).
echo "==> Checking startup-apply and restart robustness: delete the baseline, restart the daemon, expect it back"
ssh "${SSH_OPTS[@]}" root@localhost "nft delete table inet hotelgw && nft delete table ip hotelgw_nat" \
  || { echo "FAIL: could not delete the hotelgw tables to simulate a missing baseline" >&2; exit 1; }
# NOTE: captured into a variable first — `ssh | grep -q` under pipefail can report a
# false "no match" (SIGPIPE to ssh when grep exits early, or an ssh failure) and print PASS.
AFTER_DELETE=$(ssh "${SSH_OPTS[@]}" root@localhost "nft list ruleset" 2>/dev/null || true)
if echo "$AFTER_DELETE" | grep -qE "table (inet hotelgw|ip hotelgw_nat) \{"; then
  echo "FAIL: hotelgw tables still present after nft delete (test setup broken)" >&2
  exit 1
fi
echo "PASS: hotelgw tables absent after deletion (baseline simulated missing)"
ssh "${SSH_OPTS[@]}" root@localhost "systemctl restart network-config-service" \
  || { echo "FAIL: systemctl restart network-config-service failed" >&2; ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u network-config-service --no-pager -l | tail -30" >&2 || true; exit 1; }
wait_ncs_health "after restart"
RESTORED_RULESET=$(ssh "${SSH_OPTS[@]}" root@localhost "nft list ruleset" 2>/dev/null || true)
if echo "$RESTORED_RULESET" | grep -q "table inet hotelgw {" && echo "$RESTORED_RULESET" | grep -q "table ip hotelgw_nat {"; then
  echo "PASS: daemon re-applied the baseline (table inet hotelgw + table ip hotelgw_nat) on restart"
else
  echo "FAIL: daemon restart did not re-apply the hotelgw baseline" >&2
  echo "$RESTORED_RULESET" >&2
  ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u network-config-service --no-pager -l | tail -30" >&2 || true
  exit 1
fi
check_backend_to_daemon "after daemon restart"

# NOTE: capture the kernel's boot_id before rebooting and require it to
# differ afterward. Without this, a slow-to-drop sshd could let the FIRST
# post-reboot-command SSH probe still succeed against the PRE-reboot kernel
# (the "reboot" command returns immediately, before the machine actually
# goes down), making the marker read trivially pass without a reboot ever
# having happened — a false pass, not a real persistence proof.
restart_over_ssh() { ssh "${SSH_OPTS[@]}" root@localhost "reboot" || true; }
# Holds F12 on the emulated keyboard, which the reset button code reads like the button.
hold_button() { (exec 3<>/dev/tcp/127.0.0.1/4444; echo "sendkey f12 $1" >&3; sleep 1); sleep $(($1 / 1000)); }
# What a machine nobody can reach wrote down: its ports and its log. The host needs sudo and loop devices.
read_disk() {
  local at part loop files; at=$(mktemp -d)
  kill "$(cat /tmp/os-image-qemu.pid)" || true; machine_off
  loop=$(sudo losetup -fP --show "$IMG") || { tail -c 1500 "$SERIAL_LOG"; return 0; }
  for part in "$loop"p*; do
    sudo mount -o ro "$part" "$at" 2>/dev/null || continue
    # What this machine changed is in a folder of the persistence partition.
    files=$(sudo find "$at" -maxdepth 4 -path '*/etc/network-config-service' 2>/dev/null | head -1)
    if [ -n "$files" ]; then
      files=${files%/etc/network-config-service}
      sudo ls -la "$files/etc/network-config-service" "$files/etc/systemd/network"; sudo cat "$files/etc/network-config-service/ports.json"
      sudo journalctl -D "$files/var/log/journal" -b --no-pager -o short-monotonic | grep -E "renamed from|virtio_net|network-config|systemd-networkd|sshd|udev" | head -150
      echo "The start before it, at its end:"; sudo journalctl -D "$files/var/log/journal" -b -1 --no-pager -u network-config-service | tail -15
    fi
    sudo umount "$at"
  done
  sudo losetup -d "$loop" || true
}
machine_off() { local i pid; pid=$(cat /tmp/os-image-qemu.pid 2>/dev/null) || return 0; for i in $(seq 120); do kill -0 "$pid" 2>/dev/null || return 0; sleep 1; done; echo "FAIL: the machine never went off" >&2; exit 1; }
# Killing the emulator loses everything the machine hadn't written to its disk yet, like pulling the plug.
pull_the_plug() { kill -9 "$(cat /tmp/os-image-qemu.pid)"; machine_off; sleep 2; start_machine; }
shut_down_and_start() { ssh "${SSH_OPTS[@]}" root@localhost "poweroff" || true; machine_off; sleep 2; start_machine; }
reboot_and_wait_for_new_boot() {
  local pre post i
  pre=$(ssh "${SSH_OPTS[@]}" root@localhost "cat /proc/sys/kernel/random/boot_id")
  "${@:-restart_over_ssh}"
  echo "==> Waiting for a NEW boot (different boot_id) after reboot (up to 6 minutes)"
  sleep 10
  for i in $(seq 1 72); do
    post=$(ssh "${SSH_OPTS[@]}" root@localhost "cat /proc/sys/kernel/random/boot_id" 2>/dev/null || true)
    if [[ -n "$post" && "$post" != "$pre" ]]; then
      echo "==> New boot confirmed (boot_id changed) after ~$((i * 5))s"
      return 0
    fi
    sleep 5
  done
  echo "FAIL: no new boot_id observed after reboot within 6 minutes (still $pre or unreachable)" >&2
  exit 1
}

echo "==> Checking that this gateway has secrets of its own, and opens to keys signed for its hotel"
OWN=$(ssh "${SSH_OPTS[@]}" root@localhost 'bash -s' <<'EOF' 2>/dev/null || true
set -a; . /opt/casting-platform/.env; set +a
[ "$AURORA_OWN_SECRETS" = 1 ] && [ ${#JWT_SECRET} = 64 ] && [ ${#PROXY_SHARED_SECRET} = 64 ] && [ ${#POSTGRES_PASSWORD} = 64 ] && [[ $DATABASE_URL = *":$POSTGRES_PASSWORD@db:"* ]] && echo own
[ "$(stat -c %a:%u /opt/casting-platform/.env)" = 600:0 ] && echo private
cd /opt/casting-platform && [ "$(docker-compose exec -T backend node dist/set-first-password.js </dev/null)" = first ] && echo first
EOF
)
[ "$(echo $OWN)" = "own private first" ] && echo "PASS: the gateway made its own secrets before its database, and notices the password from the image" \
  || { echo "FAIL: own secrets only reached '$(echo $OWN)'" >&2; ssh "${SSH_OPTS[@]}" root@localhost "systemctl status aurora-own-secrets casting-platform --no-pager -l | tail -30" >&2 || true; exit 1; }
ssh "${SSH_OPTS[@]}" root@localhost 'bash -s -- --disposable' < "$(dirname "$0")/tests/ssh-authority" || { echo "FAIL: signed SSH keys" >&2; exit 1; }

echo "==> Checking persistence: writing a marker, rebooting, confirming it survives"
ssh "${SSH_OPTS[@]}" root@localhost "echo persisted-ok > /root/persistence-marker"
reboot_and_wait_for_new_boot
ssh "${SSH_OPTS[@]}" root@localhost "cat /root/persistence-marker" | grep -q "persisted-ok" \
  && echo "PASS: state survives reboot (persistence overlay working)" \
  || { echo "FAIL: marker file did not survive reboot — persistence is not actually working" >&2; exit 1; }

echo "==> Checking grow-persistence is a no-op on the second boot"
check_grow_persistence "second boot" nochange
check_start_order "second boot"

echo "==> Checking the status light service, console port, management page and reset button"
DS_SOCK=/run/device-status/status.sock
DEV=$(ssh "${SSH_OPTS[@]}" root@localhost 'bash -s' <<'EOF' 2>/dev/null || true
code() { curl -s -m 10 -o /dev/null -w '%{http_code}' "$@"; }
# It answers before its first look at the ports.
for i in $(seq 24); do curl -sf --unix-socket /run/device-status/status.sock http://x/status | grep -q '"id":"port1"' && break; sleep 5; done
[ "$(stat -c %a:%u /run/device-status/status.sock)" = 600:0 ] && curl -s --unix-socket /run/device-status/status.sock http://x/status | grep -q '"id":"port1"' && echo service
ip addr add 10.254.254.1/32 dev lo; [ "$(code http://10.254.254.1/)" = 200 ] && [ "$(code http://127.0.0.1/)" = 403 ] && echo page; ip addr del 10.254.254.1/32 dev lo
for i in $(seq 12); do [ "$(pgrep -fc device-status/dist/console.js)" -ge 2 ] && break; sleep 5; done
[ "$(pgrep -fc device-status/dist/console.js)" -ge 2 ] && systemctl is-active --quiet getty@tty1 serial-getty@ttyS0 && echo menus
[ -z "$(systemctl --failed --no-legend --plain 'serial-getty@*' 'getty@*' device-status.service)" ] && echo clean
EOF
)
[ "$(echo $DEV)" = "service page menus clean" ] && echo "PASS: device-status answers, the management page opens only on its own address, and both consoles show the menu" \
  || { echo "FAIL: device-status only reached '$(echo $DEV)'" >&2; ssh "${SSH_OPTS[@]}" root@localhost "systemctl --failed --no-legend; systemctl status 'serial-getty@*' getty@tty1 --no-pager -l | tail -30; journalctl -u device-status --no-pager -l | tail -20" >&2 || true; exit 1; }
grep -aq "Choose a number" "$SERIAL_LOG" && echo "PASS: the console port shows the menu" || { echo "FAIL: nothing useful on the console port" >&2; tail -c 1500 "$SERIAL_LOG" >&2; exit 1; }

# A USB image has one system disk, so the update service must say that it can't update it, and nothing else.
UPD=$(ssh "${SSH_OPTS[@]}" root@localhost 'for i in $(seq 12); do curl -sf --unix-socket /run/hotel-update/update.sock http://x/status | grep "\"unsupported\"" && break; sleep 5; done; [ "$(stat -c %a:%u /run/hotel-update/update.sock)" = 600:0 ] && systemctl is-active hotel-update; curl -s --unix-socket /run/device-status/status.sock http://x/update' 2>/dev/null || true)
[ "$(echo "$UPD" | grep -c '"unsupported"')" = 2 ] && echo "$UPD" | grep -qx active && echo "PASS: the update service runs, and says that a USB system is updated by hand" \
  || { echo "FAIL: the update service answered: $UPD" >&2; ssh "${SSH_OPTS[@]}" root@localhost "systemctl status hotel-update --no-pager -l; journalctl -u hotel-update --no-pager | tail -20" >&2 || true; exit 1; }

BOOT=$(ssh "${SSH_OPTS[@]}" root@localhost "cat /proc/sys/kernel/random/boot_id")
hold_button 1000; sleep 10
[ "$(ssh "${SSH_OPTS[@]}" root@localhost "cat /proc/sys/kernel/random/boot_id")" = "$BOOT" ] && echo "PASS: a short press of the reset button does nothing" \
  || { echo "FAIL: a short press restarted the appliance" >&2; exit 1; }
ssh "${SSH_OPTS[@]}" root@localhost "echo guest-data > /var/lib/portal-service/reset-marker; echo guest-data > /var/lib/docker/reset-marker"
reboot_and_wait_for_new_boot hold_button 6000
ssh "${SSH_OPTS[@]}" root@localhost "grep -q guest-data /var/lib/portal-service/reset-marker && grep -q guest-data /var/lib/docker/reset-marker" \
  && echo "PASS: holding the reset button for 6 seconds restarts and keeps everything" || { echo "FAIL: the 6 second hold lost data" >&2; exit 1; }
for i in $(seq 24); do ssh "${SSH_OPTS[@]}" root@localhost "curl -sf --unix-socket $DS_SOCK http://x/health" >/dev/null 2>&1 && break; sleep 5; done
sleep 10
reboot_and_wait_for_new_boot hold_button 18000
RESET=$(ssh "${SSH_OPTS[@]}" root@localhost 'bash -s' <<'EOF' 2>/dev/null || true
# SSH can answer before the erase is done. These services start only after it.
for i in $(seq 36); do systemctl is-active --quiet docker network-config-service portal-service device-status && break; sleep 5; done
[ ! -e /var/lib/portal-service/reset-marker ] && [ ! -e /var/lib/docker/reset-marker ] && [ ! -e /var/lib/device-status/factory-reset ] && echo erased
[ -s /opt/casting-platform/.env ] && [ -s /root/.ssh/authorized_keys ] && [ "$(cat /root/persistence-marker)" = persisted-ok ] && echo kept
systemctl is-active --quiet docker network-config-service portal-service device-status && echo running
EOF
)
[ "$(echo $RESET)" = "erased kept running" ] && echo "PASS: holding it for 18 seconds erases property data, keeps the keys and starts again" \
  || { echo "FAIL: factory reset only reached '$(echo $RESET)'" >&2; ssh "${SSH_OPTS[@]}" root@localhost "journalctl -b -u casting-factory-reset -u device-status --no-pager -l | tail -30; systemctl --failed --no-legend" >&2 || true; exit 1; }

# NOTE: the daemon is the only thing that loads the hotelgw ruleset at runtime, and it exits 1
# when its startup apply fails (corrupt ports.json, networkctl trouble, or a future validation
# change rejecting a saved config) and then crash-loops. Without a second loader the appliance
# would sit with NO firewall (only Docker's rules). nftables.service loads /etc/nftables.conf —
# always the last ruleset that passed `nft -c` — early at boot, independent of the daemon. This
# proves it end to end: corrupt the persisted config, reboot, and require that the firewall is
# up while the daemon demonstrably cannot start.
echo "==> Checking the firewall survives the daemon failing at boot (both copies of ports.json corrupt, reboot)"
NFT_ENABLED=$(ssh "${SSH_OPTS[@]}" root@localhost "systemctl is-enabled nftables.service" 2>/dev/null || true)
if [[ "$NFT_ENABLED" == "enabled" ]]; then
  echo "PASS: nftables.service is enabled"
else
  echo "FAIL: nftables.service is not enabled ('$NFT_ENABLED'), so nothing loads the firewall if the daemon fails" >&2
  exit 1
fi
# A service that is still starting would save good settings over the damage.
ssh "${SSH_OPTS[@]}" root@localhost "for i in \$(seq 36); do curl -sf --unix-socket $NCS_SOCK http://localhost/health >/dev/null && exit 0; sleep 5; done; exit 1" \
  || { echo "FAIL: network-config-service did not answer after the factory reset" >&2; exit 1; }
ssh "${SSH_OPTS[@]}" root@localhost "for f in ports.json ports.json.old; do echo 'this is not json' > /etc/network-config-service/\$f; done" \
  || { echo "FAIL: could not corrupt ports.json" >&2; exit 1; }
reboot_and_wait_for_new_boot
# Wait until the daemon has demonstrably failed and restarted at least twice.
for i in $(seq 1 36); do
  RESTARTS=$(ssh "${SSH_OPTS[@]}" root@localhost "systemctl show -p NRestarts --value network-config-service" 2>/dev/null || true)
  if [[ "${RESTARTS:-0}" =~ ^[0-9]+$ && "${RESTARTS:-0}" -ge 2 ]]; then break; fi
  if [[ "$i" -eq 36 ]]; then
    echo "FAIL: the daemon never entered its failure loop with a corrupt ports.json (NRestarts=${RESTARTS:-unknown}); the scenario under test did not happen" >&2
    exit 1
  fi
  sleep 5
done
DEAD_HEALTH=$(ssh "${SSH_OPTS[@]}" root@localhost "curl -s -m 5 --unix-socket $NCS_SOCK http://localhost/health" 2>/dev/null || true)
if echo "$DEAD_HEALTH" | grep -q '"ok":true'; then
  echo "FAIL: the daemon is serving despite a corrupt ports.json; the scenario under test did not happen" >&2
  exit 1
fi
echo "PASS: the daemon cannot start with a corrupt ports.json (NRestarts=$RESTARTS, no /health)"
FAILOPEN_RULESET=$(ssh "${SSH_OPTS[@]}" root@localhost "nft list ruleset" 2>/dev/null || true)
if echo "$FAILOPEN_RULESET" | grep -q "table inet hotelgw {" && echo "$FAILOPEN_RULESET" | grep -q "table ip hotelgw_nat {"; then
  echo "PASS: the hotelgw firewall is loaded at boot even though the daemon is down (SSH also still works)"
else
  echo "FAIL: no hotelgw firewall while the daemon is down — the appliance would have no firewall" >&2
  echo "$FAILOPEN_RULESET" >&2
  exit 1
fi

# Last, because it turns this machine into a new device: three ports, first settings, and management on the staff port.
# It starts with two ports first, as when a port is slow to appear, and that must not decide how it is set up.
echo "==> Starting once more as a new device with three ports"
PLAN=$(ssh "${SSH_OPTS[@]}" root@localhost "rm -f /etc/network-config-service/ports.json*; systemctl reset-failed network-config-service; systemctl restart network-config-service
  for i in \$(seq 30); do [ -s /etc/network-config-service/ports.json ] && break; sleep 1; done; sleep 2; cat /etc/network-config-service/ports.json; poweroff" || true)
# The adapter on USB is plugged in all along, and must not be counted as a third port.
echo "$PLAN" | grep -q '"port6"' \
  || { echo "FAIL: a new device with two ports did not start on the usual layout" >&2; exit 1; }
machine_off
STAFF_PORT=(-netdev user,id=net2,restrict=on,net=10.10.40.0/24,host=10.10.40.2,dns=10.10.40.3,dhcpstart=10.10.40.15,hostfwd=tcp:127.0.0.1:2223-10.10.40.1:22 -device virtio-net-pci,netdev=net2
  -device i6300esb)
SSH_OPTS[3]=2223
start_machine
for i in $(seq 1 72); do ssh "${SSH_OPTS[@]}" root@localhost true 2>/dev/null && break; [ "$i" -lt 72 ] || { echo "FAIL: a new device with three ports can't be managed on its staff port" >&2; read_disk >&2 || true; exit 1; }; sleep 5; done
echo "PASS: a new device with three ports sets itself up, with management on the staff port"
ssh "${SSH_OPTS[@]}" root@localhost 'networkctl status port7 --no-pager | grep -q "/etc/systemd/network/10-port7.network" && test -z "$(ip -o addr show port7)"' \
  && echo "PASS: a new device holds the adapter on USB closed" \
  || { echo "FAIL: a new device does not hold the adapter on USB closed:" >&2; ssh "${SSH_OPTS[@]}" root@localhost "ip -br addr; networkctl status port7 --no-pager; ls /etc/systemd/network" >&2 || true; exit 1; }

echo "==> Checking settings survive a power cut and a planned shutdown (network, security, database)"
power() {
  local out
  # Programs print harmless warnings beside the answer, so only the answer itself is compared.
  out=$(ssh "${SSH_OPTS[@]}" root@localhost "python3 - $1" < "$REPO_ROOT/os-image/tests/power-cut.py" 2>/tmp/power-cut.err || true)
  [ "$(echo $out)" = "$2" ] && return 0
  echo "FAIL: $3. The check answered: $out" >&2
  tail -n 20 /tmp/power-cut.err >&2
  ssh "${SSH_OPTS[@]}" root@localhost "journalctl -b -u network-config-service -u security-service --no-pager -l | tail -40; ls -la /etc/network-config-service /var/lib/security-service" >&2 || true
  exit 1
}
WHOLE="network security database whole"
power save saved "the settings could not be saved"
reboot_and_wait_for_new_boot pull_the_plug
power check "$WHOLE" "settings were lost when the power was cut right after a save"
echo "PASS: the power was cut the moment a change was confirmed, and network, security and database came back as saved"
power trial waiting "an unconfirmed change could not be started"
reboot_and_wait_for_new_boot pull_the_plug
power check "$WHOLE" "settings were wrong after a power cut in the middle of a network change"
echo "PASS: a power cut in the middle of an unconfirmed change brings back the confirmed settings"
reboot_and_wait_for_new_boot shut_down_and_start
power check "$WHOLE" "settings were lost by a planned shutdown"
echo "PASS: a planned shutdown and start keeps everything"
power damage repaired "a damaged settings file was not repaired"
echo "PASS: a settings file emptied by a failing disk comes back from the save before it"

echo "==> Checking a frozen or crashed device brings itself back, and staff are told"
STOPS="curl -s -m 5 --unix-socket /run/device-status/status.sock http://localhost/history | grep -o 'Stopped without warning' | wc -l"
stops() {
  local n i
  for i in $(seq 1 24); do n=$(ssh "${SSH_OPTS[@]}" root@localhost "$STOPS" 2>/dev/null | tr -d ' ' || true); [ "$n" = "$1" ] && return 0; sleep 5; done
  echo "FAIL: the device should have noticed $1 stops nobody asked for, and noticed ${n:-none}" >&2
  ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u device-status --no-pager | tail -60; cat /var/lib/device-status/state.json | head -c 1500" >&2 || true
  exit 1
}
stops 2
echo "PASS: both power cuts were noticed, and the planned shutdown was not taken for one"
ssh "${SSH_OPTS[@]}" root@localhost "for i in \$(seq 1 20); do grep -qx active /sys/class/watchdog/watchdog0/state && exit 0; sleep 2; done; ls /sys/class/watchdog; systemctl show -p RuntimeWatchdogUSec; exit 1" \
  || { echo "FAIL: the board's own timer is not running, so a frozen device would stay frozen" >&2; exit 1; }
echo "PASS: the board's own timer is running and would restart a frozen device"
crash() { ssh -o ServerAliveInterval=2 -o ServerAliveCountMax=3 "${SSH_OPTS[@]}" root@localhost "sync; echo c > /proc/sysrq-trigger" || true; }
reboot_and_wait_for_new_boot crash
power check "$WHOLE" "settings were lost when the system crashed"
stops 3
echo "PASS: a crashed system restarted by itself with every setting"

echo "==> Checking the PPPoE service can dial from inside its sandbox"
ssh "${SSH_OPTS[@]}" root@localhost 'mkdir -p /etc/ppp/peers
printf "%s\n" "plugin pppoe.so" nic-port2 "ifname pppoe2" "user \"test\"" "password \"test\"" hide-password noauth noipdefault nodefaultroute noipv6 "mtu 1492" "mru 1492" persist "maxfail 0" "holdoff 5" > /etc/ppp/peers/hotel-2
systemctl start hotel-pppoe@2; found=1
for i in $(seq 1 45); do journalctl -b -u hotel-pppoe@2 --no-pager | grep -q "Timeout waiting for PADO" && { found=0; break; }; sleep 2; done
[ $found = 0 ] || journalctl -b -u hotel-pppoe@2 --no-pager | tail -20
systemctl stop hotel-pppoe@2; rm -f /etc/ppp/peers/hotel-2; exit $found' \
  || { echo "FAIL: the PPPoE service could not call a provider" >&2; exit 1; }
echo "PASS: the PPPoE service called for a provider, and nobody answered"

echo "==> Checking a hotel comes back on an emptied device with one command"
ssh "${SSH_OPTS[@]}" root@localhost 'set -e
install -d -m 700 /var/lib/casting-backup/archives
age-keygen -o /root/recovery.key 2>/dev/null
printf "{\"directory\":\"/var/lib/casting-backup/archives\",\"recipient\":\"%s\",\"keep\":2,\"require_mount\":false}" "$(age-keygen -y /root/recovery.key)" > /var/lib/casting-backup/backup.json
aurora backup; cp /var/lib/casting-backup/archives/casting-*.tar.age /root/hotel.tar.age; aurora status' \
  || { echo "FAIL: the hotel could not be backed up" >&2; ssh "${SSH_OPTS[@]}" root@localhost "journalctl -b -u casting-backup -u aurora-copy --no-pager | tail -30" >&2 || true; exit 1; }
bring_back() { echo lab | timeout 900 ssh -tt "${SSH_OPTS[@]}" root@localhost "aurora restore lab --file /root/hotel.tar.age --key /root/recovery.key" | tee /tmp/bring-back.log || true; }
bring_back
grep -q "already has a hotel" /tmp/bring-back.log && power check "$WHOLE" "a refused restore changed the hotel" \
  || { echo "FAIL: a restore was not refused on a device that holds a hotel" >&2; exit 1; }
echo "PASS: a device that holds a hotel refuses a restore, and keeps running"
empty_it() { ssh "${SSH_OPTS[@]}" root@localhost "touch /var/lib/device-status/factory-reset; reboot" || true; }
reboot_and_wait_for_new_boot empty_it
power emptied empty "the factory reset left something of the hotel"
ssh "${SSH_OPTS[@]}" root@localhost "test -e /var/lib/casting-backup/awaiting-restore" || { echo "FAIL: an emptied device would copy its empty backup" >&2; exit 1; }
reboot_and_wait_for_new_boot bring_back
power check "$WHOLE" "the restore did not bring the hotel back"
ssh "${SSH_OPTS[@]}" root@localhost 'test ! -e /var/lib/casting-backup/awaiting-restore && test -z "$(ls -d /run/aurora-* 2>/dev/null)" && aurora status' \
  || { echo "FAIL: the restore left something behind" >&2; exit 1; }
echo "PASS: one command brought back the network, security and database on an emptied device"

echo "==> ALL CHECKS PASSED"
