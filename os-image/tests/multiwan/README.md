# Six-port acceptance on an installed A/B appliance

Use only a disposable QEMU installation with a new encrypted state disk,
private QA signing keys, no external integrations and no physical NICs.
All fixtures write data. Keep the management channel on port 5 throughout.
Provision the QA device ID `summit-a`, `summit-b`, `a140-a` or `a140-b`. Give the machine six virtio interfaces
in order, with MAC addresses `52:54:00:00:11:01` through `52:54:00:00:11:06`.

| Port | Isolated link | Test configuration |
| --- | --- | --- |
| 1 | Restricted user network 10.0.2.0/24 | 10.0.2.15, next hop .2, TCP probe .90 port 8081, weight 2 |
| 2 | Private guest LAN | Lobby, 10.10.20.0/24, terms |
| 3 | Private trunk | VLAN 340, 10.34.0.0/24 |
| 4 | Restricted user network 10.0.4.0/24 | 10.0.4.15, next hop .2, TCP probe .90 port 8081, weight 1 |
| 5 | Restricted management network 10.10.40.0/24 | 10.10.40.1, SSH, saved route |
| 6 | Second private guest LAN | Lounge, 10.88.0.0/24, code only |

For each WAN use QEMU user networking with `restrict=on,ipv6=off` and
`guestfwd=tcp:10.0.2.90:8081-cmd:/bin/cat` (replace the third octet with
4 on the second uplink). Each separate guest LAN can use a QEMU socket
pair on the isolated runner's loopback. The probe fixture temporarily
rejects only traffic to a specific QA listener on its own interface.

## Steps

1. Once slot A is confirmed, copy `full-appliance.py`, `signed-rollback.py`,
   `catalog-guest.py` and `multiwan/summit.py` into `/run/qa`. Supply only the
   disposable admin password as root-owned `admin.secret` with mode 0600
   on tmpfs and remove it on exit. Run the commands from that directory
   as root with `export AURORA_QA_SIX_PORT=1` and Python assertions enabled.
2. On an empty fixture run `python3 -u summit.py setup`. This writes the
   property, portal designs, plan, VLAN, firewall and WAN settings. It
   confirms only after both paths are active. A failed trial reverts.
3. Boot a separate, short-lived guest VM on each guest LAN. Use
   `guest-init` as its initramfs init with static BusyBox, Python 3, the
   virtio NIC modules and a /modules file listing their paths in dependency
   order. Check the COMPLETE line for each client. Use a fresh MAC when
   repeating to exercise pre-authentication rules again.
4. Run `python3 -u summit.py probe` followed by `python3 -u signed-rollback.py baseline`.
   Keep the baseline digest outside the VM. For optional daemon restart and
   recovery coverage run `python3 -u catalog-guest.py exercise`. This leaves
   RADIUS intentionally stopped until step 6.
5. Use the installed updater to load a higher, signed QA release with an
   intentionally failing IPTV HLS service in B. Keep the failure fixture out
   of all release directories. Run `python3 -u full-appliance.py interrupt`
   immediately before reboot to leave a second firewall policy unconfirmed.
6. Wait for the automatic return to A. Check `verify-ab.py serial A B- A`
   on the host. Recreate the tmpfs test files and environment from step 1.
   Run `python3 -u signed-rollback.py fallback` and compare its EVIDENCE line
   with the host baseline. Run `python3 -u summit.py after`. If exercising the
   service catalogue, run `python3 -u catalog-guest.py after` to check operator
   intent, re-enable RADIUS and verify daemon health. Repeat step 3.

## Packet-level test

On the QA appliance, create a new `/run/meridian` with symlinks named
`network-config-service` and `portal-service` pointing at their installed
directories under `/opt`. Copy this test directory under
`/run/meridian/os-image/tests/`. From `/run/meridian` run
`unshare -nm --propagation private /bin/bash os-image/tests/multiwan/check`.
This isolates route, firewall and traffic-control changes from the installed
configuration. It tests both providers carrying traffic, automatic recovery,
total outage, standby priority, per-device accounting and a metered transfer.

When running QEMU under Docker with short-lived guest forwarding commands,
use `docker run --init` and check that defunct processes do not accumulate
during sustained probes. A guest network namespace can stand in for a
second client VM on memory-constrained hosts.

For the delayed session regression, point `WAN_SESSION_TEST_URL` at a
disposable PostgreSQL database named `wan_delay_test` on `127.0.0.1` with
the backend schema installed. Run `npm test -- test/wifi-store.test.ts`
in backend. The test replaces a synthetic guest session and checks that
both accounting counters survive a delay longer than five seconds.

### After successful fallback

Use device B and the same restricted QA environment and ephemeral credentials used by the baseline. Copy the matching full-appliance.py and guest-receipts.py into the QA directory. Keep assertions enabled. With AURORA_QA_SIX_PORT=1, run these separately after comparing the evidence digests.

1. Run `python3 -u guest-receipts.py` once. It checks a live Suricata rule reload without an engine restart and restores the original disabled policy, perturbs the weight of the first WAN, waits up to 30 seconds for route repair and uses temporary room numbers 9841 and 9842. It checks cross-room receipt rejection, checkout and continued access in the other room. The test creates synthetic records that stay on this disposable disk.
2. Run `python3 -u full-appliance.py verify-playback` with no active channels or external notifications. It uses loopback multicast to check the installed HLS worker and signal probe through a primary feed failure. It then checks that the staff incident clears.

### Emulation and interruption recovery

The 1.4.0 local QA run used four x86 vCPUs, 1536 MiB guest RAM and a 192 MiB TCG cache on an ARM host. Check the emulator host's available memory before opening an update, including overhead from other containers and disk cache. A 48 MiB translation cache produced thousands of flushes and HTTP timeouts. A 512 MiB cache hit the Docker VM memory limit with the full localhost stack active. Those measurements apply to this host only. Do not change guest deadlines to make an overloaded emulator appear healthy.

If the emulator quits while writing the inactive slot, preserve the disk, EFI variables, TPM and initial serial log. On restart, check the booted slot, confirmed release, TPM unlock and evidence against the host baseline. Only retry from confirmed A with B inactive. The isolated [update preparation script](../prepare-update-vm.sh) can preserve a previous boot's abandoned private copy under rollback-evidence. Confirm sufficient state storage for another copy. Record the interruption and the subsequent signed failure trial as separate boot sequences.
