# Installed A/B appliance

## New encrypted appliances

Use the [LUKS2 provisioning steps](../../docs/APPLIANCE_SECURITY.md) to generate and escrow a unique disk key, provision recovery authentication and prepare a trusted builder. Use a root-owned key file on tmpfs, the public ML-DSA pin and a new output directory. For the hybrid HTTPS console also set CASTING_CONSOLE_CERT_DIR. Build the live input with the required service catalogue and console flags first.

```sh
export CASTING_STATE_KEY_FILE CASTING_RELEASE_PQ_PIN
./build-encrypted.sh "$LIVE" "$TRUST" "$VERSION" "$ENV_FILE" "$KEYS" recovery.scrypt "$NEW_DIRECTORY"
```

This entry point fails closed when the keys or encrypted profile are absent. Each new server needs its own factory build. Only the shared state partition is encrypted. Keep the offline key separate from the disk, software TPM, operator credentials and private release keys. Enrol the TPM after first console unlock. Test unattended boot and recovery before enabling automatic updates. For every subsequent root build use `CASTING_STATE_MODE=luks2` and the matching public release pin. Distribute signed updates only. The factory disk and state image are for first installation.

## Existing plaintext profile

The following commands produce unencrypted state for a separate legacy profile. They cannot convert a deployed appliance.

Build on a dedicated amd64 Debian 12 Linux builder. Use a clean checkout and the
usual os-image/build.sh workflow with unique commissioning credentials. Its live
image is an intermediate input. Install the **factory disk** for UEFI A/B operation.
The disk contains two 6 GiB ext4 OS partitions, an EFI partition, 16 GiB of
application state and a separate 6 GiB [recovery system](recovery/README.md).
Allow at least 35 GiB of usable disk space. Never write a factory disk over a deployed hotel. There is no
in-place partition conversion in these commands.

The builder needs root, RAUC, squashfs-tools, mtools, dosfstools, e2fsprogs,
fdisk, grub-common and grub-efi-amd64-bin. Use an empty private output directory.
Run from os-image/ab with LIVE pointing to the new image, TRUST pointing to the
release CA certificate, and ENV_FILE and KEYS pointing to this unit's private
environment file and authorized SSH public keys.

```sh
umask 077
./build-root.sh "$LIVE" "$TRUST" 1.0.0 root.ext4
./recovery/casting-recovery --make-password > recovery.scrypt
./state-image.sh "$ENV_FILE" "$KEYS" state.ext4 recovery.scrypt
./factory-image.sh root.ext4 state.ext4 factory.img
```

Only A is initially enabled. The verified UEFI test profile uses OVMF without
Secure Boot. The boot loader lives on the EFI partition. RAUC verifies signed
verity bundles for casting-gateway-amd64-ab-v1. Firmware Secure Boot and continuous root verification are separate deployment concerns.
The state disk contains the provisioned credentials and host keys, Docker data
including database and media volumes, gateway plans, device/PMS/portal state,
backup controls and RAUC status. Keep this disk private. The OS bundle must
never contain private signing keys or a hotel's provisioning files.

## Release and installation

Build a new root from the next clean image. Use the public trust anchor in the
root and keep the private key on a separate signing machine. The signer must
have an in-date certificate chaining to the installed CA. Use increasing versions
with three numeric components. Keep data migrations compatible with the previous
slot. Take a tested backup before changing the database schema. OS rollback
retains the shared state, including database writes from a trial.

```sh
./build-root.sh "$NEXT_LIVE" "$TRUST" 1.0.2 next.ext4
./sign-bundle.sh next.ext4 1.0.2 "$CERT" "$SIGNING_KEY" "$TRUST" next.raucb
```

On the appliance, stage the signed release from private read-only media. Run
these commands as root during an approved maintenance window.

```sh
rauc status
casting-install-update /mnt/updates/next.raucb
# Only following a successful install
systemctl reboot
```

GRUB records the attempt before transferring control. The service checks the
database-backed services endpoint, CMS API proxy, management page, TV page,
casting, host sockets and service units. It marks the slot good only after
the checks pass. A persistent service failure or an expired 20-minute health
window triggers a reboot to the usable fallback. A kernel panic requests a
reset. A hard hang before userspace still requires a platform watchdog or a
manual reset. GRUB skips an exhausted trial at the next boot. On recovery-enabled factory disks, three consecutive
unconfirmed starts trigger offline checks, including when no fallback is available.
Older four-partition disks keep their original no-fallback behavior.

Inspect `rauc status`, `journalctl -b -u boot-healthy` and
`/srv/casting/rauc/boot.log`. A failed trial may remain first in GRUB's
ORDER even when disabled. The recovered slot repairs that ordering after
passing checks. The installer requires a healthy current slot and refuses
to supersede a staged update. The wrapper's version comparison is an operator
guard. A root administrator can bypass it by invoking RAUC directly.

## Regression test

Use a disposable four-port VM as described in ../tests/FULL-VM.md with UEFI
firmware, a writable copy of the factory disk and **automatic reboots enabled**.
Keep the same boot variables, disk and NIC addresses. Use a separate test key.
On a commissioned copy containing the saved acceptance fixtures, run
`python3 full-appliance.py verify` inside the guest before and after the trial.
For a safe fault injection, add a systemd drop-in in the test release only
that clears ExecStart, sets it to /bin/false and sets Restart=no for
iptv-hls.service. Verify a damaged signature is rejected without changing
GRUB state. Install the validly signed faulty release and reboot once.
The expected boot log shows A confirmed, B checking, B failed with rollback=A,
then A confirmed. Check the actual boot ID changes, disabled B, live network
rules, all API checks and the saved PostgreSQL setting. Check the serial log
for any failed unmount or media-removal prompt. Keep faulty releases out of
all production distribution paths.

Run `python3 ../tests/verify-ab.py SERIAL_LOG` against the serial output of the three boots.

## Startup under CPU pressure

The installed profile sets six-minute startup timeouts for containerd and Docker,
and three minutes for the backup health check. Startup CPU weights favour the
runtime and daemon during boot. The service overlay staggers startup through dependencies,
with five minutes per Docker request, fifteen minutes for startup and six
minutes for shutdown. A separate twenty-minute health gate runs after startup.
The loader compares the cached image IDs in a batch before reconciling differences.
It requires an initial successful backup status publication on this boot, running
runtime and image loader units, all application checks and a healthy active slot.
A successful status publication can report an overdue backup. The check tests
the monitoring service, not the age of the last backup.

If a dependency failure skipped the Compose job, the gate requests it once
after Docker becomes ready. Explicit failures of the image loader or Compose
remain failures. When diagnosing a slow boot, inspect
`journalctl -b -o short-monotonic -u containerd -u docker -u casting-backup-health -u casting-boot-health`
and `systemctl show containerd docker casting-backup-health -p NRestarts -p Result`.

### Repeatable stress check

Use the isolated test disk and keys described above. Start on B and alternate
healthy and faulty releases. For the pressure fixtures only, start four CPU
workers on the four-vCPU test VM at containerd startup. Limit them to about
three minutes. Add separate test-only ExecStartPre delays of 100 seconds for
containerd and 35 seconds for casting-backup-health to cross the former
startup deadlines deterministically. Record load, CPU time and unit results
including restart counts. On every confirmed boot, run the full appliance
verification, compare the identity and provisioned settings with the baseline,
and check the GRUB flags. Never distribute a test release. Finish by installing
clean signed versions on both slots.

Pass the expected sequence after the serial log. A trailing minus indicates a
failed trial that must reboot into the previous confirmed version. Without a
sequence the original three-boot A, failed B, recovered A check is used.

```sh
python3 ../tests/verify-ab.py SERIAL_LOG B:1.0.2 A:1.0.3 B:1.0.4- A:1.0.3 B:1.0.5 A:1.0.6- B:1.0.5 A:1.0.7
python3 ../tests/test_slot_startup.py
```

For a known interruption during first boot, keep both serial logs and join
them in order. Use `-cut` only for the unfinished trial. The check requires
the alternate root to have started without a recorded outcome or reboot,
followed by confirmation of the previous slot and version. If power was lost
before the health check printed a version, specify only the interrupted slot.
Keep the installer log to identify the attempted release.

```sh
cat first-boot.log recovery.log > combined.log
python3 ../tests/verify-ab.py combined.log B:1.0.13 A-cut B:1.0.13
```

## Watchdog state and boot confirmation

The slot builder requires a live image with the watchdog enabled and the report
mounted read-only in the backend. The boot check waits for the timer and a
completed report from this boot. The watchdog defers recovery and outbound
notifications until the slot is confirmed.

The system creates `/srv/casting/casting-monitor` on boot, including on older
state partitions. Both updated slots use this shared directory for incident
history and restart limits. A release without the watchdog cannot monitor
services while it is booted. Existing slot-local history from builds before
this change is not imported.

On A/B appliances, provision the optional root-only webhook at
`/srv/casting/commission/monitor-webhook.json`. Create or remove
`/srv/casting/commission/monitor.pause` to persist or release a maintenance
hold across slot changes. Keep the links in `/etc` intact. For a hold that
expires on reboot use `/run/casting-monitor.pause`. No credentials belong
in the report directory.

## IPTV release checks

Use Python 3 on the builder. During live staging, `os-image/build.sh` records
the IPTV sources, dependency metadata, compiled modules, systemd unit and
bundled Node binary in `/opt/iptv-hls/build-hashes.json`. Keep the staging
checkout and the slot builder at the same revision. Before creating the slot,
`prepare-root.sh` checks the extracted files against the build hashes and the
current sources and checks for FFmpeg and ffprobe. If an older live image lacks
this file or the inputs differ, rebuild the live image from a clean checkout.
The hashes detect packaging mistakes. RAUC authenticates the signed update.

Run `python3 os-image/tests/test_iptv_payload.py` from the project root for
the packaging checks. After installation use the
[virtual playback test](../tests/FULL-VM.md#verify-iptv-failover-on-an-installed-ab-guest)
to check the signal probe, stream switch and staff warning together.

### Catalogue and hybrid console on an installed appliance

Build with OS_SERVICE_CATALOG=1 to embed the FreeRADIUS, PMS adapter and SNMPv3 supervisors. Add OS_CONSOLE_TLS=1 for a separate strict TLS 1.3 management listener on 127.0.0.1 port 8443. These switches are opt-in. The listener keeps existing TV and health-check routes unchanged. Protect the original HTTP paths at the network boundary. This profile does not replace certificate management, device authentication or guest network isolation.

For a new state volume with this listener, set CASTING_CONSOLE_CERT_DIR when invoking state-image.sh. This directory must contain a fullchain.pem issued for localhost, its corresponding unencrypted key.pem and the trusted ca.pem. Use a separate private issuer and key per deployment. Commission the directory through a trusted path on an existing state volume before updating. The files belong in /srv/casting/commission/console, directory 0750, files 0640, owner root and group 33. The proxy runs as UID and GID 33. Check expiry and rotate before it affects boot confirmation. Do not put private materials in a release root. Use a client with hybrid key exchange support over an authenticated management tunnel and validate the certificate against the commissioned CA.

During each boot the slot gate checks each catalogue image ID and Docker health status. The supervisors perform local protocol checks. A saved operator stop remains healthy. When the console is included the gate also checks certificate trust, hybrid TLS and rejection of legacy handshakes. Both slots must carry appropriate policy and commissioning files. See [Post-quantum rollout](../../docs/POST_QUANTUM.md) for the separate build-root.sh release pin, SSH exchange policy and signing key.
