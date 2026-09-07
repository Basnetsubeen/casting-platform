#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMG="$REPO_ROOT/os-image/live-build-config/live-image-amd64.img"
SSH_KEY="${1:?usage: qemu-test.sh <path-to-private-key-matching-the-authorized_keys-baked-into-the-image>}"
SERIAL_LOG="$(mktemp)"
SSH_PORT=2222

if [[ ! -f "$IMG" ]]; then
  echo "error: image not found at $IMG — run build.sh first" >&2
  exit 1
fi

echo "==> Booting $IMG under QEMU (serial log: $SERIAL_LOG)"
qemu-system-x86_64 \
  -m 2048 \
  -drive file="$IMG",format=raw,if=virtio \
  -netdev user,id=net0,hostfwd=tcp::"$SSH_PORT"-:22 \
  -device virtio-net-pci,netdev=net0 \
  -serial file:"$SERIAL_LOG" \
  -display none \
  -daemonize \
  -pidfile /tmp/os-image-qemu.pid

cleanup() {
  if [[ -f /tmp/os-image-qemu.pid ]]; then
    kill "$(cat /tmp/os-image-qemu.pid)" 2>/dev/null || true
    rm -f /tmp/os-image-qemu.pid
  fi
}
trap cleanup EXIT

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
SSH_OPTS=(-i "$SSH_KEY" -p "$SSH_PORT" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=10)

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

# NOTE: is-enabled only proves the unit is configured to start, not that it
# stayed running — a unit whose ExecStart dies instantly (e.g. a missing
# runtime dependency) still reports "enabled" while Restart=on-failure
# crash-loops it forever. is-active plus a real request against the
# service's own HTTP port is what actually proves it's alive.
echo "==> Checking network-config-service is active and serving"
ssh "${SSH_OPTS[@]}" root@localhost "systemctl is-active network-config-service" | grep -q "^active$" \
  && echo "PASS: network-config-service active" \
  || { echo "FAIL: network-config-service not active" >&2; ssh "${SSH_OPTS[@]}" root@localhost "systemctl status network-config-service --no-pager -l" >&2 || true; exit 1; }
# NOTE: retrying rather than checking once, same reasoning as the backend
# health check below — is-active only proves the process forked, not that
# Fastify has finished binding its listener yet.
for i in $(seq 1 12); do
  NCS_HEALTH=$(ssh "${SSH_OPTS[@]}" root@localhost "curl -sf localhost:4200/health" 2>/dev/null || true)
  if echo "$NCS_HEALTH" | grep -q '"ok":true'; then
    echo "PASS: network-config-service /health OK after ~$((i * 5))s"
    break
  fi
  if [[ "$i" -eq 12 ]]; then
    echo "FAIL: network-config-service /health did not return ok:true after 1 minute" >&2
    ssh "${SSH_OPTS[@]}" root@localhost "journalctl -u network-config-service --no-pager -l | tail -30; ss -tlnp | grep 4200" >&2 || true
    exit 1
  fi
  sleep 5
done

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
  if [[ "$i" -eq 240 ]]; then
    echo "FAIL: fewer than 5 containers running after 20 minutes (got $RUNNING)" >&2
    ssh "${SSH_OPTS[@]}" root@localhost "docker ps -a; df -h /" >&2 || true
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

echo "==> Checking persistence: writing a marker, rebooting, confirming it survives"
ssh "${SSH_OPTS[@]}" root@localhost "echo persisted-ok > /root/persistence-marker"
# NOTE: capture the kernel's boot_id before rebooting and require it to
# differ afterward. Without this, a slow-to-drop sshd could let the FIRST
# post-reboot-command SSH probe still succeed against the PRE-reboot kernel
# (the "reboot" command returns immediately, before the machine actually
# goes down), making the marker read trivially pass without a reboot ever
# having happened — a false pass, not a real persistence proof.
PRE_BOOT_ID=$(ssh "${SSH_OPTS[@]}" root@localhost "cat /proc/sys/kernel/random/boot_id")
ssh "${SSH_OPTS[@]}" root@localhost "reboot" || true
echo "==> Waiting for a NEW boot (different boot_id) after reboot (up to 6 minutes)"
sleep 10
for i in $(seq 1 72); do
  POST_BOOT_ID=$(ssh "${SSH_OPTS[@]}" root@localhost "cat /proc/sys/kernel/random/boot_id" 2>/dev/null || true)
  if [[ -n "$POST_BOOT_ID" && "$POST_BOOT_ID" != "$PRE_BOOT_ID" ]]; then
    echo "==> New boot confirmed (boot_id changed) after ~$((i * 5))s"
    break
  fi
  if [[ "$i" -eq 72 ]]; then
    echo "FAIL: no new boot_id observed after reboot within 6 minutes (still $PRE_BOOT_ID or unreachable)" >&2
    exit 1
  fi
  sleep 5
done
ssh "${SSH_OPTS[@]}" root@localhost "cat /root/persistence-marker" | grep -q "persisted-ok" \
  && echo "PASS: state survives reboot (persistence overlay working)" \
  || { echo "FAIL: marker file did not survive reboot — persistence is not actually working" >&2; exit 1; }

echo "==> ALL CHECKS PASSED"
