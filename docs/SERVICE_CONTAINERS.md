# Managed property services

Open System → Services. Users with system view can inspect the catalogue. Only a property administrator can confirm service changes. Start, stop and restart act on one daemon within its container. The supervisor stays alive, stores the desired state on its volume, checks every ten seconds (SNMP and RADIUS skip one tick after success) and restarts an unexpected exit or a daemon that fails three probes. An initial cold start has up to five minutes to pass its first protocol probe. A process exit still triggers recovery immediately. After four starts within five minutes it pauses until an administrator intervenes. Automatic recovery events go to container logs. The application records accepted requests before dispatch and the HTTP outcome through the audit hook. A response confirms dispatch. Wait for the next protocol check before declaring the service operational.

Each service runs as an unprivileged user with a read-only image, memory, process and CPU limits, no added network and no Linux capabilities. Each control socket has a separate volume. The backend mounts only the control directories read-only. Never mount the Docker daemon socket or host root into a guest-facing service. The administrator API accepts a fixed set of actions with no extra parameters. If a container or its supervisor is missing, restore it from the host using the approved Compose deployment.

## Local Compose

Run from the checkout with the normal property environment. Include any existing overrides before the services file on every subsequent deployment. Do not use a removal command targeting volumes if state should survive.

```sh
docker compose -f docker-compose.yml -f docker-compose.services.yml build service-pms service-radius service-snmp
docker compose -f docker-compose.yml -f docker-compose.services.yml up -d --no-deps service-pms service-radius service-snmp backend
```

The local simulator additionally uses docker-compose.network-local.yml. Include that override before docker-compose.services.yml. The backend and CMS must be built from this revision. An existing backend must be recreated to receive the three mounts. For the optional OS payload set OS_SERVICE_CATALOG=1 when running os-image/build.sh. This stages amd64 images, image IDs and the offline Compose override. Check available slot space and boot both slots with the same catalogue policy in a disposable VM before shipping. Disabling the build flag alone cannot remove containers started by an older release. Retire them deliberately during maintenance.

## Network commissioning

| Service | Local verification | Requirements before site use |
| --- | --- | --- |
| FreeRADIUS | Status-Server on UDP 1812, no shipped guest credentials | File-based PAP only. Supply reviewed clients.conf and authorize files via a read-only /etc/site mount, readable by UID 1000. Use individual client secrets and require Message-Authenticator. Keep this on a protected private link. External EAP, accounting and RadSec require separate integration. |
| Net-SNMP | Authenticated and encrypted SNMPv3 sysUpTime query on UDP 1161 | Read-only system subtree for this container. The hotelMonitor user uses SHA-256 and AES. Protect the generated snmp.auth and snmp.privacy files in its state volume. Enrol a monitoring system through a protected secret process. This probe cannot see the router's physical ports. |
| PMS | Adapter status over /control/pms.sock | Existing native PMS remains the default. For a commissioned replacement stop the old event consumer first, migrate and verify its outbox, and set backend PMS_SERVICE_SOCKET_PATH to /run/catalog/pms/pms.sock with PMS_SERVICE_URL empty. Use the existing PMS settings for FIAS or OHIP. Reconcile with the hotel before switching delivery. |

### Configure network on each service

The stock service overlay uses Docker isolation with no external interface. To opt in during commissioning, use the generated overlay **in place of** docker-compose.services.yml with the base Compose project. Keep the generated file in the appliance configuration directory. Creating or recreating containers is a maintenance operation. The installer can stage this overlay with OS_SERVICE_CATALOG=1 and OS_SERVICE_NETWORKS=1 on the same build.

```sh
python3 deployment/services/network-ready.py < docker-compose.services.yml > /private/path/service-networks.yml
```

Use a writable private directory of your choice. Check the rendered Compose configuration and address pools for collisions before installation. Each enabled service gets its own internal bridge and an identity label. The backend needs the private workload socket, the updated manager and its catalog_network module. Keep the host and appliance management network separate. The manager requires exactly one labelled, running container per selected service. Existing installations in isolation mode can plan gateway changes. They need the opted-in overlay for live attachment.

1. Sign in locally as a property administrator. In **System → Services → Configure network**, choose a dedicated reservation or open **Service networks** to create one on a delegated uplink. Follow the service VLAN delegation instructions below. The switch must carry this VLAN only between the service uplink and its corresponding gateway trunk. Routed policies cannot filter same-VLAN traffic.
2. Choose an access rule and peer. Use a specific NAS for UDP 1812, the monitoring station for UDP 1161 or an outbound TCP peer for PMS. Use a single IP or a CIDR of /24 or narrower. Provision credentials separately. The form also accepts a static route through an access port. Check return routing with your network team.
3. Preview and save the gateway draft. Review, apply, test and confirm under **Network → Interfaces**. Use **Security → Policies** for ordering and editing rules. The active policy section shows existing entries. Additional rules are appended. Remove any conflicting or shadowing rules before connecting.
4. Refresh the service panel, check the exact peer list, then confirm the connection. Public forwarding, guest peers, mismatched service ports, an occupied network and pending gateway trials block the built-in connection. For custom templates with an approved service zone, the panel supports source-limited WAN port forwards and private service rules. A profile without a zone requires a replacement approved with a zone. The full NAT and interface editors remain available through the panel.
5. Verify from the authorised client. Local health checks cannot establish external reachability. Refresh to check for changes to the active policy or assigned address. Use **Review disconnect** to remove only the selected attachment. The gateway configuration remains in place. Docker retains the attachment on container restart. After container replacement, perform connection review again. A failed attachment post-check attempts to disconnect the new link. Check the actual state if the manager reports an unconfirmed result.

Run `node --experimental-strip-types os-image/tests/catalog-policy.mjs` after building network-config-service to validate the three built-in policy examples. Run `python3 -B -m unittest discover` in os-image/workloads for the manager checks.

The stock service containers have no external interfaces or published service ports. Site integration requires a reviewed service VLAN, routes and firewall allowlist. Keep administrator traffic separate. Local health is independent of upstream reachability. Volume state contains sensitive material. The existing property backup does not include these new volumes. Arrange encrypted backups and a tested restore of the state volumes before live use. Include the broker, service network and vendor protocol choices in the [security review](POST_QUANTUM.md).

For an isolated regression check after building all three local images, run `sh deployment/services/check.sh --disposable`. It creates its own Compose project, verifies protocol checks, restarts the stopped FreeRADIUS container to verify durable intent, starts it again, restarts PMS and terminates only the disposable SNMP child to check recovery. The script removes its own test project and volumes on exit.

## Custom containers on the installed appliance

The A/B build with `OS_SERVICE_CATALOG=1` installs `casting-workloads`. The console lists profiles under **Network → Containers**. Staff who manage the network can read status. A property administrator can choose its network, switch it on or off and restart it. The platform logs the request and result in the property audit log. Review the local host journal with `journalctl -u casting-workloads`. Run host approval commands through an individually attributable administrator session.

### Import and independent approval

1. Under **Network → Containers → Images**, open the upload form and, select a single uncompressed Linux `docker save` tar matching the appliance architecture. The limit is 512 MiB. Select a trusted publisher and attach its detached signature. Verify the publisher, security advisories, SBOM and archive digest independently.
2. Enter a new template name, non-root UID, CPU and memory ceilings. Use **Isolated** unless the site has a dedicated service network. Choose a provisioned VLAN and add up to 16 ordered allow, deny or source-restricted forwarding entries. Forwarding uses a WAN port and TCP or UDP ports 20000–29999. Use a specific source, preferably a single address. Do not expose unauthenticated PMS services to the public internet.
3. Submit the request. A second named property administrator must check the image, permissions and resource limits, then supply the trusted **archive** SHA-256. After automatic verification and scanning, the approval process hashes the staged archive again, checks layer digests and loads an untagged image pinned by configuration ID. An archive hash differs from the image ID. Review entries expire after 24 hours and are cleaned up on the next review operation. Discard incomplete uploads before retrying. Staging is limited to six requests and 1 GiB total. Reserve extra disk space for unpacking.
4. Select **New container**. An image without a service network can also use a [container network of this gateway](PROPERTY_NETWORK_AND_CASTING.md#networks-for-containers), chosen after you create it. For a service VLAN, **Preview network changes** and **Save gateway draft** write a separate proposal. Check other matching rules, address reservations, NAT and WAN policy, then apply and confirm from Network with a rollback path. Creating a container leaves it stopped. Explicit starts, deploys and restarts require a confirmed local gateway file containing the reviewed VLAN and rules in order. Check for earlier rules that shadow them. This check does not verify live packet flow or cover Docker's independent boot and crash restarts.
5. Confirm **Start** and test the actual service. Review the property audit log and the workload journal. Stop before removal. Withdraw forwarding, firewall and address entries separately before reassigning an address. Removing an instance retains the approved template and image.

GUI imports use the image default command and temporary storage. Images declaring volumes, multiple architectures or compressed layers need repackaging or an advanced host profile. Use the host profile workflow for secrets, persistent data and custom startup arguments. Keep long-running PMS data on durable storage.

#### Publisher trust and offline vulnerability feed

The appliance owner controls `/srv/casting/workloads/security`. Only host operators may write this directory. Never expose it as a writable API volume. GUI import supports detached binary SHA-256 signatures over the **exact tar bytes**. This workflow is separate from registry attestations. Obtain publisher keys through an authenticated channel, independently confirm their fingerprints and install public PEM files under `publishers/<name>.pem`. Use lowercase letters, numbers and hyphens with a leading letter. The UI shows SHA-256 of the PEM file. Keep signing keys off the appliance. Example for an authorised publisher using an ECDSA P-256 key:

```sh
openssl dgst -sha256 -sign publisher-private.pem -out release.sig release.tar
openssl dgst -sha256 -verify publisher.pem -signature release.sig release.tar
```

Install OpenSSL and preload a verified Trivy image of the appliance architecture. Store its full local Docker image ID in `security/trivy.id`. On a connected staging machine, use the same approved Trivy release to download its feed with `trivy image --cache-dir /path/to/staging --download-db-only`. Transfer `db/trivy.db` and `db/metadata.json` together, readable by UID 65534. Verify provenance and test the new feed before replacing the previous directory between scans. Refresh daily. The scanner runs offline without a Docker socket, with one CPU, 640 MiB and a 192 MiB temporary filesystem. Allow this headroom and storage for the feed separately. Large or unsupported images can fail to scan. The feed and scanner are site prerequisites and are not embedded in Aurora OS.

At upload completion the manager verifies the signature with OpenSSL, checks the image layers and scans an untagged archive using Trivy. Approval blocks on a missing or stale feed (72 hours), unrecognised inventory, unsupported OS, unknown severity, high or critical findings, an unverifiable signature or failed scan. Check the first eight blocking findings under Image approval. Approval rechecks the signature, scan freshness, image identity, key and scanner/feed identity. Discard and resubmit after key rotation, scanner changes or database refresh. The signature gate applies to new GUI imports. The separate image monitor covers approved templates and configured profiles. Package vulnerability analysis does not establish that software is malware-free.

#### Continuous image monitoring

In **Network → Containers → Image monitoring**, a named property administrator can review the affected templates and profiles, latest assessment time, severity totals and the first three blocking findings for each local image ID. **Scan again** queues an audited request for that exact ID. Check the property audit history for the requester and the workload journal for the result. The monitor does not inspect process memory, writable layers, volumes, unrelated Docker containers or the controller's own services.

The worker checks for new or due images at least once a minute while idle. It scans one immutable image at a time on discovery, every 24 hours and when the scanner ID or feed timestamp changes. Images shared by templates and instances are scanned once per cycle. Results and queued requests persist in `/srv/casting/workloads/monitor/images.json`. Failed scans keep the last result visible and retry after an hour. Missing or stale feeds suspend scanning. A failed scan or unavailable feed does not count as a clean scan.

A confirmed blocking result prevents fresh container creation and deployment for that image. Pending or failed rescans do not clear a previous hold. Existing instances can still stop, restart and recover. The monitor never kills or patches a running service. Follow up with the vendor, submit a patched signed archive for independent approval, test it and schedule any migration separately. Delete obsolete templates only after checking dependencies. A new clean assessment of the same image removes its hold.

Allow space for a temporary image export plus scanner headroom. Images over 1 GiB, low disk space or a timed-out export produce a failed result. The scanner and import checks share a single scan slot.

#### Feed refresh on a connected staging host

Keep network access outside the workload manager. With Docker available, a pinned local scanner ID and a trusted, non-sensitive sample archive readable by UID 65534, run the following on the staging host. The sample must contain a supported package inventory.

```sh
python3 -B os-image/workloads/refresh_feed.py /absolute/path/to/security /absolute/path/to/sample.tar
```

Add `--watch` for 12-hour refreshes with hourly retries on failure. With the Mac test launcher, set `WORKLOAD_FEED_PROBE` to the absolute sample path before launching to run this watcher for the guest lifetime. Check `vm/run.*/feed.log` in the private lab directory. The watcher requires the launcher to be running. There is no global startup job.

Only the download step has network access. It mounts an empty staging directory. The database probe uses a separate offline container with read-only mounts. The updater checks freshness and rejects older releases before atomically switching the `active-feed` marker to a versioned database directory. A failed download or probe leaves the active database unchanged. Keep the previous feed available for recovery. For an air-gapped site, transfer the verified feed directory before the marker, preserving permissions. The updater requires at least 5 GiB free space and retains the previous version. Allow extra space for the original database and recently staged releases.

#### Delegate an uplink for GUI provisioning

A host engineer reserves an unused dedicated physical link and an exclusive VLAN range and subnet pool. Keep this interface available before Docker starts. In the host-owned `/srv/casting/workloads/network/uplinks.json`, specify the service interface, gateway trunk, permitted VLAN IDs and pool. Exclude all guest, management and other routed subnets from the pool. For example:

```json
[{"parent":"svc0","trunk":"port3","first":400,"last":499,"pool":"172.22.0.0/16"}]
```

In **Network → Containers → Service networks**, choose the uplink, enter an unused VLAN and a private reserved host address with prefix, select **Review network**, then **Confirm network**. The manager creates a Docker macvlan network on the tagged subinterface and saves the reservation. One address is reserved per service VLAN. An existing tag, out-of-pool subnet, duplicate reservation or overlapping service network blocks provisioning. No existing network is replaced. The GUI does not reconfigure the switch, activate a gateway draft or delete a network. Coordinate switch tagging, same-VLAN isolation and network removal with the appliance engineer.

For the offline Mac lab, the optional read-only `$LAB_ROOT/security` share provides the same trust material, `trivy.tar` with the scanner image and the matching Debian `openssl` executable if absent from the fixture. The share must contain no private keys. The lab delegates a synthetic `svc0` using the example above. The controller simulator saves drafts separately from the networkless VM. A VLAN container cannot start until its reviewed policy exists inside the VM. Use **Isolated** for a standalone smoke test or the separate packet fixture below for routed checks.

#### Site prerequisites for routed service VLANs

An appliance engineer provisions a separate tagged service uplink, its macvlan network and a root-owned `/srv/casting/workloads/network/zones.json`. One reserved address per VLAN is supported. Example for a lab with a separate service interface `svc0` and gateway trunk `port3` on the same tagged segment:

```json
[{"vlan":405,"address":"172.30.45.12/24","device":"svc0.405","trunk":"port3","network":"hotel-net-adapters"}]
```

Use a private subnet with DHCP disabled and the first usable address as gateway. The Docker network must have the same subnet and gateway, parent `svc0.405` and label `io.casting.appliance.network=approved`. Reserve the address outside other pools. Persist the VLAN interface and make it ready before Docker restores networks on boot. Keep the service uplink separate from the gateway trunk. Never bridge the two ports. Same-VLAN traffic bypasses routed firewall rules. Restrict peers with upstream isolation and application authentication. The GUI does not create physical links or change Docker daemon privileges.

#### Reproduce the service integration check

Build network-config-service and enable `SERVICE_VLAN_TEST=1` for the offline VM launcher below in a fresh private directory. The fixture installs the gateway generator's nftables policy and matching plan in the disposable guest. The router and clients use separate network namespaces. The PMS peer uses synthetic room 701. Never use guest records. Build the test adapter from the local `casting-services-pms:local` image with the following Dockerfile, then export it with `docker save`.

```dockerfile
FROM casting-services-pms:local
ENV PMS_STATE_DIR=/tmp/pms PMS_SERVICE_SOCKET_PATH=/tmp/pms.sock PMS_SERVICE_TCP_PORT=9080 PMS_SERVICE_TCP_HOST=0.0.0.0
HEALTHCHECK NONE
ENTRYPOINT ["node","/pms/dist/index.js"]
```

Sign the archive using a trusted lab publisher. Use a patched image that passes the current scan. Import as `qa-pms` with UID 1000, 192 MiB, 0.5 CPU and VLAN 405. Use TCP port 9080 for all three entries. Deny port5 source 10.10.40.11/32, allow port5 source 10.10.40.0/24, then forward port1 port 24055 from 192.0.2.10/32. Approve independently and start within the fixture's probe window. Check the current VM serial log for both allowed and denied clients, the FIAS handshake and check-in and checkout in the adapter outbox. Restart the same fixture with its data disk to repeat. The host controller’s gateway draft is independent of this fixed lab policy.

### Reusable profiles and service networking

A property administrator can create a stopped instance, review its limits, start it, stop it, restart it or remove it. Start is disabled while enabled. Built-in controls manage the service inside its existing supervisor. Custom controls address the matching Docker container by ID. Removing a dashboard-created instance releases its settings and reservations. A retained data volume requires host review before reusing its name. For a single host-approved profile, Remove keeps the profile available for redeployment.

For a reusable vendor connector, install a root-owned file such as `/srv/casting/workloads/templates/property-adapter.json` with mode 0600. Use a root-only directory. Replace the example digest with the verified, locally installed image ID and use the vendor's real service ports. This example describes the policy format only.

```json
{
  "profile": {
    "name": "property-adapter",
    "image": "sha256:REPLACE_WITH_64_HEX_DIGITS",
    "uid": 1000, "cpu": 0.5, "memory": 256
  },
  "networks": ["none", "hotel-net-services"],
  "bindings": ["127.0.0.1"],
  "services": [
    {"label": "Integration API", "target": 8088, "protocol": "tcp"},
    {"label": "Events", "target": 8089, "protocol": "udp"}
  ]
}
```

* The host approves the image, command, identity, environment and optional volume once. Keep network, IP and forwarding choices outside the base profile. Changing a template invalidates stale creation requests. Existing instances retain their approved configuration.
* One service network per instance prevents a connector becoming an unintended bridge between zones. On a user-defined bridge, peers use `hotel-addon-INSTANCE` and the service's container port. Select automatic addressing or a reserved IPv4 address inside the provisioned subnet. Keep static addresses outside the automatic allocation range.
* Use `none` for isolated jobs, an approved internal bridge for private peers and provisioned macvlan or ipvlan for direct access. Publishing requires a non-internal bridge explicitly labelled both `io.casting.appliance.network=approved` and `io.casting.appliance.egress=approved`. Review its routing, egress restrictions, host bindings and firewall before labelling it. Bind to loopback by default. Only allow a private service IP when necessary. Verify isolation from guest, management and WAN networks with real traffic.
* Leave host ports empty for peer-only access. Up to 16 TCP or UDP mappings can use host ports 20000–29999. The manager reserves each protocol and port across managed profiles, including stopped ones. Docker can reject a start if a separate host service has taken the port. The manager checks published bindings on start. Verify application responses separately and supply a Docker health check in the image.
* An image can run multiple services under its own supervisor. Start, stop and resource limits apply to the entire container. Use separate instances for independent upgrades or crash isolation. The manager reserves at most half of host CPU and RAM in aggregate. Plan disk, I/O and network headroom separately.

### Offline development VM

For Apple silicon, use the isolated Debian fixture from the gateway lab. The VM has no physical network adapters. The first run stages Debian Docker packages and a local ARM64 `python:3.12-slim` image. Use a private directory outside sync and a prepared `aurora-router-fixture:local` image.

```sh
export LAB_ROOT="$HOME/aurora-workload-lab"
export WORKLOAD_SPOOL="$LAB_ROOT/spool"
bash os-image/workloads/run-lab.sh /absolute/path/to/router-fixture "$LAB_ROOT"
```

Keep that launcher running. Include `docker-compose.workloads-local.yml` alongside the controller's existing Compose files with the same exported mailbox path. Build the bridge from `os-image/workloads/Dockerfile.local` in this checkout. The API sees only a private Unix socket. The bridge has no network and no Docker socket. Only the lab VM owns the test engine. Restart the launcher with the same directory after a Mac restart to recover the test data disk. The VM launch is manual.

The lab offers `site-check` on `hotel-net-lab` (172.29.99.0/24) with HTTP readiness on TCP 8088 and a UDP ping response on 8089. Loopback forwarding terminates inside the VM. To reproduce the network probes in a dedicated test lab, launch with `WORKLOAD_TEST_PROBES=1`. Create `qa-north` and `qa-south` with both protocols forwarded to 23456 and 23457 respectively. Check the guest log for HTTP, UDP and peer DNS results. Stop and remove only the test instances. Leave the probes off during regular use.

### Approve an image

A host administrator reviews the image, command, network and storage contract. Verify provenance and the expected image ID through a trusted channel before loading a vendor archive. Docker image IDs pin content and do not authenticate a publisher. Registry credentials, image archives and arbitrary Docker arguments never go through the CMS. The test release key and OS signatures do not sign third-party images.

The example below serves a small HTTP page on the container's own loopback interface. Replace the archive path and expected ID with verified values. Supply a Docker save archive for Linux AMD64. Run on the commissioned appliance as root.

```sh
set -eu
umask 077
: "${EXPECTED_ID:?Set the trusted full sha256 image ID}"
docker load --input /secure/import/alpine.tar
test "$(docker image inspect --format '{{.Id}}' "$EXPECTED_ID")" = "$EXPECTED_ID"
cat >/root/site-check.json <<EOF_PROFILE
{
  "name": "site-check",
  "image": "$EXPECTED_ID",
  "uid": 1000,
  "memory": 64,
  "cpu": 0.25,
  "network": "none",
  "args": ["sh", "-ec", "set -eu\nprintf 'HTTP/1.0 200 OK\\\\r\\\\nContent-Length: 5\\\\r\\\\n\\\\r\\\\nhello' >/tmp/reply\nwhile :; do nc -l -p 8088 </tmp/reply >/dev/null; done"]
}
EOF_PROFILE
casting-workloads approve /root/site-check.json
casting-workloads list
```

Open **Network → Containers**, tick **Container is on** and save. Then check application readiness. For this Alpine example run `docker exec hotel-addon-site-check wget -qO- http://127.0.0.1:8088/` on the appliance. Running means the container is running. If the image includes a Docker health check the dashboard displays that result separately. The supervisor probes for the three bundled services do not automatically apply to arbitrary software.

### Runtime and data policy

* Use a unique lowercase name beginning with a letter, up to 40 characters. The remaining characters may be letters, digits or hyphens. Approval requires an installed image with its full immutable SHA-256 ID, a numeric nonzero UID (also used as GID), a memory cap in MiB and a CPU limit. The manager admits up to 64 profiles reserving at most half the machine's RAM in total. Budget CPU, disk, log I/O and any additional network traffic separately before commissioning.
* Omit `args` for the image defaults. Optional `env` is a JSON object of nonsecret string values. Docker administrators can see container configuration. Do not put secrets in commands or environment variables.
* Workloads have a read-only root filesystem, a temporary 32 MiB /tmp, 128 PID limit, bounded Docker logs, dropped capabilities and no privilege escalation. They cannot request host paths, devices, host networking or arbitrary port publishing. Workloads must support these restrictions. A root administrator remains responsible for reviewing third-party code and keeping the runtime updated.
* The default network is `none`. With `"network": "console"` an administrator chooses one of the [networks for containers](PROPERTY_NETWORK_AND_CASTING.md#networks-for-containers) in the console. This is the simplest way, and the gateway's policies apply to it. The choice is kept beside the profile, and `revoke` removes both. Otherwise a network engineer may provision an internal Docker bridge or an ipvlan or macvlan network with a name such as `hotel-net-services` and label `io.casting.appliance.network=approved`. Assign the exact name in `network`. Confirm VLAN isolation and firewall policy before approval. Reserve these networks for the intended trust zone. Do not attach untrusted services to a guest or management LAN.
* Optional `data` selects one named volume mounted under /data, /app/data or /var/lib. The image must provide a compatible writable directory for the chosen UID. Preflight ownership and free space. Deployments retain the named data volume when the stopped container is removed. Back up the volume, profile and approved image independently. The built-in property backup covers the database, media and gateway only. Check for old data before reusing a name.
* The runtime uses Docker's unless-stopped policy. Profiles live on /srv/casting/workloads and Docker state is on the shared A/B state partition. OS rollback does not rewind third-party data or image versions. To switch versions, first back up and verify application migration compatibility. Stop and remove the old container, run `casting-workloads revoke site-check`, approve the replacement profile, then deploy. Keep the prior image and profile for a separate workload rollback.
* Each lifecycle action also works on the appliance via `casting-workloads deploy site-check`, `stop`, `start`, `restart` and `remove`. These commands print only the filtered inventory. On a timeout refresh first and inspect the journal before retrying. Do not act directly on unrelated containers or retag the base platform images.

### Virtual appliances

RUCKUS publishes a [vSZ KVM virtual disk](https://support.ruckuswireless.com/software/4370-vsz-7-1-0-lt-ga-software-release-kvm-qcow2-bin-image). Use a licensed, vendor-supported hypervisor for that controller. A QCOW2, OVA or VHD cannot be imported through this Docker manager. Keep controller management on a separate network. No vSZ binary, license or guest credentials are included.
