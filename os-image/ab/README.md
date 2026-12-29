# Installed A/B appliance

## Measure the pilot server before hardware selection

Run the read-only sampler directly on the Linux host. Select actual physical interface names from Gateway & ports. Replace the examples below. The sampler reads kernel counters without installing a service or generating traffic.

```sh
python3 os-image/ab/pilot_profile.py --port port1 --port port2 --interval 2 --samples 300
```

Collect separate windows at idle, during a representative mix of casting, guest traffic and IPTV, and during failover. Record the active device and channel counts, codec mix and number of software conversions alongside each output. Compare p95 and peak CPU utilisation, memory in use, per-port throughput and observed errors or drops. Review missing intervals before accepting the results. Counter resets and disappearing links leave gaps. Keep VLANs and their physical parent separate to avoid double counting.

These are observed rates. Determining maximum throughput requires controlled traffic on an isolated appliance. A container can see Linux VM CPU and memory totals alongside its own network namespace. Do not use those values to size a physical site. Pair the server profile with measurements of actual playback on the target TV and dongle.

## Make one signed release and provision each server separately

Use a clean source checkout for each release. Keep three roles separate. The build host produces a credential-free OS. The offline signer signs the release. The provisioning host creates a different encrypted state volume for every appliance. A site with two servers needs two device IDs. See [appliance security](../../docs/APPLIANCE_SECURITY.md) for the hardware and recovery requirements.

### 1. Build the reusable root

Start in the repository root on a disposable amd64 Linux builder with Bash, Docker BuildKit, Node/npm, Debian packaging tools, e2fsprogs, Python 3 and the prerequisites in this guide. Use absolute paths and a new private workspace outside the checkout. Use the approved public RAUC CA and ML-DSA-65 key. Never put custody identities, signing keys, service secrets or site credentials into a build context. The release stage enables the service catalogue and hybrid console automatically.

```bash
set -euo pipefail
umask 077
version=1.3.0
docker build --no-cache --platform linux/amd64 -f os-image/ab/debian.Dockerfile \
  -t aurora-base:"$version" os-image/live-build-config/config/package-lists
container=$(docker create aurora-base:"$version")
docker export "$container" > "$WORK/debian.tar"
docker rm "$container"
bash os-image/build.sh --release-stage
sudo bash os-image/ab/build-staged-root.sh "$WORK/debian.tar" \
  "$PINS/trust.pem" "$PINS/pq.pem" "$version" "$WORK/root.ext4"
```

On a shared filesystem that changes directory timestamps during reads, use
`sudo env AURORA_SHARED_STAGE=1 bash os-image/ab/build-staged-root.sh` with the same arguments.
This streams the trusted stage through Python and compares the file inventory before
and after the copy. Stop writers first. Any detected file changes abort assembly.

The root builder uses chroot. Run it only on trusted build inputs. It checks the package database, systemd units, application inventory, encrypted profile and filesystem. Record the source revision, dependency versions, image IDs and checksums for release approval. Rebuild from approved dependencies for a new release. The Debian and application base tags can change over time.

### 2. Sign and verify

Use a trusted Node runtime with ML-DSA-65 support, RAUC and squashfs-tools. Transfer only the release and required public materials to the provisioning host. Deliver authenticated trust pins independently. Keep the detached signature next to the bundle.

```bash
CASTING_RELEASE_PQ_KEY="$SIGNER/pq.key" bash os-image/ab/sign-bundle.sh \
  "$WORK/root.ext4" "$version" "$SIGNER/cert.pem" "$SIGNER/sign.key" \
  "$PINS/trust.pem" "$WORK/release.raucb"
bash os-image/ab/verify-root.sh "$WORK/root.ext4" "$WORK/release.raucb" "$PINS"
```

On the trusted Linux provisioning host use root, a private tmpfs at /run, disabled swap or encrypted swap, a private local staging filesystem with hard links, loop and device mapper support, age, cryptsetup, OpenSSL, Node, RAUC and the factory disk tools below. Disable core dumps and command tracing. Use an existing authoritative root-owned inventory directory with mode 0700, backed up separately. Keep it outside the output and RAM staging directories. Use one consistent inventory across stations. Separate copies cannot enforce uniqueness.

### 3. Issue one device

Prepare a trusted read-only directory named by PUBLIC with trust.pem and pq.pem, one approved Ed25519 operator public key in operator.pub, and one native age public recipient each in admin.pub and recovery.pub. Check fingerprints with both custodians. Use distinct recipients and restrict the operator key to this device. Use lowercase ASCII letters, digits and hyphens for site and device identifiers, starting with a letter or digit, up to 48 characters. Supply a new absolute destination that does not exist, under a private parent.

```bash
ulimit -c 0
bash os-image/ab/provision-site.sh "$SITE" "$DEVICE" "$PUBLIC" "$INVENTORY" \
  "$WORK/root.ext4" "$WORK/release.raucb" "$NEW"
cmp "$NEW/SHA256SUMS" "$INVENTORY/$DEVICE/complete.sha256"
(cd "$NEW" && sha256sum -c SHA256SUMS)
```

Provisioning verifies the private root copy against both signatures and the manifest before reserving the device. The encrypted state holds unique database and application secrets, salted administrator and maintenance verifiers, the operator public key, site metadata and a per-device localhost TLS identity. The inventory holds public metadata, a certificate and two encrypted handoffs. Each custodian independently checks their handoff on a protected system. Validate the site, device and issuance against issued.json. The admin envelope contains the bootstrap username and password. The recovery envelope contains the offline disk passphrase and maintenance password. Keep decrypted values out of logs, arguments, persistent files and tickets. Do not release a disk until both handoffs are recoverable. If issuance fails, quarantine partial output and reconcile the reservation with the custodians before assigning a new device ID. Never reuse an issued image.

On each custodian host, use that role’s own identity, envelope and the authenticated site.json. Set ROLE to admin or recovery. This checks the record and required fields without printing credentials. Confirm the actual unlock and login separately on the intended device.

```bash
set -o pipefail
age -d -i "$IDENTITY" "$ROLE.age" | python3 os-image/ab/check-handoff.py "$ROLE" "$SITE" "$DEVICE" site.json
```

### 4. Commission and update

Compare the disk and receipt to the trusted inventory immediately before imaging an empty server. The receipt must travel through an authenticated channel. It covers the factory disk, site record and LUKS UUID. The release signatures cover the OS payload. Check UEFI and TPM policy independently. Only the shared state partition is encrypted. Commission on an isolated network. Unlock once at the console, compare the LUKS UUID and site record, verify SSH host keys out of band, then use the following commands on the new primary.

```bash
casting-enroll-state-tpm --enroll
casting-enroll-state-tpm --verify-primary
```

Cold boot and verify unattended unlock, slot health, management login and recovery access. Use the inventory console.pem as a per-device trust pin over the authenticated localhost management tunnel. Track certificate expiry and rotate before the one-year lifetime ends. Change the bootstrap password, restrict management access, enrol the separate fleet identity and confirm backups. Test hardware recovery before enabling unattended maintenance. Use only newer signed bundles and their detached signatures for updates. Never replace the state partition, restore a factory image over a hotel, or clone a commissioned VM to create a second site.

## Alternative encrypted build from live media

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

The hub can do all of this for many hotels, a few first: see [System updates](../../docs/FLEET.md#system-updates).
A second argument to `casting-install-update` is the version you expect. A file that holds another one is refused.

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
bundled Node binary in `/opt/iptv-hls/build-hashes.json` and
`/opt/iptv-probe/build-hashes.json`. Keep the staging
checkout and the slot builder at the same revision. Before creating the slot,
`prepare-root.sh` checks the extracted files against the build hashes and the
current sources and checks for FFmpeg and ffprobe. If an older live image lacks
either file or the inputs differ, rebuild the live image from a clean checkout.
The hashes detect packaging mistakes. RAUC authenticates the signed update.

Run `python3 os-image/tests/test_iptv_payload.py` from the project root for
the packaging checks. After installation use the
[virtual playback test](../tests/FULL-VM.md#verify-iptv-failover-on-an-installed-ab-guest)
to check the signal probe, stream switch and staff warning together.

### Catalogue and hybrid console on an installed appliance

Build with OS_SERVICE_CATALOG=1 to embed the FreeRADIUS, PMS adapter and SNMPv3 supervisors. Add OS_CONSOLE_TLS=1 for a separate strict TLS 1.3 management listener on 127.0.0.1 port 8443. These switches are opt-in. The listener keeps existing TV and health-check routes unchanged. Protect the original HTTP paths at the network boundary. This profile does not replace certificate management, device authentication or guest network isolation.

For a new state volume with this listener, set CASTING_CONSOLE_CERT_DIR when invoking state-image.sh. This directory must contain a fullchain.pem issued for localhost, its corresponding unencrypted key.pem and the trusted ca.pem. Use a separate private issuer and key per deployment. Commission the directory through a trusted path on an existing state volume before updating. The files belong in /srv/casting/commission/console, directory 0750, files 0640, owner root and group 33. The proxy runs as UID and GID 33. Check expiry and rotate before it affects boot confirmation. Do not put private materials in a release root. Use a client with hybrid key exchange support over an authenticated management tunnel and validate the certificate against the commissioned CA.

During each boot the slot gate checks each catalogue image ID and Docker health status. The supervisors perform local protocol checks. A saved operator stop remains healthy. When the console is included the gate also checks certificate trust, hybrid TLS and rejection of legacy handshakes. Both slots must carry appropriate policy and commissioning files. See [Post-quantum rollout](../../docs/POST_QUANTUM.md) for the separate build-root.sh release pin, SSH exchange policy and signing key.

### Controller disk planning

Run `python3 os-image/ab/capacity.py --disk-gb 64` for a read-only factory layout estimate. On the offline build host, supply `--root release.ext4 --state state.luks` to check actual image lengths. The tool reads the ext4 superblock of an unmounted root and only the file metadata of state. It reports a nonzero exit status if the requested disk is too small. It does not unlock state, inspect guest data or replace signature and filesystem checks.

The standard layout reserves 6 GiB each for A, B and recovery plus 16 GiB of persistent state and 66 MiB of boot and alignment space. The initially empty B slot must fit the next update. Sparse raw files can occupy less space on the build machine. Extra physical space beyond the image does not automatically increase state capacity.

For a pilot, measure CPU, memory, throughput, state growth and writes during casting, concurrent streams, WAN failover, backups and a full update. Include container layers, logs, recordings, uploaded media and temporary recovery space. Size local storage separately from the Fleet database and cloud dashboards. Keep recovery intact and verify both updates and rollback before changing slot sizes.

### Controller footprint measurements

The build stages the backend, console, casting proxy, guest TV and PostgreSQL archives with gzip level 1. They keep the existing .tar names. Docker detects compression during loading. The image ID checks and signed release workflow stay in place. On five cached amd64 images the raw archives totalled 1,421,686,272 bytes and the compressed copies totalled 555,577,259 bytes. Every image ID matched and every archive decompressed to the original bytes. These figures exclude the base OS, catalog services and site data.

The appliance backend keeps the Prisma migration CLI as a production dependency. Its final image excludes development dependencies. The backend and casting proxy keep npm downloads on temporary build mounts. On the local builder the backend image went from 465,336,162 to 366,295,594 bytes and the casting proxy from 180,899,351 to 178,953,847 bytes. Both ran on an isolated network with a disposable PostgreSQL database. The backend applied 74 migrations offline. The native gateway and other host sockets were absent during that container test.

Recheck these numbers on a new signed build before changing the partition geometry. Compressed archives reduce staging space. The running Docker store still needs expanded layers, and A/B update space and recovery must remain available. Measure actual resident memory and throughput on the intended server with active streams and an update in progress.
