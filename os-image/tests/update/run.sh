#!/usr/bin/env bash
# Runs the hotel's update service under a real systemd, with its real sandbox, a real https download and the real
# casting-install-update. RAUC, the backup and the disk are stand-ins: this shows that the sandbox lets everything
# through, not that a disk image installs. Needs Docker and the internet. Takes about a minute.
set -euo pipefail
cd "$(dirname "$0")/../../.."
IMAGE=hotel-update-drill NAME=hotel-update-drill
CHROOT=os-image/live-build-config/config/includes.chroot
docker build -q -t "$IMAGE" -f os-image/tests/update/Dockerfile . >/dev/null
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT
docker run -d --name "$NAME" --privileged --cgroupns private --tmpfs /run --tmpfs /tmp --add-host updates.example.test:127.0.0.1 "$IMAGE" >/dev/null
on() { docker exec "$NAME" "$@"; }
fail() { echo "FAIL: $1" >&2; on journalctl -u hotel-update -u updates --no-pager 2>/dev/null | tail -30 >&2 || true; exit 1; }
ask() { on curl -s --unix-socket /run/hotel-update/update.sock "$@"; }
step() { ask http://x/status | sed -n 's/.*"step": *"\([a-z]*\)".*/\1/p'; }
until_step() { for _ in $(seq 40); do [ "$(step)" = "$1" ] && return; sleep 1; done; fail "expected $1, got $(ask http://x/status)"; }
offer() { ask -X POST -H 'content-type: application/json' -d "{\"version\":\"$1\",\"url\":\"https://updates.example.test:8443/$2.raucb\",\"restart\":{\"from\":$3,\"to\":$4}}" http://x/offer >/dev/null; }

for _ in $(seq 40); do on test -S /run/hotel-update/update.sock 2>/dev/null && break; sleep 1; done
[ "$(on stat -c %a:%u /run/hotel-update/update.sock)" = 600:0 ] || fail "the control socket is not for root alone"
now=$(date +%s)
offer 1.5.0 1.4.0 $((now + 7200)) $((now + 9000)); until_step refused
ask http://x/status | grep -q "holds release 1.4.0, not 1.5.0" || fail "a wrong file was not refused for the right reason"
! on test -e /srv/casting/installed || fail "a wrong file was installed"
echo "PASS: a file that holds another release is refused"
offer 1.4.0 1.4.0 $((now + 7200)) $((now + 9000)); until_step waiting
on test -e /srv/casting/backed-up || fail "no backup was made before the install"
[ "$(on cat /srv/casting/installed)" = "1.4.0" ] || fail "the release was not handed to RAUC"
[ -z "$(on ls -A /srv/casting/rauc)$(on ls -A /var/lib/hotel-update/download)" ] || fail "copies of the update were left on the disk"
echo "PASS: the update is downloaded over https, backed up first, checked, staged and cleaned up"
on sh -c 'P=$(systemctl show -p MainPID --value hotel-update); ! nsenter -t $P -m touch /etc/sandbox 2>/dev/null && ! nsenter -t $P -m touch /usr/sandbox 2>/dev/null' || fail "the service can write to the system"
ask -X POST -H 'content-type: application/json' -d '{"version":null}' http://x/offer >/dev/null; until_step idle
on grep -q "mark-active booted" /srv/casting/asked || fail "a withdrawn update was not taken back"
echo "PASS: a stopped release is taken back, and the rest of the system stays read-only for the service"
offer 1.4.0 1.4.0 $((now + 7200)) $((now + 9000)); until_step waiting
offer 1.4.0 1.4.0 $((now - 60)) $((now + 3600))
for _ in $(seq 40); do [ "$(docker inspect -f '{{.State.Running}}' "$NAME")" = false ] && break; sleep 1; done
[ "$(docker inspect -f '{{.State.Running}}' "$NAME")" = false ] || fail "it did not restart in its hour"
echo "PASS: it restarts the device in the hour it was given"
