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

The reference stack has no external interfaces or published service ports. Site integration requires a reviewed service VLAN, routes and firewall allowlist. Keep administrator traffic separate. Local health is independent of upstream reachability. Volume state contains sensitive material. The existing property backup does not include these new volumes. Arrange encrypted backups and a tested restore of the state volumes before live use. Include the broker, service network and vendor protocol choices in the [security review](POST_QUANTUM.md).

For an isolated regression check after building all three local images, run `sh deployment/services/check.sh --disposable`. It creates its own Compose project, verifies protocol checks, restarts the stopped FreeRADIUS container to verify durable intent, starts it again, restarts PMS and terminates only the disposable SNMP child to check recovery. The script removes its own test project and volumes on exit.

## Custom containers on the installed appliance

The A/B build with `OS_SERVICE_CATALOG=1` installs `casting-workloads`. The console lists profiles under **Network → Containers**. Staff who manage the network can read status. A property administrator can choose its network, switch it on or off and restart it. The platform logs the request and result in the property audit log. Review the local host journal with `journalctl -u casting-workloads`. Run host approval commands through an individually attributable administrator session.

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
