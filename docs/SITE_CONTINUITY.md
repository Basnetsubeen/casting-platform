# Site continuity and engineer access

**Encrypted state and standby hosts** · A state volume bound to one TPM will require its recovery passphrase on a different TPM. Verify the unlock strategy for both hosts before enabling automatic takeover. Use the [second-host enrollment procedure](APPLIANCE_SECURITY.md#optional-second-host-for-an-encrypted-pair) before automated takeover. See [post-quantum rollout](POST_QUANTUM.md) for the separate transport and signing options.

## Power cuts

An appliance starts by itself with the settings it had. Nobody has to restore anything.

| What happens | What comes back |
|---|---|
| The power is cut after a change is confirmed | The confirmed change |
| The power is cut while a network change waits for confirmation | The settings before it |
| A planned shutdown | Everything |
| The disk damages the newest settings file | The save before it. The damaged file stays beside it as `.damaged` |
| Both copies are damaged | The firewall loads its last good rules, and the service says so instead of starting empty. Restore a backup |

Each service writes a new file, flushes it to the disk and keeps the save before it as `.old`. PostgreSQL flushes every change before it answers. While the database is slow or still starting, the hotel's API keeps running and tries its background jobs again. `os-image/qemu-test.sh` kills the emulated machine right after a save and in the middle of a change, then shuts it down normally, and checks network, security and database each time.

Set the computer's firmware to turn on when power returns, or it waits for someone to press the button. Use a small UPS and a drive with power-loss protection. The test can't show what a cheap drive does with data it only claims to have written.

## Failure boundary

Use a single external supervisor per hotel. The active and standby are two virtual appliance definitions with **one fenced, persistent boot disk**. The disk includes the signed A/B roots, EFI state, appliance identity, service databases and shared application data. Give both domains identical port order, VLAN wiring, management address and virtual NIC MACs. Only the active VM runs. A hard failure starts a cold boot with crash recovery. No client DNS or gateway address change is required.

For separate hosts, use redundant storage with exclusive write locking and verified fencing across the hosts. Do not clone the live database or boot separate writable copies. Disable domain autostart, managed save, independent restart policies and competing controllers. Use a single independent management machine with host key verification and restricted libvirt credentials for just these guests. Test storage loss, controller failure, switches and power domains separately. A failed storage array, a lost management connection to the hypervisor or a missing witness can prevent takeover. There is no automatic promotion on ambiguous ownership.

### Running the supervisor

The supervisor, launch definitions, SSH configuration, state and probes must be owned by the service administrator and inaccessible to application users. Configure pinned SSH aliases hotel-a and hotel-b to the shared management endpoint, using the same host key. Limit the health key to a forced command such as `restrict,command="/usr/local/sbin/ha-ready"` followed by its SSH public key. Keep it separate from operational logins. The readiness probe requires an image built with the included helper.

For libvirt, store a JSON file like the following with real domain UUIDs. Both domains must already exist. Verify the shared disk and virtual NICs before starting.

```json
{
  "a": {"uri":"qemu+ssh://host-a/system","uuid":"00000000-0000-4000-8000-000000000001"},
  "b": {"uri":"qemu+ssh://host-b/system","uuid":"00000000-0000-4000-8000-000000000002"}
}
```

Run on the witness from the checkout with a dedicated writable state directory.

```sh
python3 os-image/ha/pair.py --libvirt /var/lib/hotel-pair/state.json /etc/hotel-pair/domains.json ./os-image/ha/ready.sh
```

Local QEMU mode accepts a foreground launcher instead of the JSON file and omits `--libvirt`. The launcher must exec the VM directly. Keep QEMU disk locking enabled. The local state lock excludes other supervisors using that same state path. It cannot coordinate independent controllers. In libvirt mode, the controller requires the other domain to be shut off, reattaches to the recorded owner on restart, and requires confirmed power-off before switching. The witness retries failed power-state queries during startup and supervision without spending a failover attempt. A management outage interrupts the failed-probe count. Before a forced shutdown it also verifies the standby is reachable and off. Ambiguous power states, failed fencing checks and errors during a power transition require manual investigation on both hypervisors. Review the [virsh domain lifecycle commands](https://libvirt.org/manpages/virsh.html) before enabling remote fencing.

Process exit triggers immediate recovery. The default health policy allows 30 minutes for initial boot, then three missed probes, five seconds apart with a 25-second probe timeout. Confirmed health ends the startup allowance. After three failures within one hour the controller exits with status 2. Do not configure unconditional restart. Preserve the state file, inspect storage and both power states and repair the fault. Restart after the failure window. Passing back to the original VM is deliberately manual. Stop supervision first for maintenance. A supervisor stop leaves libvirt guests running and terminates its direct QEMU child. Quiesce guest writes before planned work. In local mode use a disposable VM.

### Reproducing the crash drill

On an isolated Linux host with QEMU, Python 3, OpenSSH and an offline four-port [signed rollback fixture](../os-image/ab/README.md), use a private scratch directory. Under vm/ place a disposable raw disk.img copy, OVMF_CODE_4M.fd, writable OVMF_VARS_4M.fd, key and a pinned known_hosts for [127.0.0.1]:2222. Never point this test at an operational image. Ensure both slot versions and the desired test data are present, /home/rollback-evidence exists and there is no previous pair test. Run the absolute path to [run.sh](../os-image/tests/pair/run.sh) with `--disposable`. The harness intentionally kills its active QEMU after the first complete guest check. Use a Linux PID namespace, no host bridge and no external network.

To exercise loss of access to the primary disk, run the same harness with `--disposable --mirror` in a fresh directory. Allow space for a second disk. The test copies the offline raw image, then uses the [QEMU quorum block driver](https://www.qemu.org/docs/master/interop/qemu-qmp-ref.html#object-QMP-block-core.BlockdevOptionsQuorum) with a threshold of two. A must complete writes to both disks. Once the guest checks pass, the test permits a single B promotion. B boots from `vm/b.img` alone. Never boot the stale primary after promotion. The test refuses to reuse either profile after this point. Destroy the scratch copies after collecting evidence. This tests guest crash recovery on a second disk on one host. There is no cross-host storage replication, disk repair or second automatic takeover in this test mode.

The guest fixture creates DHCP traffic on the isolated guest port, checks saved lease reuse, verifies the running portal allowlist and a specific firewall drop rule, and uses a synthetic stay and proxy credential. It checks the authenticated discovery mapping, guest channel list, service readiness and live transport segments from a local multicast generator before and after the cold restart. The stream source is restarted for the second check. This measures service recovery. Conntrack entries, buffered video and HLS watch tickets are volatile. The updated HLS player retries ticket service connection failures on an already playing channel for up to 20 minutes with jitter. It requests new authorization and stops on denial or viewer exit. Real receiver handoff, headend continuity, player experience and external WAN/VLAN connectivity need a separate hardware drill.

### Local acceptance evidence, 18 December 2026

Two QEMU profiles ran on the same host inside Docker with external networking disabled. Both used a disposable signed rollback disk and four virtual NICs. The guest ran release 1.0.18 on the successful boots. An earlier boot on 1.0.15 hit the old service startup timeout. The first unplanned VM exit under host memory pressure led to a 985.1 second boot of B. After changing the emulator translation cache from 32 to 128 MiB, a deliberate hard stop of B led to A being launched in the same recorded second and reaching the readiness probe in 182.5 seconds. Host load also differed. Neither time is a hardware performance target.

On A the original Wi-Fi MAC and IP were in the portal set, the saved lease existed before the DHCP exchange and the client received 10.10.20.29 again. The firewall included the saved TCP port 9001 drop. The same guest bearer resolved to the original room through the proxy and the original channel was visible. All service checks passed and the synthetic TV and radio streams supplied fresh segments. B needed another attempt on discovery and radio startup. Both succeeded first try on recovered A. The revised HLS worker also passed separate TV and radio checks in a temporary directory on A. It bounds the radio probe and targets two-second radio segments. The updated player handles a temporary 503 during reconnection.

The drill used the direct QEMU supervisor with a serial boot indicator and pinned SSH readiness check. It did not install a newly signed OS, exercise libvirt across hosts, or use the new support units at boot. Before rollout, rebuild and sign the image, validate each network against the actual switches and confirm the site's permitted downtime.

### Second-disk test, 18 December 2026

The second run used two separate 34 GiB raw disk files with two-of-two writes on A. The test selected the previously signed 1.0.18 root on disposable copies. After the first 20 checks passed, the controller observed the hard process exit and launched B in the same logged second. Its QEMU command line contained only the second OS disk. The boot, SSH and backend readiness check passed after 202.4 seconds. All 20 checks matched, including the same DHCP address and authorized MAC, firewall rule, original casting bearer, channel catalogue, TV and radio segments. The full ha-ready script also passed separately. Both VMs used one emulation host and shared test firmware state. No physical receiver or upstream headend was used. Allow additional time after readiness for individual clients to reconnect.

## A spare device

Two devices can serve one hotel. One works. The other keeps a live copy, stays silent, and takes over by itself when the first one stops. **Don't rely on it yet: it has been tested on two simulated devices, not on two real ones.**

**Set it up in Network, Spare device:**

1. Use two devices with the same ports and the same release.
2. Set an unused port to **Spare device** under **Interfaces and IPs**, and apply the change.
3. Run one cable straight from that port to the same port on the second device, with no switch between. Connect the second device's other cables like the first one's.
4. Press **Make pairing key**, then enter the key on the second device. **This replaces everything on the second device.**

The page then shows which device works, how fresh the copy is and what happened before. The [status light](DEVICE_STATUS.md#the-status-light) of the spare is mostly blue.

| What happens | Result in the drill |
|---|---|
| The working device loses power | The spare serves after about 5 seconds |
| It freezes | The spare serves after about 23 seconds. It was offline for 3 of them |
| It is shut down properly | About 1.4 seconds offline |
| All its hotel cables come out | About 7 seconds offline. It waits 5 of them, so a loose cable doesn't cause a switch |
| Someone presses **Switch now** | About 2 seconds offline |
| Only the cable between the two breaks | Nothing changes. The copy gets older and the page says so |
| Both ways of hearing each other break, one after the other | Nothing changes by itself. A person decides, because two working gateways would take the whole hotel offline |

Know these limits:

- By default, open connections drop when the spare takes over. A call or download starts again. An internet address from the provider's DHCP can change. A limited [guest connection trial](#guest-connection-trial) is available for static addresses.
- The last moment before a power cut can be missing, because the copy follows a fraction of a second behind.
- After a power cut to both, the one that served last serves again. If only the older one comes back, it waits five minutes and then serves older data.
- Update both devices in the same visit. They don't copy between different releases.
- Everything between the two is encrypted, and only the paired device is answered.

Without a second device, keep a spare on the shelf with the same port map and release, and [restore the newest backup onto it](RUNNING_AND_TESTING.md#restore-onto-a-fresh-appliance). A backup also carries the settings and keys kept outside the database. Swap the cables only after the first device is switched off. Changes and guest sign-ins since the last backup are lost.

To repeat the drill: `python3 os-image/tests/pair/drill.py`. It needs Docker and about 1.5 GB of free memory.

## Fleet licenses

1. Migrate the hub first. Set a separate random `FLEET_LICENSE_SECRET` of at least 32 characters and protect it in the deployment secret store. Without it the signing seed is derived from the fleet JWT secret, so JWT rotation changes the appliance trust key. Back up the signing secret separately. Set `FLEET_REQUIRE_LICENSE=1` before registering new sites to start them in pending status. Existing unlicensed hotels keep legacy operation until activation.
2. In [Site access](http://localhost:3080/fleet#access), select the hotel. Obtain the public verification key over a trusted administrative connection and provision it as `FLEET_LICENSE_PIN` with the hotel's existing fleet ID, URL and reporting key. Verify the fingerprint out of band. A pinned installation waits for a valid signed grant before applying managed changes. For legacy migration only, `FLEET_LICENSE_MIGRATION=1` allows an unlicensed pinned reporter to keep managing the hotel until its first signed record. Remove it after activation. Leave it unset on new installations. Stored grants remain verifiable offline.
3. Activate once for one calendar month or issue an annual license. Time is UTC and a missing anniversary date clamps to month end. Annual renewals add twelve months to an active term or start at renewal time for an expired site. Confirmation and a revision check protect against duplicate clicks. Search the expiry filters and check the audit log for operator and revision.
4. The hub sends an Ed25519 signed grant on the next successful inventory report, including when expired. The site verifies the hotel ID, signature and increasing revision before storing it. A subsequent heartbeat reports the saved revision. A pinned site polling a queued licensed job with an older revision can also collect the renewal before claiming the job. The receipt indicates a reporter acknowledgment, not hardware attestation. If pending, check clock, pin, reporting key and connectivity before purchasing or issuing another term.

Use **Awaiting acknowledgement** to identify grants the latest accepted report has yet to confirm. An older revision after an appliance recovery clears the previous receipt. The hub automatically sends the current grant again. **Resend license** signs a new revision without changing the expiry or turning a temporary term into an annual term. Expired sites require **Restore for one year**. These actions are audited. A disconnected hotel cannot receive a grant until it reconnects.

Scope is **central management per hotel**, shared by its two VM profiles. Expiry blocks remote restarts, channel and tablet changes and bulk publication, including queued pickup. Reporting, renewal, diagnosis, repair, local management, rollback and guest traffic stay available. No payment, hardware fingerprinting, license transfer or automatic billing is implied. Use a separate enrollment for independently licensed servers. Protect the database and system clock. Cloned disks share an identity.

## Private support network

The VPN uses a dedicated Linux WireGuard relay and two disjoint overlay ranges. Reserve 10.252.0.0/16 for sites and 10.253.0.0/16 for engineer devices. Check for overlap at both ends before rollout. The relay has a public UDP endpoint. Hotel appliances and engineers initiate outbound connections. Configure no WAN forwards for SSH or the CMS. Check any legacy WAN SSH rules separately.

### Relay

Use a dedicated host or namespace with no other forwarding workload. [relay.py](../os-image/support/relay.py) installs a default-drop forward chain covering the namespace. Never run it on the hotel gateway or a shared Docker host. Install Python 3, nftables, iproute2 and wireguard-tools and provision a unique relay key pair locally using the [WireGuard quick start](https://www.wireguard.com/quickstart/). Keep all private keys outside fleet, tickets, shell history and Git.

1. On the hub configure `FLEET_WG_PUBLIC_KEY`, `FLEET_WG_ENDPOINT` (DNS name and UDP port) and `FLEET_WG_TOKEN` (32 random bytes encoded as 64 lowercase hex characters). Use the same read-only token and an authenticated HTTPS `FLEET_ORIGIN` at the relay. Limit the manifest endpoint to the relay at the reverse proxy. Require time synchronization, protected secret files and a restricted service identity with network administration rights.
2. With forwarding disabled, create a dedicated interface named wg-support, configure its private key and listen port, and route both reserved networks to it. Keep it down until the filter is installed. No NAT or default routes through the tunnel. Block management services from the public network.
3. Run the relay under supervision. It polls the hub every ten seconds. Verify the inet support table and default-drop policy, then bring up the interface and enable IPv4 forwarding. On restart enforce this order again. Never flush firewall state on a live relay. No general established-connection bypass is allowed. Both directions check an [expiring nftables set](https://wiki.nftables.org/wiki-nftables/index.php/Element_timeouts). A failed fetch installs an empty allowlist. If the agent stops, entries expire within one minute. The relay token cannot grant or renew access. Rotate it at both ends after suspected disclosure.
4. Verify actual handshake counters and policy with an approved test peer. Relay configuration in the dashboard only indicates valid settings. No browser status indicator proves reachability or identity. Rules authorize a peer key for one destination IP and TCP port. Compromise of the relay or a user's key requires immediate containment. The VPN does not replace SSH or CMS authentication.

### Site and engineer

- Enroll a fresh site public key from **Site access**. Insert the matching private key locally in the generated template. On an updated appliance place it at `/srv/casting/commission/support/wg-support.conf` owned by root, mode 0600, parent root mode 0700. No hooks or extra routes. The persistent commissioning directory follows the active VM. Keep the support port separate from guest, IPTV and PMS network assignments.
- For HTTPS add the matching trusted server certificate chain in server.crt and its root-only private key in server.key in the same directory. Include the assigned tunnel IP or private DNS hostname in the certificate SAN. The [TLS wrapper](https://manpages.debian.org/bookworm/stunnel4/stunnel.8.en.html) listens only on the overlay address and forwards to the local console. The support units opt in through file presence. Start casting-support.service and optionally casting-support-gui.service after provisioning. Check the rendered firewall on a freshly commissioned gateway. Reapply a reviewed plan if the old ruleset predates VPN support.
- Create named fleet IT technicians with explicit hotel scope. They can read assigned fleet records and receive HTTPS grants. Fleet administrators can also receive SSH grants. Each new SSH grant needs [two independent MFA sign-ins](APPLIANCE_SECURITY.md), first the designated reviewer and then the super admin. Viewers receive no VPN access. Each grant requires a new public key, username verified out of band, ticket or reason and a duration of 15, 30 or 60 minutes. Confirm the key with the engineer using a trusted channel. Use a separate least-privileged local account, SSH host-key checks and per-person authentication. A relay authorizes a device key, not the human at the keyboard. Do not share root keys or bypass certificate warnings.
- In [My VPN](http://localhost:3080/fleet#vpn) the signed-in engineer sees their own unexpired grants within their current role and hotel scope. The list refreshes every ten seconds. Verify the displayed device public key before copying the template. **End access** revokes that grant and records the event. Disconnect locally and allow up to a minute for relay rule expiry. Approved access alone does not confirm a handshake.
- In the engineer template insert the private key on that engineer's device. Connect to the site's /32 via HTTPS or SSH according to the grant. Check adjacent hotels, unauthorized ports and LAN forwarding are denied. Revoke the grant at end of work and verify the next relay refresh. Revoking the site peer revokes its dependent grants. Disabling the account, locking the account or changing scope also removes access on refresh. The audit log records provisioning and revocation. Site application logs and SSH session records remain separate.

Before production, test a real TLS login and per-person SSH authorization on a supervised site, check firewall and NAT behavior after reboot, exercise loss of the relay, and inspect both successful and denied access. No public relay is started by the local development stack.

### Local VPN evidence

The [disposable network test](../os-image/support/test_tunnel.py) ran in four isolated Linux network namespaces inside the appliance. It used temporary WireGuard peers, a private test certificate and pinned SSH host key. HTTPS worked while SSH was blocked. After switching the grant, key-authenticated SSH ran a fixed diagnostic command while HTTPS was blocked. Kernel expiry without relay refresh and explicit revocation both blocked SSH. No real hotel keys, management console login, public endpoint or site routing were used.

## Live database standby experiment

The [isolated drill](../os-image/tests/hot-db.sh) exercises a separate recovery layer. On a local Docker engine with postgres:16 and a locally built application backend image, set HOT_TEST_BACKEND to that image tag. From the repository root run the following command.

```sh
bash os-image/tests/hot-db.sh --disposable
```

This starts two temporary PostgreSQL 16 nodes on a private replication network and a Prisma client on an internal application network. The script applies the platform schema, clones the database, requires synchronous remote application of committed writes and checks replay against the primary's flush position. The client commits room, casting, guest Wi-Fi, IPTV and settings data. The drill kills its own primary process. The [local witness](../os-image/ha/hot_db.py) verifies the container exited, checks cluster identity and replay position, promotes the live standby once and connects its db alias to the application network. The original client verifies replicated rows and writes on the promoted node. No test volumes are retained.

Three local runs measured 1.353, 1.343 and 1.342 seconds from the last successful query to the first completed write on the new owner. Each run missed eleven polls. These measurements exclude whole-VM boot, DHCP, active playback, receiver handoff, physical networks and returning to redundant operation.

This is a local failover test profile. Keep it separate from the shared-disk supervisor and the normal Compose database, which has an automatic restart policy. It depends on exclusive control of a single Docker engine, a dedicated private network, immutable container IDs, no restarts and a single witness. Never restart the old writer after promotion. Loss of the synchronous standby can stall writes. A lost management connection, insufficient evidence or uncertain promotion requires operator intervention. The witness cannot fence a failed physical host. Before multi-host deployment, provide independent power fencing, authenticated encrypted replication, a highly available application endpoint, a durable witness and a tested standby rebuild plan. Review [PostgreSQL synchronous replication](https://www.postgresql.org/docs/16/warm-standby.html#SYNCHRONOUS-REPLICATION) and [failover procedures](https://www.postgresql.org/docs/16/warm-standby-failover.html).

### Guest connection trial

Disabled by default. Only use in a lab with two paired appliances on the same release. Set `Environment=HOTEL_PAIR_FLOWS=1` under `[Service]` in a hotel-pair.service drop-in on both appliances before starting the test pair. Removing the setting and restarting the pair returns to ordinary reconnect behaviour. Stopping the active pair service can trigger a handover.

The spare requests a snapshot every three seconds over the existing private peer file service. Snapshots stay in memory. They contain endpoint addresses and ports. The gateway uses the [Linux conntrack save and load formats](https://manpages.debian.org/bookworm/conntrack/conntrack.8.en.html) for established TCP on ports 80 and 443 and bidirectional UDP on port 443. Both sides restrict flows to admitted guest addresses and the configured static IPv4 WAN. The importer reconstructs each entry from validated fields. Source ports must be unchanged, the cached plan and portal permissions must match exactly, and the preceding ownership term must match. Restored timers initially run for at most 120 seconds.

Snapshots older than 12 seconds, unconfirmed plans, DHCP WANs, multiple WANs, custom routes, steering, tunnels, address mappings, marked connections and flows to internal services are excluded. The exporter skips tables larger than 65,536 entries and sends at most 4,096 candidates per snapshot. A timeout or missing state leaves clients to reconnect. History records the number submitted to the kernel. Only a client probe can confirm actual recovery.

**Reproduction.** In a disposable Linux QA container with networking disabled and QEMU installed, mount a compatible Aurora ext4 image read-only at `/base.ext4`. Place matching `kernel` and `initrd` files in the working directory. Prepare `inputs.tar` containing [guest-flow-drill.sh](../os-image/tests/guest-flow-drill.sh) as `check.sh`, the current `hotel-pair` and its adjacent `casting-backup`. Run [guest-flow-vm.py](../os-image/tests/guest-flow-vm.py) with Python 3. The runner creates two temporary QEMU snapshots connected only through container loopback. It kills the primary after the spare retrieves both entries. Guest and simulated provider endpoints run in separate namespaces on the second VM. The original sockets must exchange data across the spare, which permits only established forwarding.

**Local result.** The two-VM drill passed on disposable snapshots of the 1.4.3 base with the revised pair code injected. The spare's kernel had zero source-NAT flows before import and two afterwards. One TCP socket and one UDP socket, both on port 443, exchanged data before and after primary process termination. The test disables loose TCP tracking on the spare. It supplies heartbeat observations, database readiness and the ownership probe result to the election logic, uses an isolated peer link in place of WireGuard, and explicitly refreshes neighbours. It does not exercise systemd startup, a complete signed OS release, physical network convergence, high-load failover, or streaming clients. No interruption duration was certified.
