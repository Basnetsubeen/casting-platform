# Full appliance acceptance test

Run this test with a **new disposable disk**. It changes the property configuration and
firewall, then reboots the guest. Use fresh SSH keys, a VM-only environment file with
plain unquoted values, no external integrations, and no USB, bridge or physical NIC passthrough.
Do not use production credentials. The image contains the appliance environment and should
remain private. The fleet controller runs separately and has its own sign-in.

## Build

In a clean checkout, run `os-image/build.sh --authorized-keys /path/to/vm.pub --env-file /path/to/vm.env`
on a dedicated Linux builder with Docker. The live-build phase uses privileged mounts.
The default target is amd64. `OS_LOCAL_POSTGRES=1` uses a locally cached amd64
postgres:16. `OS_STAGE_ONLY=1` stops before Debian live-build and produces the staged
filesystem only. A successful stage alone does not prove that the disk boots.

The image uses a single live system and an ext4 persistence partition. The root overlay
and Docker storage use separate source directories so Docker can use overlay2 directly
on ext4. This layout is for new installations. Do not change persistence.conf in place
on an installed system. Doing so could hide its existing writable files.

## Install and start

Use a private directory in an isolated test environment with qemu-img, qemu-system-x86_64
and OpenSSH. Copy the **raw image** to disk.img once, grow that copy to 24 GiB with
`qemu-img resize -f raw disk.img 24G`, then use the same disk for both boots.
The forwarding socket is local to the emulator environment. QEMU user networks
are restricted and the emulator itself should have no outside network.

```sh
qemu-system-x86_64 -machine q35 -accel tcg,tb-size=96 -cpu max -smp 4 -m 1536 \
  -display none -monitor none -serial file:serial.log -no-reboot -boot c \
  -drive if=virtio,file=disk.img,format=raw,cache=writeback \
  -netdev user,id=wan,restrict=on -device virtio-net-pci,netdev=wan,mac=52:54:00:00:11:01 \
  -netdev user,id=guest,restrict=on,ipv6=off,net=192.0.2.0/24 -device virtio-net-pci,netdev=guest,mac=52:54:00:00:11:02 \
  -netdev user,id=tv,restrict=on,ipv6=off,net=198.51.100.0/24 -device virtio-net-pci,netdev=tv,mac=52:54:00:00:11:03 \
  -netdev user,id=mgmt,restrict=on,net=10.10.40.0/24,host=10.10.40.2,dns=10.10.40.3,dhcpstart=10.10.40.15,hostfwd=tcp:127.0.0.1:2222-10.10.40.1:22 \
  -device virtio-net-pci,netdev=mgmt,mac=52:54:00:00:11:04
```

The small RAM allocation is for an idle smoke test only. To see kernel logs, append
`console=ttyS0` to the default Syslinux append line on the disposable copy.
Wait for offline image import, migrations and web startup. In another shell, from
the repository root, set VM_KEY to the private SSH key path and use a dedicated
known-hosts file for this disposable guest. Only trust the first key on the isolated link.

```sh
vm_ssh() {
  ssh -i "$VM_KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new \
    -o UserKnownHostsFile="$VM_KEY.known_hosts" -p 2222 root@127.0.0.1 "$@"
}
vm_ssh 'systemctl --failed; docker ps; curl -fsS http://127.0.0.1:4000/health'
vm_ssh 'python3 -u - save' < os-image/tests/full-appliance.py
# Continue only after save passes.
vm_ssh 'python3 -u - interrupt && systemctl reboot --no-block' < os-image/tests/full-appliance.py
# Wait for QEMU to exit. Start the same disk again with the command above.
# Wait for all services to settle, then run
vm_ssh 'python3 -u - verify' < os-image/tests/full-appliance.py
```

The first phase writes a property setting through the API and commits a reviewed
network plan. The second phase installs a different firewall rule without confirming
it. The last phase checks the PostgreSQL value, the rollback audit trail, VLAN, route,
DHCP configuration and live nftables rules. Use `health` for service checks alone.
This exercises gateway rollback. It does not install firmware, verify A/B operating
system updates, exercise physical cast receivers or deliver backups off the appliance.

## Verify automatic recovery in a disposable VM

Use an isolated four-port test copy with the current appliance payload, no real
devices, no outbound network, no staff webhook and no maintenance hold. Wait for
two healthy watchdog cycles and active recovery in the console. Run each fault
once on a clean copy. These commands deliberately suspend the IPTV probe and the
casting workers. Each phase can take several minutes. The test checks the staff
incident, one restart, two good readings and the same incident moving to history.
The casting test targets the Node workers because the launcher can stop while
the workers still serve requests.

```sh
vm_ssh 'cd /opt/casting-platform && python3 -u - recover-iptv-probe' < os-image/tests/full-appliance.py
vm_ssh 'cd /opt/casting-platform && python3 -u - recover-casting-proxy' < os-image/tests/full-appliance.py
# After both pass, reboot this disposable copy. Restart QEMU if it exits.
vm_ssh 'systemctl reboot --no-block'
# Wait for the new boot to be confirmed and recovery to become active again.
vm_ssh 'python3 -u - verify-recovery' < os-image/tests/full-appliance.py
```

Reboot within the hour to check both restart counters before they expire.
The final phase checks pre-boot recovery events, any unexpired counters, current
service health and resolved incidents through the authenticated API. Run the
regular `verify` phase as well if the gateway fixture above was provisioned.

## Verify IPTV failover on an installed A/B guest

Use the disposable four-port profile described above with an empty IPTV lineup,
a healthy monitor, no active streams and no notification webhook. Keep QEMU
isolated from the hotel and lab. The test temporarily sets two probe targets on
loopback, sends generated H.264 and AAC with multicast TTL zero and opens test
streams on the appliance HLS socket. It leaves a resolved warning in the test
database. Allow several minutes for the staff monitor to take consecutive
readings.

```sh
vm_ssh 'python3 -u - verify-playback' < os-image/tests/full-appliance.py
```

The test verifies the installed worker, service unit and active Node runtime
against the build manifest. It checks both signals, cuts only the primary,
checks signal loss, verifies the next TV segment after a discontinuity and
starts radio while the primary is silent. It measures from the original tune
request (32 seconds) or the TV signal cut (40 seconds including stall detection).
The printed times are upper bounds because the checks share one polling thread.
It probes the segment codecs, requires a warning without source addresses and confirms the
same incident clears after cleanup. No hotel channel records are created.
Physical receiver compatibility, commercial source quality and staff message
delivery require separate checks.

### Check recovery of the streaming service

After the playback warning has cleared, test an unresponsive streaming process
on the same isolated, idle VM. Run this once on a copy with no streaming service
restart attempts in the last hour. It suspends the HLS service, waits for a
staff incident, checks that the watchdog restarted the process once and waits
for two good readings and resolution of the same incident. Then repeat the
playback test to check that the replacement process can serve both TV and radio.

```sh
vm_ssh 'python3 -u - recover-iptv-hls' < os-image/tests/full-appliance.py
vm_ssh 'python3 -u - verify-playback' < os-image/tests/full-appliance.py
```

### Measure TV and radio failover under CPU pressure

On a disposable, isolated QEMU appliance with four vCPUs and the four test
NICs, wait for slot confirmation and run the following from the checkout.

```sh
vm_ssh 'python3 -u -' < os-image/tests/iptv-load.py
```

For independent TV and radio measurements, use the following command.

```sh
vm_ssh 'python3 -u - --independent' < os-image/tests/iptv-load.py
```

The default cold tune is radio. Repeat with
`python3 -u - --independent --silent-kind TV` to check video startup as
well. The test checks the downloaded backup segment for H.264 and AAC
on TV and AAC alone on radio. Compare the same `silentKind` across runs.

In this mode each player reads a healthy playlist before the cut and polls
on its own thread while a third channel starts. The default mode polls all
three sequentially after the new tune request. Compare like modes across
builds. Times include retrieving an actual media segment from the worker.
They exclude player buffering, screen rendering and the hotel LAN.

The test launches a separate worker on a private Unix socket in a temporary
directory. It uses the installed runtime and distribution by default. To
compare a build before packaging, copy its compiled `dist`, package.json and
matching production dependencies into a temporary location inside the guest.
For example, use `python3 -u - /run/qa-iptv-fast/dist` instead of `python3 -u -`.
The test leaves the installed service running. It requires no hotel records,
external streams or guests.

The fixture encodes a 160 × 96, 12 fps test clip before applying pressure.
Three bounded CPU loops run alongside a loopback multicast sender. TV and
radio start on the primary. With both playing, the test cuts that group and
tunes an additional channel with a silent primary. It verifies the
backup media codecs, stream status, discontinuity and continued progress.
A CPU busy fraction below 70% invalidates the run. Each RESULT contains
the measured busy fraction and elapsed seconds to retrieve media. Times
include polling, and silent tuning is measured from the cut. Compare multiple
runs on the same guest. This measures segment delivery under CPU contention.
It cannot establish viewer stall time or production channel capacity.

## Recover across two signed OS releases

Use a fresh clone of the serial A/B factory image on the four isolated QEMU
ports above. Keep the same writable disk, EFI variables, SSH key and serial log
throughout. Use a disposable signing CA and synthetic guest records. Include the
recovery credential in the shared state when commissioning the test image.
Check both RAUC signatures and compare each signed root checksum to the bytes
of partition A of its respective factory image before starting. Use different
application builds and IPTV worker code so returning to stale containers or a
mismatched worker will fail the test.

After each normal boot, wait for `/run/casting-slot-confirmed` and upload the
scripts again because `/run` is temporary. Run these commands from the repository
root using the isolated `vm_ssh` function above.

```sh
send_checks() {
  COPYFILE_DISABLE=1 tar -C os-image/tests -cf - full-appliance.py signed-rollback.py |
    vm_ssh 'mkdir -p /run/qa && cd /run/qa && tar xf -'
}
send_checks
vm_ssh 'cd /run/qa && python3 -u full-appliance.py save && python3 -u signed-rollback.py baseline' > baseline.log
```

Stop on any failure. Check the baseline PASS lines. Follow the signed install
procedure in [the A/B guide](../ab/README.md) using read-only update media.
After reboot into the newer slot, run the candidate phase once.

```sh
send_checks
vm_ssh 'cd /run/qa && python3 -u signed-rollback.py candidate' > candidate.log
```

After it passes, reboot to appliance recovery, authenticate locally and select
System Restore. Check the slot and version in the confirmation prompt before
approving. Once the previous OS is confirmed, run the last phase. Substitute
the actual versions in the serial check.

```sh
send_checks
vm_ssh 'cd /run/qa && python3 -u signed-rollback.py restored' > restored.log
python3 os-image/tests/verify-ab.py serial.log A:1.0.15 B:1.0.18 restore A:1.0.15
python3 os-image/tests/signed-rollback.py compare baseline.log candidate.log restored.log
```

The final command compares evidence digests with their first appearance in the host logs.
The test verifies both stays through the API, including the message, scheduled
wake-up and actual bytes of each uploaded file. It also checks the boot identity,
service health, image IDs, IPTV worker, saved portal title and gateway settings.
Complete the run within 12 hours so the scheduled calls are still pending.
This checks compatibility with the shared database across this pair of releases.
Repeat for each update, especially when migrations change the schema.

If a trial ends before the candidate phase starts, allow GRUB to select the
prior slot. After it passes boot health, send the checks again and run
`python3 -u signed-rollback.py fallback` inside /run/qa. Compare its baseline
evidence digest with the original host log. For an early interruption use
`A:1.0.15 B-cut A:1.0.15` as the serial sequence. Append the next trial and
restore to the same sequence if reusing the disk. Never treat an interrupted
boot as proof that the candidate ran successfully.

The application image loader uses the shared Docker image store. A changed
tag causes the previous Compose project to stop before import. An exact
image ID in the cache can be retagged. On normal shutdown Compose removes
containers and the project network while keeping the named PostgreSQL and
media volumes. Keep persistent data in those volumes or shared state. Files
written only to a container's writable layer will disappear on shutdown.

For a failed fallback check followed by an automatic retry of the same
release, include the failed attempt in the evidence. For example, use
`A:1.0.15 B-cut A:1.0.15-retry A:1.0.15`. The retry requires a logged health
failure with no other eligible slot, a restart and a final confirmation on the
same version. An early interruption alone cannot establish the candidate
version. Retain the installation transcript and signed root digest too.

### Optional catalogue acceptance

Run with a fresh synthetic property, the three isolated service containers, hybrid-only SSH and an ML-DSA release pin on the A/B root. Copy full-appliance.py, signed-rollback.py and catalog-guest.py together into a private guest directory. First run full-appliance.py save and signed-rollback.py baseline. Preserve the baseline evidence digest outside the guest.

Run catalog-guest.py exercise before the failed-update drill. It verifies container limits, restarts the unconfigured PMS adapter, checks recovery of an intentionally terminated SNMP process, then leaves FreeRADIUS intentionally stopped. Use the normal casting-install-update path with the disposable signed trial and its adjacent .mldsa file. Keep a failed trial away from distribution channels. After automatic fallback run signed-rollback.py fallback, compare the baseline digest and run catalog-guest.py after. This verifies that the administrator stop persisted and explicitly starts FreeRADIUS again. Retain the serial capture and check it with verify-ab.py.

For the custom workload drill, load an independent Linux AMD64 Alpine Docker archive in the isolated guest. After the other fault probes, place workload-guest.py alongside full-appliance.py and run `python3 workload-guest.py deploy "$ALPINE_ID"` using its full image ID. The fixture checks rejection before approval, authenticated deploy, HTTP responses, limits, restart, stop and start. Leave this extra container running during the trial update. When slot A confirms again run `python3 workload-guest.py after "$ALPINE_ID"` before the exact platform image count check. This verifies the original container ID and application response, removes the test container and revokes the profile. The test assumes no other custom profiles are present.

### Slow emulated disks

For the isolated QEMU test with a synthetic property, use two virtual CPUs and at least 1664 MiB of guest RAM. A one-CPU run stalled during the inactive slot write. Record serial output and preserve the disk before attempting recovery from a stalled write. Verify the original slot, unchanged data digest and ineligible trial slot before retrying.

After the baseline and before starting the installer, run `bash prepare-update-vm.sh` inside the disposable guest if testing this constrained virtio setup. The helper requires confirmed slot A, ineligible B, /dev/vda4 and the synthetic baseline. It moves any recognised private staging directory left over from an earlier boot to /home/rollback-evidence. Allow enough state space for both copies. It sets dirty page thresholds to 8 and 32 MiB and temporarily disables virtio writeback latency throttling. Reboot restores the defaults. Record these conditions in test results. The helper is separate from the installed update service and is unsuitable for a production site.

### Encrypted appliance and CPU load

Use the isolated four-port QEMU guest with no staff webhook. Provision a unique LUKS2 volume and enrol its virtual TPM. Keep the offline key external. Record a manual first unlock and verify automatic unlock after a power cycle without sending any input to the console. The encrypted health phase verifies the backing device, active mapping, Docker, home, gateway, service state and commissioning directories.

After the baseline and before intentionally stopping any services, place monitor-load.py next to full-appliance.py inside the test guest. Run `python3 -u monitor-load.py`. The drill runs one CPU worker per available processor for about three minutes with a separate worker deadline. It checks aggregate CPU use, all watchdog targets, fresh watchdog samples, incident history and catalogue restart counts. Keep signing and CPU stress separate on a memory-limited host. The load generator is a test tool and is never installed as a production service.

For a signed maintenance release that changes the root version and keeps the same container and IPTV payloads, run `python3 -u signed-rollback.py upgrade` after the new slot is confirmed. It requires a newer version on the other slot and exact original image IDs, IPTV digest, network plan, stay, guest message, wake-up and media. Compare the recorded baseline digest against the original host copy. Use the existing `candidate` phase when testing different application payloads and `fallback` when testing an automatic return to the original version. For the custom container drill, verify continuity and remove the fixture before checking the exact platform image inventory.

### What counts as a healthy recovery

Keep a host copy of the baseline digest, serial boot sequence, per-sweep timings and catalogue start counters. Treat any missed service, automatic restart during steady-state stress, stale watchdog or missing final service as a failed run. The normal web deadline is seven seconds. Under Linux CPU pressure of at least 10 percent over ten seconds, a local web probe may take up to 22 seconds and a Unix socket probe up to 12. A slow response still needs a valid body. Infrastructure checks share one systemctl call. The 85-second service limit allows time for a single recovery command after a delayed sweep.

For the failed trial, apply the unconfirmed firewall change immediately before reboot. Check the previous confirmed rule and absence of the temporary rule after fallback. A rollback is incomplete while the portal is restarting or the switch firewall is holding traffic. The gateway allows up to 90 seconds for an HTTP 200 readiness response with the expected guest subnet before retrying the transaction. Check that an unavailable or mismatched policy leaves the hold in place. After both upgrade and fallback, verify the saved operator stop before restarting FreeRADIUS. Repeat the load drill after the service inventory is healthy again.

### Backend under scheduler contention

The appliance catalogue overlay gives the backend 8192 relative CPU shares. This changes CPU scheduling under contention without reserving a CPU or changing watchdog deadlines. On a new installation and after an update, confirm the effective setting before the load drill. Run these commands only on the disposable guest.

```bash
set -eu
id=$(docker ps -q --filter label=com.docker.compose.project=casting-platform --filter label=com.docker.compose.service=backend)
test "${#id}" -eq 12
test "$(docker inspect --format '{{.HostConfig.CpuShares}}' "$id")" = 8192
python3 -u monitor-load.py
```

When testing per-device commissioning, keep the bootstrap password outside the image. In the disposable QEMU guest only, pipe it into a root-owned mode 0600 file at /run/qa/admin.secret on tmpfs through the authenticated test harness. Recreate the fixture after each reboot. Verify the commission record, console certificate, SSH host identity, application settings and LUKS UUID against the initial host-side evidence. Never include the password in test reports or command arguments.
