# Appliance startup and recovery

Use the [factory build](../README.md) on a new disk with a clean Debian 12 amd64
root. The QEMU test uses OVMF. Keep a verified rescue USB, the release trust
anchor, a backup of shared data and a tested restore procedure. A signed RAUC
update replaces a system slot only. It cannot repartition an installed disk,
refresh the factory recovery partition or replace its embedded GRUB. Refresh
the recovery image and its EFI copy together during a planned reimage. A
four-partition installation needs a separately commissioned disk and migration.

## Startup sequence

* The EFI program embeds `ab/grub.cfg`. Esc during the three-second prompt
  requests manual recovery. Standard builds use the local keyboard and screen.
  Build with `CASTING_CONSOLE=serial` for a managed 115200 serial console.
* GRUB uses the ESP on its own disk, updates RAUC trial flags, saves
  `last_attempt`, `boot_pending=1` and increments `boot_fail_count` before
  handing off to Linux. Failed trials still yield to the other eligible slot.
  A panic requests reboot in 15 seconds. A hard freeze needs a watchdog
  or a manual reset. A power interruption during startup also counts.
* The multi-user target starts `boot-healthy.service` after the target becomes
  active. The compatibility name is `casting-boot-health.service`. The service
  validates the appliance, marks RAUC good, records the confirmed release for
  the slot and clears both flags and the retry guard. A persistent application
  failure requests a reboot. See `/srv/casting/rauc/boot.log`.
* At three unconfirmed attempts, or with no eligible trial, GRUB loads
  partition 5 and `auto-repair.target`. A failed environment read or write
  goes to manual recovery. This independent kernel and userspace ignore
  production fstab mounts. Recovery and Safe Mode never confirm a slot.
* The console identifies sibling partitions by disk, number and GPT name.
  It checks the ESP read-only, preens offline ext4 root (including /boot)
  and state, and rechecks corrected ext4 filesystems. These checks disable
  speculative reads to limit pressure on small virtual disk queues. A blocked
  storage device can still require manual intervention. It compares the EFI
  fallback loader with the embedded factory copy, replaces mismatches, and
  checks firmware entries when efibootmgr is installed. This layout starts
  directly from the standalone EFI binary. Running update-grub alone has
  no effect on that binary. Reordering NVRAM requires operator confirmation.
* An interrupted package transaction triggers an offline configure pass
  on the affected slot, a second dpkg audit and an APT dependency check.
  Package scripts run as root. Only use trusted appliance images. An
  interrupted update requiring downloads or a failed check goes to the menu.
  Recent unit and module failures come from the slot journal, saved health
  report and DKMS files. Missing logs cannot prove a driver healthy.
* Only a verified repair permits an automatic retry. The bootloader receives
  a zero count and `repair_attempted=1`. Another incident before healthy
  confirmation requires intervention. The JSON lines log lives on the
  running recovery filesystem at `/var/log/boot-repair.log`. Use menu 7
  to read the most recent entries. Safe Mode logs to its running slot.
  For inspection from the normal OS, mount partition 5 read-only with
  `ro,noload` and read the same relative path.

## Operator console

Generate a separate long maintenance passphrase for each appliance following
the factory instructions. Store it in the operator vault. The root-owned
mode 0600 scrypt verifier goes in `commission/recovery.scrypt` on the state
partition. Omitting the fourth state builder argument disables authenticated
actions. Missing credentials, inaccessible state or a lost passphrase require
trusted external maintenance media. There is no factory password. Protect
physical and firmware access. This design assumes a trusted disk and console.
RAUC signatures do not authenticate the on-disk EFI executable or recovery root.

1. **Startup Repair** repeats checks and prints the log tail if intervention
   is still necessary. A missing EFI executable that prevents GRUB itself
   from starting requires external boot media.
2. **Uninstall updates** shows recent APT history. Only complete, upgrade-only
   transactions with unchanged installed versions qualify. Review the
   simulation and confirm. Keep the previous packages in the APT archive
   cache under /var/cache/apt/archives. Only root-owned files with matching
   package, version and architecture are used. No downloads or removals are permitted. For mixed, kernel
   or loader updates use K to select the other confirmed release.
3. **System Restore** checks the other ext4 slot, its confirmation marker,
   version and kernel files before changing the boot order. The available
   restore point is the last confirmed release still present there. The
   first factory installation has no previous release. A new update
   overwrites the inactive slot. Shared hotel data and the state-backed
   /home survive slot changes. Existing installations need a separate
   migration of any slot-local home directories before relying on this.
4. **Startup Settings** selects a one-shot profile for the last attempted
   system. Minimal and Debug use `safe-minimal.target`. Debug adds a comma
   separated module list. Command uses `safe-command.target` and opens an
   authenticated TTY without pulling in the production multi-user stack.
   Networking uses `safe-network.target` with networkd and resolved. Only
   enable it on an isolated network. All profiles use nomodeset and suppress
   common GPU drivers and automatic modules-load. Built-in kernel drivers
   cannot be unloaded this way. If the selected kernel cannot start, use Esc
   to return to the independent console. A Safe Mode reboot preserves the
   failure budget. Option 8 explicitly authorizes a fresh trial.
5. **Root terminal** opens a privileged shell on the running environment.
   In recovery, identify the failed slot with lsblk and grub-editenv before
   mounting anything. Never run fsck on a mounted filesystem. Optional
   networking ends with a reboot to the recovery menu when the shell exits.
6. **UEFI settings** requests firmware setup on supported hardware.
7. **Repair log** displays the twenty latest events.
8. **Retry normal startup** starts the selected eligible slot again.
9. **Register EFI entry** deliberately updates firmware boot order. Use
   after checking the fallback path and firmware support.
0. **Power off** shuts down the appliance.

## Disposable verification

Use only test identities and throwaway commissioning data. From `os-image/ab`
build a serial test disk and point CODE and VARS at matching OVMF files.

```sh
CASTING_CONSOLE=serial ./factory-image.sh root.ext4 state.ext4 test.img
python3 ../tests/test_slot_startup.py
python3 ../tests/test_recovery.py
python3 ../tests/recovery-qemu.py test.img "$CODE" "$VARS"
python3 ../tests/recovery-qemu.py test.img "$CODE" "$VARS" --action minimal
```

The runner accepts regular files only. It uses TCG, a copied variable store,
a temporary disk overlay and no NIC. It resets the guest after each GRUB
attempt on slot A. Expect attempts 1, 2 and 3, automatic diagnosis, then the
menu. Each run starts over. Repeat with network, command and debug. Verify
the networking state, inactive production services, extra module argument
and authenticated UID 0 prompt. Use a disposable test password only.

For restore, use an offline test fixture with a previously confirmed B
release, B_OK=1 and B_TRY=1, A first and A_TRY=0. This keeps B available
for a manual restore while forcing three consecutive A attempts. Run with
`--action restore` and verify the B kernel root argument. Separately use the
[full appliance regression](../README.md#regression-test) to verify the
previous signed release, a sentinel in /home and saved hotel settings.

For `--action repair`, use a separate disposable copy with a harmless
unpacked test package pending configuration in A. Expect a verified fix and
automatic retry at attempt 1. To test the loop guard, repeat with
`repair_attempted=1` and verify operator review. Avoid deliberately corrupting
real filesystems. Test more severe damage only on independent disposable copies.
