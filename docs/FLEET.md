# Central hotel monitoring and controls

Run the central service once on its own infrastructure. Each hotel keeps its existing appliance, database and accounts. Reporting is off unless configured. A disconnected hub does not stop local room controls. Each hotel must opt in separately to remote actions. The appliance initiates all connections to the hub.

Start with [gateway enrolment and remote support](GATEWAY_ENROLLMENT.md) and [Ask Aurora and scheduled reviews](ASK_AURORA.md).

See [Guest service quality and OS release comparisons](SERVICE_QUALITY.md) for workflow measurements, trigger criteria and limits.

## Fleet admin centre

Open **Admin centre** at `/fleet#admin-centre` with a Fleet administrator account. It refreshes every minute. It uses Fleet reports and local identity records. It does not require a Microsoft tenant.

* **Overview** scores active admin MFA enrolment (20), availability of at least two unlocked MFA administrators (10), measured sign-in checks below the incident thresholds (15), a default-deny firewall (20), clean process and file checks with no support hold (20), and verified recovery (15). Each control earns its weight multiplied by the fraction passing. The total rounds down. Site checks include enrolled, non-simulated hotels. Missing readings and heartbeats older than three minutes cannot earn credit. With no live sites there is no score. Use this operational indicator to prioritise checks. It does not certify regulatory compliance.
* **Compliance** filters reports by hotel, region and status. A missing policy is unassigned. Without a current report, an enrolled iPad and reported defaults, an assigned hotel is unverified. Drift means different TV, radio or casting defaults, or an overdue percentage above the policy limit. Device faults and security observations appear separately. Check a hotel's reported defaults before requesting a correction. A correction cannot fix a tablet that is offline.
* **Device policies** sets a baseline for all enrolled hotels or a branch of the organisation. The closest enabled ancestor wins. Retiring a policy restores inheritance. A policy approval changes the check only. Individual iPad media changes at a managed hotel require a separate reviewed correction. Published room overrides remain in place. TV and receiver firmware targets and network standards keep their own workflows.
* **Approvals** records a reason, the proposed settings, the original settings, both identities and decision notes. Another active MFA administrator must decide within 30 minutes. The author can withdraw. The list shows up to 50 open requests followed by 25 recent decisions or expirations. Use Audit log for older actions. A correction waits up to 90 seconds for pickup and 120 seconds for acknowledgement. A changed hotel, policy, licence or administrator can prevent delivery. Check the next report before retrying an unconfirmed result.
* A reviewed **support hold** cancels queued operations and revokes engineer VPN grants on the selected live site. Already claimed actions may complete. Release under Security requires a new verified clean report and an incident ticket. Simulated sites cannot receive manual holds.

To undo an applied policy, submit the prior settings as another revision, then request corrections only for the hotels to revert. Before rolling back the Fleet software, drain or cancel pending device changes. Keep the additive tables for audit history. Older releases do not enforce these policies, so restrict direct edits while running an older release.

## Device review and firmware coverage

Open **Hotels → Devices**. Pick a location or type and search by hotel, room, device ID, model or version. The coverage bar counts all devices matching those filters. The numerator includes only devices with a reported version matching their configured target. Missing details, models without targets and unverified devices remain visible in the denominator. A revoked or silent hotel, an unavailable device manager or an unknown status prevents a match from being credited.

Choose a coverage group to filter the list and its state counts. Select a row for the check time, hotel heartbeat, firmware details and suggested next steps. **Open room** takes you to the existing scoped controls. A device without a room links to its hotel. **Refresh** reads directly from PostgreSQL. The page polls every minute.

Administrators can choose or clear a version under **Models and versions**. Review the scope before confirming. The target applies across the fleet for that model, including properties outside the current filters. This records a reporting expectation and writes the administrator, model, version or removal and outcome to the audit trail. It installs no firmware.

### Local socket cache

For a local single-host Fleet, set `LOCAL_FLEET_DIR` to an absolute private directory outside the repository. Run `sh deployment/monitoring/init-local-fleet-cache.sh` once. Keep both generated files private. The script refuses to overwrite existing credentials. Add `-f deployment/monitoring/local-fleet-redis.yml` after the Fleet Compose file when starting or stopping the stack. Start `fleet-cache` first. The installed localhost launcher already includes this configuration.

The local Redis service has no network, no disk persistence, a 64 MiB eviction limit and an authenticated Unix socket. Only the API and cache mount its volume. The API can fall back to PostgreSQL while Redis reconnects. The socket configuration takes precedence over `FLEET_REDIS_URL`. To disable it, remove the socket override and recreate the API and any simulators sharing its network namespace. Keep database volumes in place. The local smoke check is `bash deployment/monitoring/check-local-fleet.sh`. It checks session, device and admin access gates, two migrations, the cache when enabled, simulator network attachment and fresh heartbeats for all three local sources.

### Optional shared inventory cache

Leave `FLEET_REDIS_URL` empty for a PostgreSQL-only Fleet. For a shared hub, supply an authenticated `rediss://` URL from the deployment secret store to each Fleet API replica. Use a private endpoint with a trusted certificate, a dedicated account and a bounded, evictable database. The client uses GET and SET with expiration plus connection setup. Only loopback development endpoints accept `redis://`. Inside Compose, localhost refers to the API container. Do not expose a public Redis port. The controller runtime omits this dependency.

Only the read-only device listing uses this cache. Every request authenticates and resolves current hotel membership and reporting eligibility in PostgreSQL. A change in the visible hotel set, access revision, revocation, report freshness, manager status, summary counters or firmware target changes the lookup key. Device details can lag up to ten seconds at the API. An API replica shares simultaneous identical queries. Each encrypted entry is bound to its scope and expires even if an older value is returned. A missing, unavailable or slow Redis service falls back to PostgreSQL. Sessions, approvals, guest access, controls and live media stay outside the cache. Clearing the URL and restarting the API disables it without a migration.

For integration tests use a dedicated loopback PostgreSQL database named `fleet_scope_test` and an isolated Redis instance. Supply their URLs as `FLEET_SCOPE_TEST_URL` and `FLEET_TEST_REDIS` in the backend test environment. Run `npx vitest run test/fleet-devices.test.ts test/inventory-cache.test.ts test/fleet-sessions.test.ts` after migrating the disposable database.

## Health scores and early warnings

Open **Hotels → Fleet health**. The score averages reporting hotels with usable evidence, giving each property equal weight. A brand selection or viewer grant limits the summary, service counts, filters and detail. Text search and status filters narrow the table only. Select **Below 80**, **Early warnings**, or **No score** to inspect a group. Select the same filter again to clear it.

**All services** breaks down the latest reported checks for casting, gateway, Wi-Fi, PMS, IPTV, room devices, backups and supporting services. An unverified service was reported with unknown state. No report means a reporting hotel supplied no usable reading for that service. A service absent from every current scored report has no row. To inspect counts include both current faults and predictive warnings, so an intermittently failing service can be online during review.

Choose a hotel to see its current score, recent readings, individual deductions and suggested checks. The score starts at 100 and stops at zero. The following defaults are operational heuristics.

| Evidence | Points deducted |
|---|---|
| Failed services | 25 each, up to 60 |
| Degraded services | 8 each, up to 30 |
| Unverified share of reported services | Up to 15, rounded up |
| Faulty or unknown share of device endpoints | Up to 15, rounded up. Unreachable manager costs 15 |
| Overdue share of enrolled iPads | Up to 10, rounded up |
| Recovery incident or unknown backup readiness | 15 or 5 respectively |
| Any open critical incident, including acknowledged incidents | 15 |

Overlapping evidence can contribute to several deductions. A high score cannot rule out an isolated fault. A missing check does not establish availability. Reporting hotels with old software or no verified service states have no score. An offline, revoked or waiting hotel has no current score or prediction and is excluded from service totals. Inspect the offline count separately.

### What triggers a warning

The hub stores up to 60 independent observations from the past hour per hotel. It inspects the last 15 minutes. Closely spaced observations within 30 seconds replace the latest point. Warnings need at least three observations spanning at least 90 seconds.

- Three consecutive degraded readings spanning at least 90 seconds flag sustained degradation.
- Two transitions from online to degraded or failed flag intermittent trouble. An unknown reading breaks a transition. The warning includes the second interruption while a service is down. Repairs require a live fault or degradation, even when a warning persists after the service comes back online.
- Three strictly increasing counts of faulty endpoints or overdue iPads flag growth when the population is stable, at least three devices are monitored, the service is verified and the increase is at least five percentage points.
- A score of 80 or more can trigger a projection below 80 when three comparable readings fall by at least five points overall, with new degradation or a rising fault count. The estimate uses the slower of the last two rates of decline and projects only ten minutes ahead. It is conditional on continued decline.

### Automated incident response

In the fleet console, sign in as an administrator and open **Automation → Configure rules**. Changes affect every enrolled hotel, including open incidents. A stale editor cannot overwrite a newer version. The settings start in dashboard alert mode with all repair actions unchecked. Start there and compare the forecasts with known incidents before enabling repairs. A score alone cannot trigger a repair.

- The hub checks forecasts and open incidents every 15 seconds without an open browser. A fresh prediction at or below the opening score (default 100) opens one incident per hotel and service. The inbox links to the hotel's checks, displays the last score and identifies simulated readings.
- An unacknowledged incident escalates if the score falls to the urgent threshold (default 65), a check fails, a repair fails or the deadline passes (default 10 minutes). The urgent threshold cannot exceed the opening threshold. Set a deadline between 1 minute and 24 hours. Existing incidents still need review after a threshold change.
- **Acknowledge** records ownership and prevents new escalation and repair work on that incident. Disable automation to pause new alerts and responses across the fleet. A job already claimed may finish. A successful command alone never clears an incident. Two fresh healthy samples at least 30 seconds apart without a prediction confirm recovery. A changed source or enrollment closes the old record separately. Look under **History** for closed incidents.
- Each repair requires an active administrator behind the current rule, a fresh degraded service, a matching forecast, a current enrollment and an eligible hotel. Enable remote actions on the hotel with `FLEET_REMOTE_ENABLED=1`. Its local monitor must allow active recovery. A hotel running an older reporter, with stale telemetry or without the local permission will not receive repairs. A simulated job cannot operate on a real signal.
- Set 1–3 attempts per incident (default 1) and 5–1440 minutes between attempts for that hotel and service (default 30). The cooldown spans consecutive incidents. A queued job consumes an attempt, including when cancelled. Each hotel has a single command slot shared with manual actions and publications. The hotel writes a receipt before execution. A duplicate command ID cannot execute twice.
- **Audit log** records rule versions and operators, incidents, holds, escalations, repair jobs, claims, outcomes, acknowledgments and closure. **Action history** at the hotel shows the repair receipt and outcome. Investigate a failed or unconfirmed repair before approving additional attempts.

| Selectable service | Local action |
|---|---|
| TV and radio feeds or signal probe | Reload the saved targets and send them to the probe |
| TV streaming | Retry one failed worker for an active channel with a viewer in the past 30 seconds |
| Guest Wi-Fi | Run one session reconciliation and report portal sync errors |

All other services, including casting, PMS, firewall and gateway, use alerts and escalation only. These rules cannot reboot a device, change network configuration, retune working streams or run arbitrary commands.

### Optional fleet email

Set `FLEET_SMTP_HOST`, `FLEET_SMTP_PORT`, `FLEET_SMTP_FROM`, `FLEET_ALERT_TO` and `FLEET_URGENT_TO` on the hub. Use separate comma-separated lists of up to ten addresses per group. Supply `FLEET_SMTP_USER` and `FLEET_SMTP_PASSWORD` from a protected environment when required. Port 465 uses implicit TLS. Other ports require STARTTLS. Recreate the fleet API and select urgent only or opening and escalation in **Configure rules**. Enabling delivery applies to future events.

The mail worker checks every 30 seconds and batches up to 100 pending events per group. Digests include counts and directions to the console. Simulations never send email. The worker skips closed and acknowledged incidents and superseded opening notices. A rejected or interrupted send can retry after three minutes, up to four attempts. A partially accepted email may reach some recipients more than once. Check audit results and test with controlled recipients before deployment.

### Compatibility and privacy

Apply both fleet health migrations and `20261217200000_fleet_automation`, upgrade the hub and console, then upgrade appliances. Existing property reporting credentials continue to work. The hub advertises support via `x-fleet-health: 1`. The first heartbeat negotiates capabilities. The next heartbeat can include the most recent committed local monitor timestamp and up to 19 allowlisted service states. No guest information, alert text, stream addresses or credentials are added to the health payload. Simulated checks are identified in the UI and included in the displayed average when present.

Reports with a monitor sample older than 90 seconds or more than ten seconds ahead of the hub clock do not receive a score. No usable report, key rotation, revocation, backward timestamps, a switch between simulated and real data or a gap longer than three minutes breaks the prediction history. On a reporter restart, allow one handshake and three independent checks for fresh warnings. The normal report interval is about a minute. The console refreshes every 30 seconds.

## History and the monthly report

The hub keeps one reading an hour for each hotel, for 100 days. **Hotels** charts health, devices online, casting, guests and internet use for the whole fleet, a region, a brand or one hotel. Hotels need the new reporter. Until then their charts stay empty.

**Hotels → Monthly report** covers the part of the fleet chosen under **Hotels**, and lists up to 50 hotels with the lowest health first. A hotel that sent nothing is at the top. **Print or save as PDF** prints only the report. The hub can't add up threats, because it keeps one reading in twelve.

With 1,000 made-up hotels and 1.44 million readings on a laptop, every chart and report took less than half a second. The database used 271 MB.

## Casting across hotels

**Fleet → Casting** compares the last seven complete UTC days with the seven before, for the hotels your account can see. It shows casts per day, the most used apps, and how many current stays have cast. Hotels are flagged when casting falls by more than 30%, or stops, after a week with at least 20 casts.

- A cast is one phone pairing with a room TV. Viewing hours are not measured.
- App names come only from hotels with a receiver that reports app starts (`CAST_APP_REPORT_TOKEN`).
- Current stays need guest names or reservations from the booking system. Without them the figure is unknown, not zero.
- Late or missing reports are left out of every total and listed under **No report**.

Hotels send daily counts only, never rooms, guests, devices or titles. Upgrade the hub first; reporters add the section once the hub accepts it. Each hotel needs migration `20261223120000_cast_stay`. Sessions from before it are not counted as casting stays.

## Availability across hotels

**Fleet → Operations → Availability** shows which hotels met their own [targets](CONSOLE.md#availability-and-scheduled-reports) over the last 30 days, which switches or access points are down, and which service most often missed its target. A service that fails at several hotels points at the service, not at one hotel.

Hotels send the eight worst parts and counts. Names of equipment are included, addresses and serial numbers are not. A hotel with no current report is left out of every total. Upgrade the hub first.

## Launch a hub

1. Use a separate database, origin, signing key and admin account for the hub. The standalone Compose project provides a dedicated PostgreSQL volume. Back it up independently of the hotel appliances. Supply these values through your deployment secret store or a restricted environment file outside version control.

```dotenv
FLEET_DB_PASSWORD=<unique URL-safe database password>
FLEET_JWT_SECRET=<at least 32 random characters>
FLEET_MFA_KEY=<a different value of at least 32 random characters>
# Optional work directories and Cloudflare Turnstile
FLEET_PUBLIC_URL=https://fleet.example.com
FLEET_OIDC_MICROSOFT_TENANT=
FLEET_OIDC_MICROSOFT_CLIENT_ID=
FLEET_OIDC_MICROSOFT_CLIENT_SECRET=
FLEET_OIDC_MICROSOFT_OBJECT_IDS=
FLEET_OIDC_GOOGLE_CLIENT_ID=
FLEET_OIDC_GOOGLE_CLIENT_SECRET=
FLEET_OIDC_GOOGLE_DOMAINS=
FLEET_OIDC_JUMPCLOUD_REGION=US
FLEET_OIDC_JUMPCLOUD_CLIENT_ID=
FLEET_OIDC_JUMPCLOUD_CLIENT_SECRET=
FLEET_OIDC_JUMPCLOUD_DOMAINS=
FLEET_OIDC_JUMPCLOUD_SUBJECTS=
FLEET_OIDC_CUSTOM_LABEL=
FLEET_OIDC_CUSTOM_ISSUER=
FLEET_OIDC_CUSTOM_CLIENT_ID=
FLEET_OIDC_CUSTOM_CLIENT_SECRET=
FLEET_OIDC_CUSTOM_DOMAINS=
FLEET_OIDC_CUSTOM_SUBJECTS=
FLEET_TURNSTILE_SITE_KEY=
FLEET_TURNSTILE_SECRET_KEY=
FLEET_ADMIN_USERNAME=admin
FLEET_ADMIN_PASSWORD=<unique bootstrap password of at least 14 characters>
```

2. From the repository root, run `docker compose --env-file /secure/fleet.env -f docker-compose.fleet.yml up -d --build`. This is an independent project. Keep its volume and project name distinct from any property stack. The API runs migrations on startup and the initial account is created only in an empty user database. Change the password through the account menu. Changing the bootstrap variable does not reset an existing account.
3. Use a trusted HTTPS origin. Forward `POST /api/fleet/report/<hotel-id>` and, for opted-in properties, POSTs to the same path with `/next`, `/result` and `/standards` appended to the API on loopback port 4080 with the original path and Authorization header. Allow up to 8 MiB per report. Forward the console, including `/casting-api/`, to loopback port 3080 on the management network. Restrict console access to central staff, including the alternate API paths proxied through the CMS. Enforce upload and request rate limits at ingress. Avoid logging credentials, request bodies or responses. Do not expose PostgreSQL. Both containers bind their published ports to loopback.
4. Open `/fleet`. Administrators can add hotels, manage credentials and central accounts, inspect the audit log and control every opted-in hotel. Viewers can read assigned hotels without changing settings. Review existing Viewer accounts after upgrade because they retain all-hotel access. Property staff should keep their local accounts.

### Authenticator codes

Every hub sign-in needs a 6-digit code from an authenticator app, after the password. The hub refuses to start without `FLEET_MFA_KEY`. It encrypts each account's authenticator secret. Keep it in the secret store and back it up with the database. Changing or losing it means every account has to be reset.

- After the upgrade, existing sessions end. Each person sets up an authenticator at their next sign-in: scan the QR code, or enter the key shown, then enter a code. Until then, their account is protected by its password only, so tell staff before upgrading.
- Setup shows 10 one-time recovery codes once. Enter one instead of a code when the phone is lost.
- Five wrong codes lock the account for 15 minutes, the same as wrong passwords. A correct password does not clear the count.
- Another administrator can open **Users → account → Reset authenticator**. This ends that account's sessions and asks for setup again at its next sign-in. Nobody can reset their own.
- The two recovery operators (`FLEET_RECOVERY_ADMIN_ID` and `FLEET_REVIEWER_ID`) use the same code screen, but their secrets come from the fleet host. They never see setup or recovery codes, and nobody can reset them from **Users**. See [appliance security](APPLIANCE_SECURITY.md).
- Changing a password ends that account's other sessions.
- Hotel consoles do not ask for codes.

### Passkeys

A passkey signs in with a fingerprint, a face or a security key instead of a code. A fake sign-in page can ask for a password and a code and use both. It can't use a passkey, because the browser ties it to the hub's address.

1. Open the account menu, then **Passkeys**, then **Add a passkey**. Enter a code from the authenticator app to confirm.
2. Sign out and sign in with it once.
3. Press **Stop accepting codes**. Until then, a fake page could still ask for a code. Recovery codes keep working, so keep them safe or add a second passkey.

- The hub must use https and its usual name. Passkeys don't work on an IP address or after the name changes.
- **Users** shows who has a passkey. **Reset authenticator** removes passkeys too.
- The two recovery operators keep their second step on the fleet host and can't use passkeys here.
- Migrate the hub's database first.

### Site staff

Hotel staff can sign in to the hub and see only their own hotels.

- In **Users**, add an account with the **Site staff** role. Choose up to 20 hotels and what they can do there. Each hotel page then shows a **Site staff at this hotel** panel, where an administrator chooses what that hotel allows. A person gets a right at a hotel only when both their account and that hotel allow it. New hotels allow nothing until you turn rights on.
- Site staff get their own page: their hotels, their access at each one, and, with **See TVs, Chromecasts and rooms**, the hotel's rooms, TVs and Chromecasts. They never see hotel settings, recovery, alerts or other hotels. Another hotel's address answers "not found".
- Fleet pages, bulk publish, users and the audit log stay closed to site staff.
- **Guest Wi-Fi from the hub.** With the guest device, bandwidth and access code rights, staff can do the following from their hotel page:
  - See which guest devices are online. Only the last 4 characters of each device address leave the hotel.
  - Change one device's speed.
  - List, create and revoke access codes.
- **How it works.** Each action goes to the hotel through the same queue as central operations' actions, and usually takes under 10 seconds. The hotel runs it through its own Wi-Fi routes, so its normal limits apply. Its audit log shows the person as `hub:<username>`. The hub's action history stores only a one-line outcome. Device lists and codes stay in the hub's memory for at most 10 minutes, for the person who asked.
- **Turning it on.** A hotel runs these actions only if it has `FLEET_REMOTE_ENABLED=1` and `FLEET_DELEGATION_ENABLED=1` in its backend settings. The hub checks the person's rights again when the hotel collects the action.
- **Checking and restarting devices.** With **Check a TV or Chromecast that isn't working**, staff run the hotel's own checks on one device and see what to try first. The answer holds only which checks passed. **Restart a TV or Chromecast** is a separate right. The same device waits 10 minutes between restarts, and a hotel can have 20 in an hour.
- **Roles.** View only, Front desk, Hotel IT, Marketing and Hotel manager fill in the rights for you. See [CONSOLE.md](CONSOLE.md#hotel-staff-on-the-hub).
- **Screens and pages from the hub.** With the matching right, staff can do the following:
  - Edit the casting page: names, welcome text, image links and colours.
  - Edit the guest Wi-Fi page: hotel name, headline, welcome and help text, and brand colour.
  - Change TV theme logo and background images, and TV tile icons.
- **Uploading images.** Next to each image link there is an **Upload** button. The image is resized in the browser, then kept in the hub's memory until the hotel collects it. If the hotel doesn't collect it within 3 minutes, upload it again. It is never stored in either action history.
  - Casting and TV images go into the hotel's media library, which checks that the file really is a JPEG, PNG or WebP. The link fills in, and **Save** puts it to use.
  - Guest Wi-Fi page logo and background images are saved to the page straight away. This needs the guest page right.
- **How TV changes publish.** Image links must be `https://` or a path on the hotel's own server. TV changes are saved and published straight away. A theme or layout with unpublished changes from central operations is refused rather than published.
- **Printers, phones and scanners.** With the allowed devices right, staff can list, add and remove devices that go online on the guest network without the sign-in page. Each needs a name, a type, a MAC address and a speed, and can have a fixed IP address.
- **Allowed devices at the hotel.** Hotel IT manage the same list in the hotel console under Guest gateway, Allowed devices. It holds up to 200 devices.
- **How allowed devices get online.** The hotel's minute-by-minute Wi-Fi check lets each device through at its fixed IP address. A device without a fixed address uses the address it currently leases on the guest network, which needs the updated portal-service in a new appliance image. A device on the list takes its address ahead of a guest device.
- Hotel consoles refuse the Site staff role. It exists on the hub only.

### Sign-in & SSO

In Fleet, administrators can open **Security → Sign-in & SSO** at `/fleet#sign-in`. Select an integration to copy its registration value and download a blank configuration template. The status shows the API process's configuration. Validate authentication separately. Store keys only in the Fleet secret store or restricted environment file. Recreate the Fleet API after configuration changes.

Set `FLEET_PUBLIC_URL` to the external HTTPS origin, for example `https://fleet.example.com`. Register `https://fleet.example.com/casting-api/api/auth/sso/callback` with each directory. Configure a confidential web application using authorization code flow, S256 PKCE, client secret POST and RS256 ID tokens. Enter the corresponding client ID and client secret from the template. Only configure providers you trust to authenticate assigned staff.

- [Microsoft Entra ID](https://learn.microsoft.com/entra/identity-platform/v2-protocols-oidc) supports Microsoft 365 employees. Use one tenant ID or tenant domain. For **new links** set `FLEET_OIDC_MICROSOFT_OBJECT_IDS` to a JSON map such as `{"alex@hotel.example":"11111111-2222-3333-4444-555555555555"}`. Copy the user object ID from that tenant. Fleet uses the [directory ID](https://learn.microsoft.com/entra/identity-platform/claims-validation) for the invitation. Previously linked subjects keep working.
- [Google Workspace](https://developers.google.com/identity/openid-connect/openid-connect) requires a web OAuth client, verified email and an allowed Workspace domain in `FLEET_OIDC_GOOGLE_DOMAINS`. Personal Gmail is excluded.
- [JumpCloud](https://jumpcloud.com/support/sso-with-oidc) supports US (default), EU and IN regions. Configure email and profile scopes, assign staff groups, and choose the matching region.
- For one other OIDC directory, use the exact HTTPS issuer, including any trailing slash. Authorization, token and key endpoints must use that origin. Set a short display label.
- For JumpCloud and custom directories list allowed email domains separated by commas. If the provider omits `email_verified: true`, set the corresponding `SUBJECTS` variable to a JSON map such as `{"alex@hotel.example":"provider-subject"}`. Obtain the subject from a trusted directory administrator. When present, a pin must always match. Domain approval alone never provisions staff.

Invite each work email through **Users**. Limit permissions and hotel access there. Use only trusted directories for each invited domain because the first eligible identity can claim the invitation. A linked account resolves by provider and permanent subject ID. Changing its email resets the link. A locked or disabled user cannot sign in. Complete sign-in in the original browser within ten minutes and finish Fleet MFA. Test a second administrator before clearing **Allow password sign-in**. Keep a tested emergency recovery procedure outside the console.

The same sign-in lets staff [add their own phones](PROPERTY_NETWORK_AND_CASTING.md#staff-add-their-own-phones) to a hotel's Wi-Fi at `/device?site=<hotel>`, if the hotel allows it. They need no account on the hub and get none. Requests are kept in memory, so a restart of the hub asks people to start again. Run one hub process, or send each browser and hotel to the same one.

### Turnstile and traffic limits

Create a [managed widget](https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/) restricted to the exact Fleet hostname. Set both Turnstile keys. Leaving both empty disables the integration. Allow the widget script and frame from `https://challenges.cloudflare.com` in any upstream content security policy and allow outbound HTTPS to Siteverify from the API. Avoid logging challenge headers, cookies, credentials, OIDC callback queries and responses.

When enabled, password login and SSO start require a fresh check. [Siteverify](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) must confirm the hostname and `fleet_signin` action. An outage blocks new sign-ins including emergency passwords. For a controlled rollback, restore the previous secret set through the deployment console and recreate the Fleet API. Test with temporary accounts first. The widget is for staff sign-in only. Keep unattended hotel reporting and OIDC callbacks free of browser challenges.

The API limits password, SSO and MFA traffic to 30 requests per identified source per minute, 600 total per minute, 32 concurrent requests and 16 KiB per request body. A single sign-in can involve several requests. Limits and counters are per process and reset at restart. Shared NAT addresses can reach the limit earlier. Existing password and MFA failure controls still apply. Inspect **Sign-in traffic** for rate limits, verification failures and outages.

Place the staff hostname behind [upstream DDoS mitigation](https://developers.cloudflare.com/ddos-protection/) and a WAF. Restrict origin ingress to trusted proxies and replace client-supplied forwarding headers with the verified client address. Configure shared limits across replicas. Keep device reporting on its authenticated ingress. Test callback redirects, MFA, sign-in from office NAT and device reports before rollout.

### Database checks

Use Prisma query parameters for all external values. Keep dynamic SQL identifiers restricted to internal metric constants. The SQL regression suite checks for unsafe execution helpers, flags additions to reviewed raw fragments, and verifies bound report parameters. Review the data flow of every changed query and keep the runtime database role separate from migration privileges where provisioned. See [OWASP SQL injection prevention](https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html).


Design and later stages: [hub site access](superpowers/specs/2026-12-18-hub-site-access-design.md).

### Site directory and access

Deploy migration `20261218140000_fleet_directory` to both the hub and properties. Upgrade all hub replicas and the console before upgrading reporters. Disable restricted accounts before rolling back to an older hub. Older software cannot enforce group and site restrictions.

**Hotels → All hotels** opens with the tree beside it. Choose a region, client, brand or hotel to narrow the overview, server details, server logs, rooms, devices, iPads, alerts, local users and site logs. Choose **All hotels** to clear it. The tree holds only hotels the signed-in account may see. To move one hotel, open it and choose **Move hotel**. To move several, tick them under **Hotels → Organisation**. A move changes who can read that hotel’s existing records.

In **Users**, create an **IT manager / technician** or **Viewer**. Select **Limit by region, group, brand or site**. For a Harbour Group IT manager overseeing all Harbour Grand hotels choose group **Harbour Group** and brand **Harbour Grand**. Leave region and site empty for all matching locations, or add APAC to narrow access. Verify the matching count before saving. Each populated list must match. Values within a list are alternatives, with up to 100 per level. Multiple levels are intersected, so selecting two groups and two brands allows every matching combination. For a precise set of exceptions select individual site IDs. A brand-only grant matches that name in every group. A grant follows added sites and changes to placement. Changes apply on the next request and to VPN access on relay refresh. Only administrators can edit placement, manage central accounts, view fleet-wide audit logs, issue VPN grants or publish changes.

The accounts API requires explicit `fleetAccess` whenever a Viewer or IT technician role is assigned. Use `{"mode":"all"}` or `{"mode":"limited","brands":["Harbour Grand"],"groups":["Harbour Group"],"regions":[],"sites":[]}`. At least one selection is required for limited access. Password, name-only and active-state changes preserve current limits. Only administrators have unrestricted management. A site outside a grant returns 404. Branch filters on `GET /api/fleet/hotels` and `GET /api/fleet/hotels/portfolio/resources` can only narrow access. The tree endpoint `GET /api/fleet/hotels/portfolio/tree` returns placement and identity fields for allowed sites. Resource pages contain up to 50 rows. Other workspaces retain their own filters and always enforce account grants.

**Server logs** show up to 60 recent service health samples per appliance. Reporting gaps can reset the sample window. **Site logs** show the latest 100 local console audit events per site. These are structured checks and actions. Full system journals remain local. **Site users** displays up to 500 local console accounts per site in username order and indicates truncation. Management of local accounts stays on the appliance. These last two views are restricted to administrators and IT managers within scope. Viewers can read the operational checks.

Updated appliances send staff metadata after a successful capability handshake. Staff usernames, roles, account state, last login, action type, route template, time and status are included. Password hashes, raw request targets, request bodies and free-form system logs are excluded. To disable staff directory sharing set `FLEET_SHARE_DIRECTORY=0` on a property and restart the reporter. The next accepted inventory without directory data clears that site’s snapshot. The central account and audit records are independent of these snapshots. Check local privacy requirements and retention policies before rolling out.

### Regions, clients, brands and hotels

**Hotels → Organisation** builds a tree of any depth, such as APAC, Australia, a client, a brand and its hotels. Administrators add, rename, move and delete levels there. A level can be a region, a client, a brand or an organisational unit. A hotel's address, history and reports do not change when it moves. Account limits made by name before this change do not follow a rename. Edit the account after renaming.

Migration `20261224200000_fleet_units` builds the first tree from the region, group and brand already stored.

### Standards

See [fleet firewall control and guest isolation](FLEET_GATEWAY_CONTROL.md) for address groups, enforcement status, command-line rollback, DHCP relay and dynamic routing previews.

**Hotels → Standards** sets rules once for the whole company, a region, a client or a brand: blocked apps, sites, file types and countries, safe search, threat blocking and busy hours. A lower level adds to the level above it and cannot loosen it. Hotels collect their rules with the next report and show them as set by the hub. A hotel that has not confirmed them shows as waiting. Hotels need this version and the `/standards` address above.

### Devices

**Hotels → Devices** searches every TV, Chromecast and TV box by hotel, room, model or version. Devices of a hotel that stopped reporting show as unknown.

### Alert rules

**Operations → Alert rules** sends chosen problems for one level of the tree by email, Slack or Teams. Each rule sends one message for everything new or fixed since the last one, at most every two minutes. A failed send waits longer each time, up to 30 minutes.

- Rules only send while **Automation** is on. Email uses the [fleet email](#optional-fleet-email) settings.
- Slack and Teams addresses must be public HTTPS addresses. They are stored encrypted with `FLEET_MFA_KEY` and never shown again.
- Messages name the hotel and the problem. They hold no guest, room or network address.

### Tested size

Measured on one laptop with 5,000 made-up hotels and 538,854 devices: hotel list 11 ms, tree 27 ms, device search under 0.7 seconds, and 701 reports a second where 84 are needed. When all 5,000 hotels fail at once, 200 rules send 199 messages in 4 seconds. Real hotels and a slow network were not tested.

### Floors, rooms and devices

**Hotels → Devices → Models and versions** shows which versions each TV and Chromecast model runs. An administrator picks **Use this version** for a model, and **Not on the chosen version** then lists the devices to update. A device that doesn't report its version is not counted. The hub never updates a TV by itself.

Expand a hotel in the site directory to see its floors and rooms. Choose a room to list its devices with brand, model and firmware. See [automatic device setup](DEVICE_SETUP.md).

### Hotel brands

Apply the hub migration `20261213220000_fleet_hotel_brand`. Existing properties start unassigned. Administrators choose a place in the tree during registration, or later with **Move hotel**. The brand follows from that place. Use consistent capitalisation. Brand names are exact after whitespace and Unicode normalisation.

**All brands** filters the overview totals, hotel list and status counts. Search and status narrow the table within that brand. Bulk publish and Guest Wi-Fi have independent brand filters. Filtering keeps explicitly selected targets across pages and brands. Review the full target list before submitting. Brand filtering does not restrict account access.

For `GET /api/fleet/hotels`, omit `brand` for the full fleet or use `brand=` for unassigned hotels. The `brands` array contains names and counts within the signed-in account’s scope. Admins can send `{"brand":"Haven"}` to `POST /api/fleet/hotels/:id/brand` without rotating credentials or changing reporting status.


## Connect a property

1. Choose **Register hotel**. Enter a name, region and unique permanent ID of 2–63 lowercase letters, digits or hyphens, starting with a letter or digit. Save the one-time reporting key in the hotel's secret store. Only a digest is retained centrally.
2. Set `FLEET_URL` to the hub's HTTPS origin without a path, `FLEET_HOTEL_ID` to the ID and `FLEET_REPORT_KEY` to the key in the property backend environment. The ordinary hotel Compose file passes these through. Install the updated backend using the property's deployment process and apply its migrations. Confirm time synchronisation at both ends.
3. Look for a first report within about a minute. Check the room list and compare several room assignments with local **Room iPads** and **Devices**. Automatic monitoring reads the registered inventory in device-manager. Unregistered equipment cannot be discovered centrally.
4. **Rotate key** invalidates the old key immediately and shows the replacement once. Update that property and check the next report. **Revoke key** stops reports without erasing historical inventory. To reconnect, rotate the key and install its replacement. Remove all three variables to turn reporting off locally.

## Interpret the dashboard

- Reports run roughly once a minute, with jitter and retry backoff. The console refreshes every 30 seconds. After three minutes of silence, a hotel is offline. Its last inventory remains visible with a historical warning. Key changes mark a hotel as awaiting a report or revoked.
- Search by hotel name, ID or region. Use the status filters to prioritise offline sites, overdue iPads, device faults or open requests. Select a hotel, then open Rooms, iPads or Devices. Select a room's device count to restrict the list to that exact room. Device search also accepts controller labels, platforms and device IDs.
- Inventory totals include last known records. Fault and overdue totals only cover reporting properties. An iPad is identified by its room assignment. An iPad over 100 seconds since check-in at capture time is overdue. An unassigned room is distinct from a missing heartbeat. This is app-level monitoring, without battery, serial number or MDM telemetry.
- Device-manager checks older than five minutes are unknown. If device-manager is unreachable, the hub retains its previous inventory as unknown. A successful empty list clears that inventory. Room controller endpoints reuse tablet observations, becoming unknown after two minutes without a reading. Idle rooms can have unknown endpoints. Only an explicit diagnostic action invokes additional device checks. A TV and its room control can count as two endpoints.
- A monitoring-only report contains room labels, activity flags, pending request counts, app check-in times, operational device IDs, types, platforms, control labels, health timestamps and optional backup and restore status. Keep personal details out of room labels. Guest identities, media titles, credentials, network addresses, pairing data and request text are excluded. Only the latest inventory is retained. The account audit trail and control records are stored separately.
- Report limits per property are 5,000 rooms, 15,000 managed devices and 35,000 room controls, subject to the 8 MiB cap. Reports must be newer than the previous capture and within two minutes behind or 30 seconds ahead of hub time. Repeated errors appear in the property backend log. A dashboard refresh failure hides potentially stale results and offers a retry.

### Backups outside the hotels

The hub can keep encrypted copies of every hotel's backup in your own S3 bucket, and lists hotels without a recent one. See [the `aurora` command](AURORA_COMMAND.md#turn-on-copies-outside-the-hotels).

### Backup and restore coverage

Choose a brand, then select a **Backup & restore** count to see matching hotels. Selecting a count clears text search and resets pagination. Select it again to remove the filter. Open a property for the latest backup time, deadline, test result and suggested action. Counts use the latest heartbeat of reporting hotels only. Offline and revoked properties retain historical details and never count as verified.

| Status | Meaning |
| --- | --- |
| Backup or restore alert | The last backup failed, a deadline passed, the latest archive is missing or its restore test failed. Review the property backup history. |
| No visibility | Reporting is absent or stale, backups are disabled, or current archive evidence is incomplete. Check the appliance health timer and reporter. |
| Awaiting verification | The first backup is pending or the latest archive has no valid completed restore test yet. A queued or running test stays here. |
| Restore verified | The latest successful backup matches the available archive in local history, its restore test succeeded at or after backup completion and no alert is active. |

The hub evaluates deadlines at capture time. Health samples older than 15 minutes or more than one minute in the future lose credit. A reported alert or an explicit lack of visibility flags the hotel for attention. An older reporter without this field appears under **No visibility** without creating a new attention flag.

Deploy the hub first with migration `20261214163000_fleet_recovery`, then update the console and hotel backends. Preserve the `x-fleet-recovery: 1` response header on successful report requests. A restarted reporter sends its initial inventory in the previous format. Once the hub advertises support, the next report includes recovery health even when remote controls are disabled. A missing header keeps the older format.

The hotel reads `/run/casting-backup-status/status.json` and adjacent `history.json` from its read-only status mount. The optional `CASTING_BACKUP_STATUS_PATH` overrides the status file path. Only recovery flags, state and timestamps travel with the inventory. Backup files, paths, local staff identities, verification messages and job IDs stay at the hotel. Running a backup or testing a restore still requires the authorised property workflow.

### Open alerts

Open a hotel to see the alerts its Service monitor has open: severity, title, start time and whether someone acknowledged them. An open critical alert marks the hotel **Needs attention**. Details, staff names and notes stay at the hotel. No migration is needed. Deploy the hub first. It answers reports with `x-fleet-alerts: 1`, and hotels include up to 200 alerts from their next report.

For integration tests, use fresh migrated loopback databases named `fleet_recovery_test` and `fleet_brand_test`. Set `FLEET_RECOVERY_TEST_URL` and `FLEET_BRAND_TEST_URL` to their respective PostgreSQL URLs before running `npm test` in `backend`. Without these options the PostgreSQL cases are skipped.

## Enable remote operations at a hotel

1. Upgrade the hub and the hotel backend, apply the `20261213103000_fleet_control` migration to each database and install the matching CMS and TV client builds. Keep hotel and hub databases separate. The hotel starts in monitoring-only mode.
2. After verifying the hotel ID, room assignments and device inventory, set `FLEET_REMOTE_ENABLED=1` in that hotel's backend environment alongside the three reporting variables. Recreate the property backend through the normal deployment process. Allow outbound HTTPS to the hub. The reporting key is a privileged credential. Protect it and rotate it if exposed.
3. Open **Fleet → Hotels → hotel → Devices**. Choose **Diagnose** first. This returns check counts and categories without raw adapter responses. A completed diagnostic can still report failed checks. For an approved maintenance window, confirm the hotel, room and device ID before choosing **Restart**. It can interrupt the guest. Android TV needs a configured ADB adapter. Only compatible Chromecast firmware accepts the Cast restart request. The hotel verifies the device ID, room and adapter again. A successful restart request means the adapter accepted it. Use diagnostics and a subsequent heartbeat to verify recovery. Room automation endpoints, iPad operating systems and TVs without a restart adapter have no restart action here.
4. Review **Action history** for the last 50 requests per hotel, including operator, target, times and result. The hub stores accepted requests in `FleetTask` and records authenticated writes and their HTTP status in the account audit log. The property writes a local receipt before execution. Protect both databases and backups. The opt-in inventory includes multicast groups, ports and guide metadata for administrators. Control records also include operator names and change payloads. Define retention and archival appropriate to the site.
5. Allow one open request per hotel. The appliance polls every 5–7 seconds. A queued request expires after 90 seconds. The hub rechecks the initiating administrator at pickup. After pickup, the result window is two minutes. A lost acknowledgement can leave the result **unconfirmed**. Inspect local history and the current device before manually retrying. The hub does not redeliver a claimed restart. Rotating or revoking the key cancels pending work but cannot undo a command already collected. Set the opt-in flag back to `0` to stop polling. This leaves published content and settings in place.

## Open a hotel's controller from the hub

**Hotels → hotel → Open controller** opens that hotel's own console in a new tab, through the hub. Everything works as at the hotel: networks, sign-in pages, casting, TV and security. So does adding [expected TVs and iPads](DEVICE_SETUP.md). A yellow bar names the hotel you are in.

1. Set `FLEET_REMOTE_ENABLED=1` and `FLEET_CONSOLE_ENABLED=1` in the hotel's backend environment. Both are off by default.
2. Upgrade the hub and the hotel to the same version. The pages come from the hub and the answers from the hotel.
3. No port opens at the hotel. Its backend asks the hub for work over HTTPS, as it does for reports.

Only administrators and IT technicians can open it, and only for hotels they can see. The hotel applies its own permissions and writes each change to its audit log under the person's hub name. The hub logs it too.

These never cross, and both sides refuse them: staff accounts, passwords and sign-ins, hub settings, and what guests' phones and TVs send. A session ends after 10 minutes without use or after 8 hours. The hub keeps sessions in memory, so restarting it ends them.

Limits: the first page takes a few seconds and later ones feel local. The live preview of a sign-in page stays empty, because that page is only on the hotel's network. If a network change cuts the hotel off, it undoes itself after two minutes.

### A hotel's command line from the hub

Hub administrators can open a hotel's [root shell](CONSOLE.md#system-shell) without going there. Press the terminal icon in the top bar and choose the hotel, or press **Command line** on the hotel's page.

1. Once at each hotel, run `aurora hub-shell on` on its device. It is off by default, and goes off again when the gateway joins a hub.
2. Set up an authenticator app or a passkey for your hub account. The hub asks for one of them for each visit, and again after 30 minutes without typing. An account that allows only passkeys can't use a code. A passkey works only on the web address it was made on.

- It is full root access and nothing can be undone. Run `aurora hub-shell off` at hotels that don't need it.
- The shell keeps running while you minimise the window or lose the connection. Open it again within four hours to find it as you left it.
- The audit logs of the hub and the hotel show who opened it, never what was typed.
- **End sessions** on the hotel's page cuts the connection at once.

Limits: when a program prints more than 1 MB between two looks, the screen skips lines. Tried with a practice hotel on one computer, not over a slow line. The passkey was tried with one made by a program, not with a real phone or security key.

### The hub's own command line

Hub administrators can also open a root shell on the server that runs the hub. **Whoever gets in there controls every hotel.** So it is off, and nothing in the hub can turn it on. Leave it off if your team can reach the server with SSH.

To turn it on, run this on the hub's server, which needs systemd and Python 3:

```bash
sudo sh deployment/hub-shell/install.sh
```

Then start the hub with the extra file added to your usual ones:

```bash
docker compose --env-file /secure/fleet.env -f docker-compose.fleet.yml -f docker-compose.fleet-shell.yml up -d
```

Press the terminal icon and choose **This hub's own server**. The hub asks for a code or a passkey, as for a hotel, and again after 30 minutes without typing. The audit log shows who opened it, never what was typed.

To remove it, start the hub without that file, then run `sudo sh deployment/hub-shell/install.sh remove`. Commands started with `nohup` keep running.

Limits: it doesn't work with rootless Docker or remapped users, because only root may open the service. Tried with a practice server in a container, not with a real hub server.

## Publish a lineup and sync iPads

- Under **IPTV & radio** at a selected hotel, add, edit, hide or remove TV and radio entries. Choose a unique channel number, fill in the multicast source and optional independent backup, and select **Publish to guest lineup** when ready. An example primary is `udp://239.10.1.5:5000` with backup `rtp://239.10.2.5:5000`. Use the actual per-service IPv4 multicast outputs supplied by the headend operator. A compatible IKUSI or iTraix installation must supply that output on the TV network. This workflow does not configure proprietary headend equipment or demultiplex a multi-program transport stream.
- **TV and IPTV → TV and radio channels** on the hotel CMS also provides M3U import, XMLTV upload, probe and playback diagnostics. Match the guide ID with the XMLTV channel. In **Guest content → TV home**, publish a class with native LG playback, Live TV and Cast tiles. The Cast shortcut follows the published class. The TV remote can reach it with left or right on the lineup, or up from the first channel. Playback depends on the tuner and multicast routing.
- Under **iPad features**, enable or disable Live TV, Radio and the Cast shortcut for that property. Enrolled room iPads refresh from their own hotel appliance, which keeps the last applied settings if the hub goes offline. Guest information and pairing codes stay local. These flags govern the tablet Watch page. Removing a shortcut does not revoke an existing receiver session or change TV class visibility.
- Map the correct media player in each room's `ROOM_CONTROL_MAP`. Where a controller accepts channel numbers as media IDs, an example entry is `{"201":{"tv":"media_player.room201","tuneByNumber":true,"channels":{"5":"ABC"}}}`. Explicit mappings take precedence. Numeric tuning is off by default. Only active channels allowed by the hotel's tablet policy can be dispatched. Devices with other input requirements need individual mappings. The tablet does not play multicast streams directly.
- A local save changes the version. Refresh before retrying a stale edit. Check the next heartbeat for locally imported changes. Plan both the additional polling load and inventory size when enabling large groups of hotels.

## Bulk publish

Upgrade the hub API and console first, then the reporters, property APIs and TV clients. Include migration `20261213120000_bulk_publish` and generate the matching Prisma client for both the hub and each property. An older hub rejects reports containing the new room assignments. Keep each property on its own database. Only enrolled, recently reporting properties with `FLEET_REMOTE_ENABLED=1` and publishing support can receive a batch.

1. Sign in as a fleet administrator and open **Fleet → Bulk publish**. Select reporting hotels across search results and pages. Each hotel starts with all active rooms. Choose **Choose rooms** to narrow a property and apply that selection. The preview freezes this list. Rooms added afterwards will not inherit the publication. A batch accepts up to 250 hotels and 50,000 rooms, subject to request and infrastructure limits. Split larger launches into waves and start with a few rooms.
2. Name the publication. For each section choose **Keep current**, **Publish** or **Use hotel defaults**. The last option removes just that room override. Overrides remain in effect across stays.
   - **IPTV lineup** selects active channel numbers. Browse the first selected hotel's catalog or enter a list. Check each hotel's station names and TV or radio types in preview. A missing or hidden station blocks the preview. Identical numbers may mean different things across hotels. Each property continues to use its own channel records, stream sources and guide. Later local edits to an included station can change the guest experience. Deleting and recreating a station requires republishing its lineup.
   - **TV landing page** changes welcome copy, tile colour and shape, typeface, clock, weather visibility and artwork choice on a published TV class. The layout preview is illustrative. The TV keeps its own branding, navigation and playback capabilities. Weather requires a local feed.
   - **iPad settings** controls Live TV, Radio and Cast shortcuts on enrolled tablets. Tablet channel commands also respect the room lineup. Room filtering in TV and guide URLs is a presentation setting. Keep network and playback permissions in place. Older clients omitting the room still use the hotel catalog.
3. Choose **Preview changes**, expand room assignments and check totals. The creating administrator can confirm once within ten minutes. The hub checks the frozen assignments and channel versions again and queues all targets together. A busy hotel blocks submission. Once queued, each appliance independently rechecks the changes and applies its rooms in a single database transaction. A successful result confirms appliance persistence. Guest screens refresh from the appliance, and physical display or playback still needs separate verification.
4. Open **Publication history** to see the actor, time, content, targets and per-hotel outcomes. The **Audit log** records signed-in preview, submission and rollback requests with their HTTP status. Each hotel also records its task. An expired or cancelled request did not reach execution. For an unconfirmed outcome inspect the hotel before taking further action. A batch can succeed at some hotels and fail at others.
5. Open the original publication and select completed hotels. Choose **Preview rollback**, review the previous assignments, then **Confirm rollback**. The selected properties restore all targeted rooms in that publication. The server refuses to overwrite a newer room revision, even if the settings look identical again. A rollback restores prior overrides or inheritance of current hotel defaults. It does not undo independent changes to the channel catalog, local artwork or TV classes. Keep publication, task and room edition records together in database backups.

### Send to a few hotels first

Choose **A few hotels first** in the preview and tick up to all but one hotel. The others wait. You can send the rest once every first hotel has:

- confirmed the change at least 10 minutes ago
- reported within the last three minutes, with a health score
- dropped no more than 5 health points since sending
- raised no new incident, and has not been rolled back

The page names the hotel and reason while it waits. Sending the rest is always a staff decision. Apply migration `20261223090000_staged_publish` to the hub first.

## System updates

**Operations → System updates** installs a new release of the appliance system. Administrators only.

1. Publish the signed `.raucb` file at an `https` address, with its signature beside it (`.mldsa` added to the name). Sign it as in [the A/B guide](../os-image/ab/README.md#2-sign-and-verify). The hub stores only the address.
2. Choose **Add release**, enter the version and address, and pick the hotels that go first.
3. The rest follow by themselves once every first hotel has run it for the time you chose, reports, and has a good health score. Or choose **Open to all**.

What a hotel does with it:

| Step | What happens |
|---|---|
| Download | At once, at low priority. It goes on where it stopped when the line drops |
| Backup | A new backup first, because a release may change the database |
| Install | On the half of the disk that isn't running, after both signatures and the version are checked |
| Restart | Between 02:00 and 05:00 by the hotel's own clock, or with **Restart now** on the hotel's **Ports, light and console** page |
| Check | The new system has to pass its health checks. If not, the device goes back to the one before |

A release stops by itself when one of the first hotels goes back, or three hotels once it is open to all. A stopped release is taken back at hotels that have not restarted yet, and can't be started again. A hotel never tries a release a second time after going back.

These hotels need a visit: one that runs from a single system disk (the USB image), and one with [a spare device](SITE_CONTINUITY.md#a-spare-device), where both must be updated in order.

The hotel needs `FLEET_REMOTE_ENABLED=1`. Migrate the hub first (`20261231100000_releases`), then update the hub, then the hotels. The first update to a system with this service is still by hand.

Tested under a real systemd with its sandbox, a real signature and an `https` download (`bash os-image/tests/update/run.sh`). RAUC and the disk were stand-ins there. Not tested: a whole release sent from a hub to a real appliance.

## Publish guest Wi-Fi

Upgrade the fleet API and console before upgrading property reporters. Use the existing bulk publication schema. A property with remote operations enabled now reports its portal settings, artwork identifiers, plan definitions and Wi-Fi revision. Keep private information out of guest-facing text. Guest credentials, access codes and sessions remain at the property.

1. As a fleet administrator open **Guest Wi-Fi** at `/fleet#wifi`. Choose up to 250 reporting hotels. Every change applies hotel-wide. Start with one test hotel and publish larger deployments in waves.
2. Name the publication. Select a palette or adjust individual settings. Unchanged fields, hotel names and network names remain local. A fleet upload is stored on the hub and delivered to the selected hotels. Local-only artwork stays at its hotel and may be absent from the central preview. Use **Keep local** to drop an image change or **Remove image** to clear the assignment.
3. Optionally add up to 24 plans. Names match after trimming and ignoring case. A match updates and activates that plan, keeping its ID. Other names create new plans. A free plan replaces the prior free assignment. A room plan sets the local room sign-in plan. Enable the matching method if it was off. Code plans still require codes issued at the property. Remove from draft drops the proposed change only.
4. Select **Preview changes** and check the exact differences for each property. **Compare guest screens** shows scaled samples. Try each sign-in option and the connected screen. Only the creator can confirm the preview, once, within ten minutes. Recreate the preview after a conflict. An applied result confirms the database change at that hotel. Check real sign-in, network access and rate limits separately.
5. **Guest Wi-Fi → Publication history** shows the operator, settings and individual hotel results. **Audit log** records authenticated write requests and HTTP status. A partial deployment may be rolled back for selected successful hotels. Choose the original publication, **Preview rollback**, then **Confirm rollback**. The appliance checks the stored receipt and current Wi-Fi settings before restoring its prior state. If a newly created plan has a linked access code or session, rollback leaves the configuration intact. Publish a replacement instead of deleting guest records.

## Hotels on the globe

The hub's first page shows each hotel at its real place, with real day and night, its local time and its weather. The place comes with the hotel's report, rounded to about a kilometre. Set it at the hotel under **System → Location, time and weather**: find a town by name, type the numbers, or use the computer's own location (secure pages only). A hotel without a place is counted under the globe and stays in every list. **By health** shows the same hotels as towers. [3D views](CONSOLE.md#3d-views) can be switched off.

## What is wrong across hotels

The hub's first page lists causes, not alerts. Each hotel [traces its own faults to their causes](CONSOLE.md#overview) and sends the result with its report. The hub joins them:

- The same cause at several hotels is one row, such as one firmware version that fails at six hotels. Open the row to see which hotels.
- Hotels that went silent come first. When every hotel went silent together, the hub's own connection is the first suspect.
- **Every hotel now** shows one tile for each hotel, grouped by region, the worst first. It shows up to 1,000 hotels.

A hotel sends at most 20 causes: the title, the first step, how sure it is and since when. It sends no address, guest name, room list or reason. Hotels on an older version send no causes, and the page says how many. Update the hub before the hotels.

Press `/` or ⌘K to find a hotel by name, place or brand, or to open a page.

## Gateways and the assistant

Open **Gateways** (`/fleet#gateways`). Administrators and technicians see it for the hotels they may open. Viewers and site staff don't.

For every hotel it shows the status light, ports, internet history and what is probably wrong, with the reason and the checks to do. Faults with a known cause point to it, such as no internet because the cable is out. It also looks across hotels:

- Several hotels in one region without internet: a provider or power fault is likely
- Every hotel silent at once: check the hub's own connection first
- A fault only on hotels with one version: pause that update

These rules run on the hub and need no outside service. A hotel without readings shows **No readings**, never healthy.

### Ask Claude

This is off until you add a key. It sends readings to Anthropic, an outside company, so agree on that first.

1. Create a key in the [Claude Console](https://platform.claude.com/) and set a monthly spending limit there.
2. Put `FLEET_ASSISTANT_KEY` in the hub's environment and recreate the fleet API.

It uses Claude Opus 5.6, which costs $4 per million tokens in and $20 out (December 2026). Anthropic keeps requests for this model for 30 days, and an account set to keep nothing can't use it. If Claude's safety check stops a question, another Claude model may answer it.

- **What is sent:** the question, and for up to 30 hotels the port states, traffic, speeds, temperatures, version and faults. Hotels become `hotel-1` and regions `region-1`. Hotel names, their short forms, network addresses and email addresses typed into a question are replaced too. Nicknames and other names are not recognised, so don't type guest or staff names.
- **What comes back:** likely causes. A cause is shown only if it points to a real finding, and the checks come from our own list. It is advice and can't change anything.
- **Limits:** 10 questions an hour for each person and 200 a day for the hub. The audit log keeps who asked and about which hotel, not the question.

Update the hub before the hotels. Hotels send the readings only after the hub asks for them.

## Verify before deployment

See the [local benchmark](FLEET_LOAD.md) for reproduction steps and results from 2,000 hotels.

Run `npm run prisma:generate`, `npm run build` and `npm test` in the backend, then build the CMS with `FLEET_CONSOLE=1` and the intended internal `BACKEND_URL`. For an isolated test the hub can run as `node dist/fleet/server.js` with its own migrated database, and the reporter accepts HTTP only to 127.0.0.1.

Exercise different hotels with identical room labels, delayed reports, revoked credentials, device-manager loss and restoration, and a disabled console account. Measure sustained report traffic, database growth, restoration and failover on the intended infrastructure. Local synthetic load results are not production capacity guarantees.

## Site access

Use the administrator-only [Site access](http://localhost:3080/fleet#access) tab for license expiry, remote renewal, first-month activation and time-limited support grants. IT technicians can also see scoped site users and audit activity and may receive explicit site HTTPS grants. Viewers cannot receive VPN grants. See [Site continuity and engineer access](SITE_CONTINUITY.md) for the enforcement boundary, trust keys, private relay installation and failover drill.

For recovered sites, filter **Awaiting acknowledgement** and check the last report. **Resend license** preserves the current term. Use **Restore for one year** after expiry. Engineers can view their own device templates and revoke their own grants under [My VPN](http://localhost:3080/fleet#vpn).

## Security review

See [two-person administrator changes](APPLIANCE_SECURITY.md#fleet-administrator-approval), [automatic support suspension](SECURITY_REVIEW.md#automatic-support-suspension) and [audit export](SECURITY_REVIEW.md#audit-export).

**Threats, 24 hours** adds up what each hotel's traffic inspection found and blocked. Until 2026-12-26 the hub kept one five-minute reading in twelve, so older charts show too few. The monthly report leaves threats out for that reason.

[Security](http://localhost:3080/fleet#security) lists reported access anomalies and missing measurements for the signed-in administrator or technician. [Security review and local incident triage](SECURITY_REVIEW.md) covers thresholds, optional local model setup and the boundary between advice and automatic service recovery.

### Reviewing a hotel transfer

Use **Fleet → Organisation** to select hotels and a destination, or edit a branch. **Preview access** shows the number of affected hotels and temporary engineer grants that will end. It counts gains and losses per viewer and technician. **Kept** highlights direct site assignments that remain effective, including site staff. Inactive accounts are included. Global administrators and unchanged inherited access are outside the list. Review direct assignments, local staff rights and reporting recipients separately with the new operator.

1. Deploy the migration `20270103100000_transfer_boundary` and regenerate the Prisma client with the updated backend. Upgrade the fleet UI as well. Drain old hub processes before allowing transfers. Installing the migration does not retroactively revoke existing grants. Review prior handovers separately.
2. For managed deployments set `FLEET_TRANSFER_REVIEW=1` on every hub instance. Configure the [two designated MFA operators](APPLIANCE_SECURITY.md) using `FLEET_RECOVERY_ADMIN_ID`, `FLEET_REVIEWER_ID` and their separate authenticator secrets. Either configured ID also activates the requirement. An incomplete setup blocks placement changes under this policy. Without the flag or either ID, a single administrator can apply a transfer and older clients can still submit directly.
3. Have the reviewer select the intended change and choose **Record review**. The designated administrator independently selects the same change, checks the review ID and applies within five minutes. Only the second action moves hotels. Confirm up to 500 hotels per batch. A branch edit covers all its descendants. A change with no effective hotel placement difference needs no second approval.
4. Check `/fleet/consent/transfer` and `/fleet/access/boundary` in the audit records. The review ID links the two decisions with the affected properties and ended peer serial numbers. Check the relay again after its last lease expires, up to 60 seconds. Issue fresh grants if needed. Ensure the former operator has no access through local credentials, shared reporting keys or other channels.

For API clients send `review: "preview"` with the proposed POST to `/api/fleet/hotels/portfolio/move` or `/api/fleet/hotels/portfolio/units/:id`. Submit the returned full `fingerprint` in the `review` field with the same proposal. A reviewer receives `reviewed: true`. The hub recalculates the impact on submission. A conflict requires a fresh check. The older brand endpoint refuses changes under the two-person policy.

The database advances the hotel's access revision on a placement or reporting identity change. In the same transaction it permanently revokes active temporary support grants and records the event, even on direct legacy writes. A return to the original placement cannot restore the old grant, console visit or unused SSH or controller-reset review. Already signed reset codes retain their original validity window. For a change of ownership also rotate reporting credentials and review the site's own VPN peer, outstanding jobs, scheduled mail and data retention before giving the new operator access.

### Remote console access during a handover

A console visit is tied to the actor's role and credential version and the original property's region, group, brand, unit ancestry and enrolment key. The hub checks access for assets as well as interactive commands, at pickup for queued work and before returning a response. An account lock, role change, expired licence, loss of reporting or site opt-out can end a visit. A request already dispatched may still run. Close visits and reconcile any changes at the hotel before handing it over. Check explicit site grants and historical data before transferring a property.

The shared visibility filter constrains site staff to assigned hotels in both database reads and SQL summaries. An empty site staff assignment sees nothing. Existing route permissions still apply. For certificate-bound appliance reporting see [device identity setup](POST_QUANTUM.md#appliance-certificates-on-the-fleet-reporting-connection).

### TV privacy after checkout

When an enrolled screen owes a reset receipt, the room-state API returns a vacant screen with its reset request. It withholds the new stay, Wi-Fi details, messages, orders and other guest information and rejects guest commands from that screen. A screen that has confirmed its own reset may show guest services. Shared casting waits for every enrolled screen in the room to confirm. A subsequent checkout invalidates old receipts.

If pairing remains unavailable, check the outstanding TV resets in casting diagnostics. Reconnect the affected screen, check its room assignment and verify a current receipt. A screen should be unenrolled only after staff physically remove or sanitise it. The receipt confirms the TV application's reset cycle. It cannot prove a third-party streaming app signed out or a physical receiver revoked its previous pairing.

**TV upgrade impact.** Deploy the new TV client before enabling the backend changes. The guest welcome endpoint returns the PMS greeting only to a currently enrolled TV in the requested room on an eligible network. Other clients receive a generic greeting. Unenrolled legacy rooms can still retrieve a casting code using the existing network restrictions. Once a room has an enrolled TV, the code endpoint requires a matching TV token. An iPad receives the code through its separate authenticated room API. Do not put real guest names into shared CMS artwork, headlines or templates.

### Continuous improvement

See the [Improvement lab](IMPROVEMENT_LAB.md) for recurring guest failures, isolated virtual appliance tests and engineering review.

### Browser sessions and rollout

Apply the Fleet database migration `20270108100000_fleet_sessions` before starting the new API. Deploy the matching console and API together and drain all old API replicas. Older versions cannot enforce revocation. The change requires staff to sign in again. Never mix old and new replicas during normal operation. If reverting, invalidate issued tokens before bringing an older verifier back online.

Use a dedicated HTTPS hostname for Fleet, set `FLEET_PUBLIC_URL` to that exact origin and use the same-origin `/casting-api` proxy. Preserve Origin, Cookie and Set-Cookie. Disable HTTP caching for authenticated traffic and redact cookies and authorization headers in proxies. Keep the JWT and MFA keys consistent across replicas and separate from hotel secrets. A missing origin setting is for loopback development only. Cookies are shared across ports on one hostname. Use separate hostnames for independent installations.

After MFA the API issues a five-minute bearer JWT and a rotating Secure, HttpOnly, SameSite=Strict host cookie. The console keeps the bearer in memory. The server checks the user, credentials, privileges, factor and session on every protected staff request. Reuse of a rotated cookie revokes the session. The absolute lifetime is 12 hours including renewals. The browser uses Web Locks to serialize renewals across tabs. Use current browsers with Web Locks when opening multiple tabs. Without that API, simultaneous renewals can require a new login.

Under **Security → Active sessions**, administrators can search and end staff sessions. Other users can see and end their own sessions. Last verified shows the last sign-in or renewal. The server denies the next request after revocation, including access through the linked hotel console. Open tabs check every 30 seconds while visible and on return. Work already dispatched to a hotel may finish. Session records expire independently of audit retention. Direct hotel logins, guest devices and gateway reports keep their own authentication.

Remote console visits still use process-local routing. With multiple AWS replicas, keep the existing relay affinity requirements in mind. Shared PostgreSQL session checks do not move a live controller connection between workers.

See the [OWASP session guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html), [origin checks](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) and [token rotation guidance](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14.2).

### Checking the local Fleet rollout

Use [the active sessions page](http://localhost:3080/fleet#sessions) from the exact configured origin. On the Mac simulator installation, run `bash deployment/monitoring/check-local-fleet.sh` after two reporting cycles. This read-only check expects the local Docker Desktop context, the session migration and current reports from Perth, Sydney and the local controller. It exits unsuccessfully if any expected reporter is missing, stale or in the wrong network namespace.

When replacing the local Fleet API, also recreate the Perth and Sydney simulator **workers** with the same Compose project, files and pinned images. Both use `network_mode: service:fleet-api`. A worker can appear running but still share the removed API container's network namespace. Keep the three databases and their volumes in place. A passing API health endpoint alone gives no assurance that each property is still connected.
