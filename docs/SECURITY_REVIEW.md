# Security review and local incident triage

Open [Security](http://localhost:3080/fleet#security) with a fleet administrator or IT technician account. The hub applies hotel, region, group and brand permissions. Viewers cannot use this page or request a review. Site names and counts are visible to authorized operators. The review records the operator, site, decision source and checklist identifiers in the hub audit log.

## Automatic support suspension

A fresh, authenticated hotel report of a suspicious process or missing default firewall protection triggers a hold for that hotel. Simulation, duplicate and stale samples, failed sign-ins alone and model suggestions cannot trigger a hold. The hub keeps collecting reports. It records the reason and number of revoked grants and cancelled jobs under `/fleet/security/hold`.

- The hub revokes temporary VPN grants, excludes the site from the relay manifest, ends remote console access on its next check and blocks new support enrolment and password recovery approvals. Previously issued relay leases can last up to 60 seconds.
- Queued fleet commands are cancelled. The hub blocks task pickup and new site actions, bulk publication and automatic repairs for that property. Check jobs already dispatched and any issued reset codes separately.
- Guest services keep running under the hotel's current configuration. This response covers the fleet support channels. It does not isolate the physical network, disable local accounts or stop other policy and OS distribution channels.
- In **Fleet → Security**, expand **Support suspended**. Preserve evidence and verify the appliance locally. A fleet administrator can release the hold with an incident ticket after a newer live sample reports normal firewall policy, zero suspicious processes and zero changed files. It must be within 90 seconds of the hub clock. A missing field keeps the hold in place. The release records the operator and ticket. Reissue grants separately.

## Audit export

Use **Fleet → Audit log → Export audit records**. Fleet administrators can download one UTC interval of at most 31 days and 10,000 events. The start is inclusive and end exclusive. Shorten an oversized interval. The hub records the operator, time range, row count and SHA-256 checksum. NDJSON contains one event per line, ordered by time and ID. Automated and manual exports use the same format. Only approved structured fields accompany events. Raw request targets and query strings are omitted. Operator names, ticket references and site identifiers can still identify people or properties. Restrict access to the files.

**Optional collector.** Forwarding is off until the fleet host supplies all three values below. Only configure an authorised internal receiver.

| Setting | Required value |
|---|---|
| `FLEET_AUDIT_URL` | HTTPS endpoint without embedded credentials, query or fragment |
| `FLEET_AUDIT_TOKEN` | Dedicated bearer secret of 32–1024 printable non-space ASCII characters |
| `FLEET_AUDIT_FROM` | Earliest eligible UTC timestamp, for example `2026-12-01T00:00:00Z` |

The hub posts up to 500 events every 15 seconds and drains full batches more quickly. It refuses redirects. The receiver should deduplicate by event ID, verify the request's `X-Audit-SHA256` over the exact NDJSON bytes, persist the records and return a successful HTTP status with the matching header. A missing receipt keeps rows pending across restarts and retries with backoff up to five minutes. Audit log shows the oldest pending event. Delivery status is per event for one destination. Changing destination does not replay delivered events. Use manual export to backfill. A checksum is an integrity check. Independent retention and tamper-resistant storage remain the collector's responsibility.

## Protection layers

No system is impossible to break into. These layers make an attack harder, limit how far it gets and tell staff early. Open **Security → Attack protection** in the hotel console to see blocked devices, the reasons and an **Unblock** button. It needs the network permission.

| Layer | What it does | Where |
| --- | --- | --- |
| Staff controls closed to guests | The API refuses every staff route from guest Wi-Fi. On the appliance it accepts them only through the staff console. New routes start closed | `backend/src/shield.ts` |
| Device blocking | Asking for files only scanners want (such as `/.env`), probing staff routes or flooding blocks that address for 15 minutes. Other devices are not affected | `backend/src/shield.ts` |
| Request limit | 1,200 requests a minute per address | `backend/src/shield.ts` |
| Sign-in limit | 20 wrong passwords or codes in 10 minutes per device, on top of the account lock after five | `backend/src/user-routes.ts` |
| Browser rules | Other websites cannot read the API or show the console in a frame | `cors-origin.ts`, `cms/next.config.js` |
| Session key | A missing or example `JWT_SECRET` is replaced by a random one. Staff then sign in again after each restart, and Protection shows a warning | `backend/src/signing-key.ts` |
| Containers | No spare root powers and no way to gain more. The TV page and casting proxy are read-only | `docker-compose.yml` |
| Firewall | Limits new connections per guest (200 a second) and per SSH source (60 a minute) | `network-config-service` |
| Traffic inspection | Off by default. Blocks apps and known attacks on traffic between hotel networks and the internet. See [SECURITY_GATEWAY.md](SECURITY_GATEWAY.md) | `security-service` |
| Settings commands | Fixed commands only. Each uses a route that checks the permission. Restarts need an administrator, are limited, and leave the network, firewall and database alone. Logs reach the screen as plain text | `cms/app/lib/cli.ts`, `device-status/src/inside.ts` |
| Root shell | Full control of the operating system from the console, asked for by the owner. Administrators only, checked on every request and every 10 seconds while a shell is on screen. Refused from guest networks. From the hub it is off until someone at the hotel runs `aurora hub-shell on`, and then needs a hub administrator and a fresh code or passkey (see below). A shell belongs to the account that opened it. Opening and closing are in the audit log, never what was typed. **Remaining risk:** a stolen administrator sign-in, or a hole in the backend, now gives root on that hotel's device. `systemctl mask --now os-shell` removes it | `os-shell`, `backend/src/os-shell.ts` |
| Physical access | The console menu and management page need no sign-in. They show no guest data. The page changes nothing, and the menu can only restart, or reset the ports with a PIN. Holding the reset button erases the hotel's data, so keep the device in a locked room. See [DEVICE_STATUS.md](DEVICE_STATUS.md) | `device-status` |
| Operating system | Keys-only SSH with fewer tries, and safer kernel settings | `sshd_config.d`, `sysctl.d` |
| Wi-Fi codes by text | Limits for each phone, number, day and country, so nobody can run up the bill. A code is tied to the phone that asked. Numbers are never stored or logged. Twilio's key is never shown again. It is stored as it is, so protect backups | `backend/src/text-codes.ts` |
| Codes that sign a phone in | A room's phone code is sent only to that room's paired TV during the stay it was made for, and never back to the console or into a log. Only https (without a password in it), sip and tel links are accepted. It is stored as it is, so protect backups | `backend/src/guest-services/phones.ts` |
| Tools on the device | The image now has the usual Linux tools (such as `tcpdump`, `nmap` and `strace`) for the root shell. They give no right that root lacks, but help whoever already has root. There is no compiler | `shell-tools.list.chroot` |
| Break-in signs | Alerts when accounts, SSH keys, scheduled jobs or services change, when a program runs from a temporary folder or memory, or when a command shell is connected to the network | `casting-monitor` |
| Dependencies | CI fails on known high or critical holes in anything that ships | `checks.yml` |

When **System files changed** appears, run `journalctl -u casting-monitor | grep security:` on the appliance to see which files. If the change was planned, approve it with `sudo python3 /usr/local/sbin/casting-monitor accept`. A signed update or a maintenance pause approves changes by itself.

### Settings

- `CORS_ORIGINS`: other websites allowed to read the API, comma separated. Usually empty.
- `TRUST_PROXY=1` on the console: only when it can be reached solely through your own HTTPS proxy, which must set `X-Forwarded-For`. The hub's Compose file sets it. Without that header, per-device limits on the hub do nothing and only the account lock applies.
- Scripts that call staff routes on port 4000 of an appliance must go through the console at `/casting-api` instead.

### A hotel's controller opened from the hub

- The hotel has to allow it (`FLEET_CONSOLE_ENABLED=1`), and it makes the connection. Each request runs through the hotel's own routes with a single-use token.
- Both sides hold the same list of routes that never cross, so a hub that was taken over still can't create accounts or read passwords at a hotel. It could change anything else there. Protect hub accounts first, and leave the setting off where nobody uses it.
- The root shell has its own switch (`FLEET_SHELL_ENABLED`), off by default and off again when a gateway joins a hub. The hub asks for an authenticator code or a passkey for each visit, and again after 30 minutes without typing. Each question for a passkey works once, for five minutes and for that visit. Five wrong tries block it for 15 minutes. Each hub administrator has a shell of their own, and both audit logs say who opened it.
- **The hub's own root shell** is the most powerful thing in the platform: it reaches every hotel's data. It is absent unless someone at the server installs the service and adds `docker-compose.fleet-shell.yml`. Administrators only, with a code or passkey for each sign-in, again after 30 minutes without typing, and five wrong tries in 15 minutes shared with the hotels' shells. Remaining risk: while it is on, a hole in the hub's backend gives root on the hub's server, where it would otherwise stay inside a container. Checked by `hub-shell.test.ts`
- **Remaining risk:** the hub checks the code or passkey, not the hotel. A hub that was taken over, or a stolen administrator sign-in together with its authenticator or passkey, is root at every hotel whose switch is on. Switch it off after the work.
- Answers from a hotel are shown as data only. Pages and scripts are refused, so one hotel can't attack hub staff.

### Known limits

- A flood that fills the hotel's internet line must be stopped by the internet provider. For the hub, put a service such as Cloudflare in front.
- Blocks and counters are kept in memory and clear when the API restarts.
- An attacker with many addresses gets a separate allowance for each one.
- Break-in signs come from simple rules. Someone with full control of the machine can switch them off, and quieter methods can go unseen. This does not replace a managed detection service or an outside penetration test.
- The backend and console containers are not read-only.
- Docker Desktop hides visitors' addresses, so blocking works fully only on Linux.

## What the signals mean

The property backend counts failed console sign-ins (401, 403 or 423) and other forbidden actions recorded in the staff audit log over five minutes. It uses aggregate counts even if directory sharing is disabled. The appliance monitor separately counts selected SSH authentication failure messages from up to 500 recent ssh.service journal records and checks whether the live inet hotelgw input and forward hooks have drop policies. This check does not inspect individual exceptions or establish reachability. Busy logs can undercount SSH events. Failed attempts may also be legitimate mistakes.

| Observation | Review | Critical |
| --- | --- | --- |
| Failed sign-ins | 8 | 24 |
| Other forbidden staff actions | 5 | 15 |
| SSH failure messages | 8 | 24 |
| Devices blocked for hostile requests | 1 | Never |
| System files changed | 1 | Never |
| Suspicious program running | Never | 1 |
| Expected firewall policies missing | Immediate dashboard flag | Critical site alert |

The site alert engine requires two observations for opening and clearing an alert. Missing measurements hold existing alerts. Existing staff notification settings apply. The fleet page shows the latest snapshot, refreshes every 30 seconds and treats reports older than three minutes as incomplete. Review and incomplete counts may overlap. Check the site alert history for earlier episodes. The central review covers reported property activity. Hubs from before these counts were added keep receiving the older report. It does not inspect traffic payloads, detect arbitrary malware, or monitor every login to the hub itself.

## Deployment

1. Upgrade the fleet API and console first. Updated sites negotiate the x-fleet-security capability. No database migration is required for this feature.
2. Deploy the updated property backend with the updated casting-monitor in a tested, signed appliance image. Ensure CASTING_MONITOR_REQUIRED=1 and the appliance status directory is mounted read-only into the backend. A site without a monitored hotelgw firewall should leave host checks disabled until commissioned. The localhost property simulators report application events only.
3. Standard checklists work offline with the model disabled. For local model review use a trusted local Ollama instance with gemma3:4b already installed. Set FLEET_LOCAL_TRIAGE=1 on the fleet API. The default target is 127.0.0.1 in the API network namespace. For Docker Desktop with Ollama on the host, set FLEET_MODEL_HOST=desktop. Keep the model API private. Avoid binding it to guest or WAN interfaces. Verify the model origin and disable any external forwarding.
4. Click **Prioritize checks** on a site. The model receives only counts, policy states, predefined unhealthy service IDs and possible checklist IDs. No log text, names, hotel identifiers, keys, credentials, network addresses or guest records enter its request. The only accepted response is one predefined candidate ID in a strict JSON object. The application supplies every word displayed in the checklist. Review priority cannot override a missing firewall policy. The model has no access to a shell, database tools, network controls, service credentials or the recovery queue.
5. A busy, malformed or unavailable model returns the predefined checklist. The API limits concurrent calls to one per process, spaces starts by five seconds, bounds response size and times out after 30 seconds. To disable inference set FLEET_LOCAL_TRIAGE=0 and recreate the fleet API. No cloud provider is used for this. The separate, optional [gateway assistant](FLEET.md#ask-claude) does use one. See [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs) and [OWASP guidance on prompt injection](https://genai.owasp.org/llmrisk/llm01-prompt-injection/).

## Response

Check the timestamp, coverage and maintenance window. Preserve evidence, contact the hotel and validate the change against authorized activity. Use the existing reviewed rollback or VPN revocation controls where appropriate. Service recovery remains subject to existing site permission, eligible services, budgets and maintenance controls. The model cannot enable, disable or trigger those actions. Treat a suspected compromise as a human incident response matter.

For lost site administrator credentials, follow [controller recovery and commissioning](CONTROLLER_RECOVERY.md).
