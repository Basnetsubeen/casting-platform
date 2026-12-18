# Managed property services

Open Operations → Service containers. Users with system view can inspect the catalogue. Only a property administrator can confirm service changes. Start, stop and restart act on one daemon within its container. The supervisor stays alive, stores the desired state on its volume, checks every ten seconds and restarts an unexpected exit or a daemon that fails three probes. After four starts within five minutes it pauses until an administrator intervenes. Automatic recovery events go to container logs. The application records accepted requests before dispatch and the HTTP outcome through the audit hook. A response confirms dispatch. Wait for the next protocol check before declaring the service operational.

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
