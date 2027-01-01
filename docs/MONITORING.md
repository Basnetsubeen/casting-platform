# Property service monitoring

Open **System → Service monitor**. Start with Failed, then Degraded. Expand a service and move the minute slider to see when the issue began. Follow the diagnostic link if your account has access. Search open incidents by text or operator, or narrow them to critical incidents. Resolved shows the latest 40 resolutions.

The property API checks every 30 seconds. Each bar records the worst observation in that minute. Empty minutes have no sample. The last hour lives in memory and resets on restart. The incident log lives in PostgreSQL and resolved incidents are pruned after 90 days. If checks are more than 90 seconds old, current readings become unverified and feed totals disappear.

Viewing requires `system.view`. Acknowledging requires `devices.control` or `config.manage`. Acknowledgment records the operator and leaves the incident open until recovery. If a fault reopens or changes severity before you click, review it again. Update the backend and CMS together and refresh old tabs. API clients sending `POST /api/ops/monitor/:id/acknowledge` must include the displayed `reopenCount` and `severity` as JSON. On HTTP 409, fetch the incident again.

## Guest journeys

On the [local service monitor](http://localhost:3000/system/monitor), expand a journey under **Guest experience**. Staff with `system.view` can see aggregate results in `GET /api/ops/monitor` under `diagnostics.journeys`. Review the time of the last check before acting. Stale reports hide journey results.

| Journey | Confirmation | Limits |
|---|---|---|
| Guest Wi-Fi | The gateway accepts the access list containing the new sign-in within two minutes. | Confirms enforcement, without testing an external website. Only the winning session per address qualifies. |
| Casting | The paired phone authorises discovery using its active session within five minutes. | When broker reporting is configured, a separate row tracks an authenticated app launch within five minutes of pairing. Guests can choose to stop after pairing. |
| IPTV | The TV or phone HLS player reports playback started within 90 seconds of the watch request. | Updated clients request a single-use measurement ID with `?measure=1`. It is bound to the address and channel and grants no access. Native tuners and older players still contribute to channel diagnostics. Player feedback is client-reported. |
| Room devices | A later controller read matches the requested light, shade position, thermostat, fan, mute or TV power state within one minute. | Uses existing room reads. A matching state cannot prove a physical change. Scenes, toggles and relative commands have no definitive target. Coverage counts readings from the last five minutes. |

The rolling window keeps up to 12,000 outcomes and retry results per path over 15 minutes, with up to 4,096 pending operations per path. Process-local identifiers are keyed digests. Restarting clears this memory. Missing, replaced or evicted measurements remain unconfirmed. The 95th percentile measures confirmed journeys only. Elapsed time includes any guest delay before discovery.

Review repeated failures when at least three failures affect 10% or more of measured outcomes. Slow confirmations require at least ten confirmations, with at least a quarter taking five seconds for Wi-Fi, ten for HLS or thirty for device readback. The alert engine requires distinct observations to open and clear an incident. Check WAN, feed and local service evidence alongside the counts. A dependency warning alone does not establish the cause. Existing fleet signals reflect degraded portal, discovery or HLS service status without exporting guest traces.

### Missing confirmations

Select **Timed out** under **Outcome** on [Guest experience](http://localhost:3080/fleet#journeys). Open a property and choose a service to see which rooms missed its deadline. Multiple observations for one room, service and outcome in a single second share one row. A timed-out operation also counts as unconfirmed. The timeout rate divides expired operations by confirmed, failed and expired operations combined. Superseded or evicted measurements that never reached the deadline stay outside that rate. Cancellation receipts remove pending measurements. Older site reports have no timeout evidence.

The local monitor warns after three timeouts affecting at least 25% of those operations. Receiver app launch uses 80% because guests may pair without choosing content. Persistent silence is assessed in 30-second intervals. A missing receipt alone does not mark a service down. **History & trends → Alerts & reports** lets administrators adjust these three defaults for each hotel's fleet alerts and recurring warnings. The fleet uses two fresh reports 30 to 180 seconds apart and waits for the configured escalation delay on silence alone. Its incident score includes the expired operations for a missing-confirmation warning. Ordinary confirmation rates still use completed outcomes only.

Update the fleet API and apply its nullable JourneyHour migration first. The hub advertises support through x-fleet-timeouts and x-fleet-checks. Updated sites omit the new fields for older hubs. Old hours are left unknown. A scheduled report shows timeout totals only for periods with complete timeout coverage.

### Automatic retries

A transient failure can trigger one extra attempt per path every 30 seconds per property API process. Operations never overlap on the same retry path. Wi-Fi reloads current sessions and revocations before pushing the list. An idle, disconnected portal consumes no retries. Casting repeats the proxy readiness check against the same session and revalidates the stay. IPTV retries the same channel startup. Room control can repeat a state read after a transport failure. It never replays a physical command.

Every five seconds the backend checks for silence. After 15 seconds it can reconcile current Wi-Fi grants if the normal worker is idle, or request up to eight matching room state reads with three-second limits. They share the same per-path cooldown as transient errors. Session replacement, blocking and fixed-device address precedence cannot credit the wrong sign-in.

When the backend allows recovery, the pairing page can make three further discovery checks with backoff after the two fast retries. It never repeats pairing. The TV can refresh its startup ticket once after five seconds without playable data. A channel change cancels a pending receipt when the player can reach the API. A phone with playback controls does not receive the speculative refresh. Client retries take their permission at pairing or ticket issuance. Service retry counts and the audit log cover backend attempts. Successful player and discovery retries count as guest recoveries when the original operation is confirmed.

On appliances the watchdog must be fresh and active. Local development can retry without a watchdog. Set `GUEST_RETRY_DISABLED=1` on the backend to disable these extra attempts. Normal reconciliation and existing failover continue independently. The **Recovery log** shows recent retry outcomes separately from appliance recovery. Audit entries use `aurora-monitor`, method `AUTO` and route `guest-retry/<path>`. An accepted retry confirms a service response. Check the journey separately for guest confirmation.

## Fleet guest experience

Open [Fleet → Guest experience](http://localhost:3080/fleet#journeys) to compare hotels in your assigned scope. Search by name, region, brand or hotel ID. Use **Source** to separate simulated hotels from live reports. Choose a service to compare like journeys. Receiver app launch is a separate optional measurement. The confirmation rate divides confirmations by confirmations plus failures. Pending and unconfirmed operations are shown separately. Counts measure operations, so one guest can contribute more than once.

Select a hotel to see service latency, retry results and the latest 250 issue and recovery observations from the 15-minute window. Search for a room or filter by **Auto-recovered**. A successful service retry counts as a recovered journey only once the same operation is confirmed. A slow confirmation can also be a recovery. **Devices** opens the hotel's device inventory filtered to the verified room. Events without an active, verified room stay at hotel level. The report excludes guest names, addresses, session keys and diagnostic text.

The dashboard refreshes every 30 seconds. The property sends its latest sample on the regular fleet heartbeat after the hub advertises support. Set `FLEET_SHARE_JOURNEYS=0` on the property backend to opt out. Samples older than 90 seconds at ingestion are omitted. Missing, revoked or expired reports (over three minutes old) have no current results. Only the latest report is retained for this live view. Use the property recovery log for audit history.

Authenticated fleet readers can use `GET /api/fleet/journeys` with `q`, `source`, `service`, `filter` and `page` (25 hotels per page) and `GET /api/fleet/journeys/:id` for room evidence. Both enforce the reader's current hotel grants.

### History and trends

In [Fleet → Guest experience → History & trends](http://localhost:3080/fleet#history), choose 24 hours, 7 days or 30 days. Compare each hotel's confirmation rate with the preceding period. A change of −2 pp means two percentage points lower. Each rate uses the total number of confirmations divided by all confirmed and failed outcomes across the period. Small samples and missing hours can skew comparisons. A dash means there were no completed outcomes. The current hour is partial. Daily bars group 24 consecutive UTC hours ending at the next hour boundary. Select a bar to inspect counts or a recurring issue to compare that service across hotels.

The hub stores independent hourly counters by hotel, source, service and process run for 61 days, with bounded cleanup during automation cycles. The history table contains no room numbers, user IDs, trace IDs or free text. Repeated heartbeats update counters in place. Properties send the current and previous hour after negotiating `x-fleet-history` with the hub. Older properties still support live monitoring. The same `FLEET_SHARE_JOURNEYS=0` setting stops new reports. No counters are reconstructed from old rolling windows. Long disconnections or a restart before the next heartbeat can leave gaps. Rotating or revoking a site key clears live status. Revoked hotels are hidden from history.

The authenticated `GET /api/fleet/guest-history` endpoint accepts `q`, `range` (24h, 7d, 30d), `source`, `service`, `alerts` (all or open) and `page`. It returns up to 20 hotel and source combinations in the caller's current scope. Alerts sort first. Live and simulated data stay separate.

### Guest performance alerts

By default, an hour is flagged for a service when at least three failures account for 5% or more of completed journeys, or at least 25% of ten or more confirmations are slow. Two or more distinct hours with the same warning in the selected period indicate recurrence. Slow thresholds are five seconds for Wi-Fi, ten for IPTV and thirty for room controls.

With fleet and hotel automation enabled, two consecutive rolling 15-minute reports 30 to 180 seconds apart must show the same warning to open an incident. A third rule detects three or more failures and a confirmation rate at least two percentage points below the previous 24 full hours, using at least 100 prior completions from the same hotel, service and source. Incidents are deduplicated by hotel and service. The displayed score is the rounded confirmation rate at opening. The general forecast opening score applies only to predictions.

Review open alerts in **History & trends**. Administrators can acknowledge them in **Automation**. By default, the fleet urgency score and delay govern escalation. Delivery follows fleet email settings, which default to off. Simulation email is suppressed. Guest alerts never request a device restart. By default, recovery requires two fresh, healthy readings 30 to 180 seconds apart, each with at least ten confirmations, under 5% failures and no timed-out outcomes. Older reporters must have no unconfirmed outcomes. The automation audit records opening, escalation, acknowledgement and closure.

### Missing hotel reports

Open [Fleet → Automation → Reporting gaps](http://localhost:3080/fleet#automation) to find enrolled hotels that stopped reporting. Check site power, WAN connectivity and the reporting service. A gap means service status is unknown. The hub never requests repairs based on silence alone.

The dashboard marks a hotel offline after three minutes. By default, the hub opens one alert after five minutes since the last accepted report, even with no guest activity. Check cadence is 15 seconds. The hub allows 90 seconds for reporters to reconnect after hub startup. A newly enrolled hotel must report at least once. Rotating or revoking a key ends any open reporting incident as an enrollment change.

Select **Hotel alert settings** in Reporting gaps or open **History & trends → Alerts & reports**. Under **Thresholds**, choose 3–1,440 minutes or 0 to disable these alerts. Both fleet automation and hotel alerts must be enabled to open or escalate an incident. Select the **Hotel reporting team** under **Routing** to override primary hotel recipients. The escalation delay starts when the incident opens. Acknowledgement stops escalation. Recovery requires two distinct reports received 30–180 seconds apart. A single report pauses delivery while recovery is being confirmed.

### Hotel thresholds, staff routing and scheduled reports

In [Fleet → Guest experience → History & trends](http://localhost:3080/fleet#history), choose **Alerts & reports** to find an enrolled hotel, or **Alert settings** on its history card. Fleet administrators can edit one property at a time. The revision number protects against overwriting another administrator's changes. Reload discards local edits. Saving cancels pending hotel deliveries. Messages already handed to a mail server cannot be recalled.

- **Thresholds** lets you set minimum sample counts, failure and slow percentages, and the drop against the prior 24 complete hours. The hotel thresholds also classify recurring hours when reading history. The chart colours remain common comparison bands. Disabling guest alerts stops new alerts and escalations for that hotel. Existing incidents can still close on healthy evidence.
- **Routing** follows the fleet email policy unless you select dashboard only or hotel recipients. Hotel routing opts into opening and escalation emails independently of the default fleet recipient lists. It still requires fleet automation to be enabled. Primary recipients receive opening alerts unless a service team is specified for Wi-Fi, casting, receiver launch, IPTV or room controls. Each list accepts up to ten comma-separated addresses. An unresolved, unacknowledged warning goes to the escalation team when the delay elapses or confirmation falls to or below the urgent threshold. Leave either value blank to use the fleet setting. Acknowledge incidents in **Automation**.
- **Reports** runs independently of alert delivery. Choose daily or weekly, local time, an IANA time zone such as Australia/Sydney, a weekday for weekly summaries, and recipients. The scheduler uses the hotel's calendar, including daylight saving. Preview uses the most recent 24 or 168 complete UTC hours. Scheduled summaries compare the same window ending at the scheduled hour with its preceding period. Reports show the number of hours with measurements per service and count recorded reporting incidents overlapping the period. Missing hours may also mean no activity. Gaps are counted separately from guest failures. Simulation previews use synthetic data and simulated deliveries are suppressed.
- **Delivery** shows the most recent 12 recipient attempts or jobs. Accepted means the SMTP relay accepted the message. Check the relay for final mailbox delivery. Delivery records are retained for 31 days. Audit events include the hotel, settings revision, actor, changed fields and delivery outcomes without copying the recipient addresses.

Configure the fleet API with `FLEET_SMTP_HOST`, `FLEET_SMTP_PORT`, `FLEET_SMTP_FROM`, and authenticated relay credentials `FLEET_SMTP_USER` and `FLEET_SMTP_PASSWORD` when needed. Port 465 uses TLS. Other ports require STARTTLS. Inherited fleet digests also require `FLEET_ALERT_TO` and `FLEET_URGENT_TO`. Keep relay credentials in the server's secret configuration. Without SMTP, dashboards and previews remain available and live email cannot be delivered.

The worker checks schedules every 30 seconds. It persists the next run and queues recipients in one transaction. After downtime it advances directly to the next future slot. Failed recipients retry independently after three minutes, up to four attempts. Unsent alerts expire after one hour and reports after 24 hours. A relay acceptance followed by a crash before the database update can cause a duplicate. Alert emails include the hotel and incident reason. Report emails omit guest and room identifiers.

## Checking gateway and security evidence

Fleet gateway diagnostics suppress line results if probes are missing, duplicated, older than 15 seconds or ahead of the snapshot. Check the sampler and assigned ports before changing routing. Routing errors, no active routes and active lines over their limits have separate explanations. The simulator is labelled separately.

When local or central policy enables threat checks, a running engine with no rules, a missing update time, an update over 48 hours old or a timestamp more than a minute ahead raises a warning. Check connectivity and appliance time, then use **Security → Threat protection → Update rules now**. The timestamp measures the last refresh recorded by the appliance. It does not establish that every signature is effective.

## Reading gateway and guest service health

The property monitor, fleet and metrics share the same service states. Only the service ID and state enter the fleet service list. These checks add no probes or restart actions.

| Service | What staff should do |
|---|---|
| Gateway degraded | Check each provider in Gateway & ports. One healthy active route can keep guests online. A healthy standby may be inactive. Check the journal if route installation failed. |
| Gateway failed | Check for overdue rollback, disconnected cables or no healthy active route. Test the configured targets and actual guest internet access. An unconfirmed network edit does not suppress a failure. |
| Gateway unverified | Incomplete, duplicated or stale multi-WAN readings hold the existing incident and raise a separate coverage warning if repeated. The oldest observation can be at most 15 seconds old. Checks must precede both the gateway snapshot and receipt by the monitor. A single unmonitored WAN has only a link check. |
| Casting degraded | Review page, pairing and discovery authorisation diagnostics. At least three server errors affecting at least 10% of successful and failed requests in one stage during the current 15-minute window can degrade a responsive proxy. Refused requests such as expired codes are excluded. No receiver playback is inferred. |
| TV streaming failed | If all reported HLS streams have failed, check source availability and conversion capacity. A partial outage or working alternate raises a warning, including a backup selected at startup. An idle service reports whether it responds. Check TV and radio feeds separately for the full lineup. |

## Reading TV and radio health

Each active channel contributes to one category. These are headend observations. The streaming service separately reports what players are using.

| Dashboard | Metric status | What to check |
|---|---|---|
| Primary healthy | primary | Primary and any configured alternate are healthy. A channel with no alternate also qualifies. |
| Backup lost | standbyLost | Primary works. Repair the alternate before the next interruption. |
| Backup needed | backup | Only the alternate tested healthy. Inspect the primary. |
| No signal | down | No configured feed tested healthy. Check the headend and network. |
| Incomplete | unchecked | The probe, interface or a required signal reading is unavailable. Check coverage first. |

The console waits for two distinct failed standby observations before opening a backup-loss incident. Repeated copies of the same reading do not confirm a failure. Missing probe readings do not clear a confirmed signal outage. The signal totals describe packet availability. A source can still send packets during a picture or audio failure. The streaming service and TV player can switch feeds for the same channel. No gateway settings change.

## Optional Prometheus collection

The backend serves `GET /metrics` only with a valid `MONITOR_SCRAPE_SHA256` setting. Use a different random credential per appliance. Generate it in a private directory on the collector, outside the repository, under the account that will read it.

```sh
umask 077
token=$(openssl rand -hex 32) || exit 1
printf '%s' "$token" > hotel-east.token
printf '%s' "$token" | shasum -a 256
unset token
```

Set the backend variable to just the 64 hexadecimal characters printed by the last hash command. Keep the token file on the collector. Recreate the backend with that setting. For rotation, provision a fresh token and change the digest and collector together. Remove the setting and recreate the backend to disable export.

Provide an HTTPS route on the private management network to the backend's `/metrics` endpoint. Limit access to the collector and forward its Authorization header. Keep credentials out of URLs and logs. The example assumes a trusted certificate and an existing TLS proxy. Replace the placeholder name and path.

```yaml
rule_files:
  - /etc/prometheus/hotel.rules.yml
scrape_configs:
  - job_name: hotel-appliance
    scrape_interval: 30s
    scheme: https
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/secrets/hotel-east.token
    static_configs:
      - targets: [hotel-east.example.invalid]
```

For separate credentials use one scrape job per appliance with a unique job_name and relabel the job label to `hotel-appliance` for these rules. Keep instance labels unique. Copy [hotel.rules.yml](../deployment/monitoring/hotel.rules.yml) to the configured rule path. In a test collector confirm `up` and `casting_monitor_fresh` both read 1. A failed scrape can indicate a credential, TLS or connectivity problem. A successful scrape with stale checks points to the monitor or database. Monitor the collector separately.

Metrics include the last committed sample time, watchdog mode, service state and aggregate signal counts. The service labels come from a fixed list. No incident details, room numbers, guest information or stream addresses are exported. Scraping performs no device requests or database queries.

Run `sh verify.sh` from `deployment/monitoring` to exercise the rules locally with Docker. The rules use elapsed time independently of the console's observation counts. Configure notification routing and deduplication in your own Alertmanager before enabling paging. Installing the platform alone does not provision an external collector or send these alerts.

## Every hotel in Grafana

Hotels only connect outwards, so a collector can't read them one by one. The hub can hand over what they report instead.

1. Make a random credential for the hub the same way as above, and set its hash as `FLEET_SCRAPE_SHA256` on the hub. Restart the hub.
2. Give the collector a private HTTPS route to the hub's `/metrics`, and add a job:

```yaml
scrape_configs:
  - job_name: aurora-fleet
    scrape_interval: 30s
    scheme: https
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/secrets/aurora-hub.token
    static_configs:
      - targets: [hub.example.invalid]
```

3. In Grafana choose **Dashboards → New → Import** and load [grafana-fleet.json](../deployment/monitoring/grafana-fleet.json). Choose your Prometheus when it asks.

The dashboard shows hotels online and offline, health, services with a problem, device faults, open guest requests and overdue backup copies, by region and brand.

| Reading | Meaning |
| --- | --- |
| `aurora_hotel_up` | 1 when the hotel reported in the last three minutes |
| `aurora_hotel_health_score` | 0 to 100 |
| `aurora_hotel_devices`, `_faults`, `_rooms`, `_tablets`, `_overdue`, `_requests` | Counts from the last report |
| `aurora_hotel_service_problem` | 1 for each service that is down, degraded or not checked. The `state` label says which |
| `aurora_hotel_newest_copy_timestamp_seconds` | When the newest copy outside the hotel was made |
| `aurora_hotel_info` | The hotel's name, region and brand, to join with the rest |

When a hotel goes offline its counts stop, so old numbers never look current. Hotel names, regions and brands are in these readings. Guests, rooms and addresses are not. Requests within ten seconds share one look at the database.

## Automatic programme guides

1. In **TV and IPTV → TV and radio channels**, give each TV and radio channel the matching XMLTV guide ID.
2. An administrator with both `content.manage` and `config.manage` can save a direct HTTPS URL under **Programme guide**. For the first import, keep **Manual only**, save the feed and select **Sync now**. Check listings in Live TV. A successful import replaces the property guide.
3. Choose an interval from 15 minutes to one day and save. The scheduler checks every minute and on startup. **Manual only** pauses automatic requests and leaves listings in place. An accepted manual upload supersedes an in-flight fetch and postpones the next scheduled run by one interval.

The public URL field accepts a DNS name resolving to public IPv4 addresses on port 443. Use a credential-free path. For a private headend or a query token, supply `IPTV_XMLTV_URL` in the backend service environment and select **Use provisioned site feed**. The console only receives a marker for that source. The feed must use trusted HTTPS, respond directly without redirects and return XMLTV or gzip within 12 seconds. The download and expanded file are each limited to 8 MB. Include UTC offsets. The importer keeps up to 10,000 upcoming or current listings within seven days. Guests can browse up to 24 entries per channel over the next 12 hours.

The scheduler stores status and a time-limited work claim in PostgreSQL. Network requests run outside the publication transaction. Invalid XML, missing matches and provider updates that would remove a mapped channel's existing or currently airing coverage leave the last saved guide in place. Retries start at five minutes and double up to the shorter of the schedule interval and 160 minutes. Check the last attempt and last success after any error. The audit log records operator requests and completed scheduler attempts.

## Guest experience and channel quality

In **System → Service monitor**, expand Casting, Guest Wi-Fi or TV home. Compare page requests with pairing, sign-in, room actions, proxy authorisation, Wi-Fi status and channel lists. These are API measurements. A slow request took at least two seconds. Refusals are tracked separately from server errors. Low traffic and missing readings limit what can be inferred.

Channel quality compares the latest 15 minutes with the preceding 15. Starts and unavailable events count as attempts. Failover events are shown separately. Open **Needs review** to inspect signal checks, success rates, fallback frequency and listing expiry. Three or more failures or fallbacks affecting at least 20% of attempts warrant review. A five percentage point increase in failures also qualifies with at least ten attempts in both windows and two current failures. Signal trouble points to the headend or probe. A healthy signal with poor starts warrants checking conversion capacity, codecs and the TV network.

Aggregate request windows and bounded playback history reset on process restart. The incident history persists. Repeated polling of the same guest observation does not confirm a fault. The service monitor also checks for overdue refreshes, repeated guide failures and mapped channels with under two hours of listings left. Alerts follow the existing local incident and configured notification paths. These diagnostics do not restart equipment or change a guest's channel.

## Stream quality and automatic switching

Open **System → Service monitor → Channel quality**. Select **Needs review**, then expand a channel. Compare sample times, loss, jitter, picture and sound for both feeds. **Preferred** identifies the recommended source. Check streaming status for the source actually serving HLS. The player may still be buffering or using a different source.

Deploy the backend, TV landing app, CMS and both host services (`iptv-probe`, `iptv-hls`) together. The probe needs FFmpeg on PATH with MPEG-TS decoding and the blackdetect, freezedetect, silencedetect, showinfo and ashowinfo filters. Configure the headend interface, active channel type and a distinct backup carrying the same programme. Without a live interface or running probe, the console cannot establish media quality.

- Background scans sample for six seconds per feed, up to eight at a time. A timer starts an idle sweep every 30 seconds. Big lineups take multiple ticks. Two FFmpeg processes can inspect up to 8 MiB each from a pool of up to eight captures. The service keeps samples in memory and sends measurements to the backend. A failed decoder reports unchecked media.
- RTP loss uses sequence gaps with a 128-position reorder window. UDP loss estimates missing MPEG-TS payload packets from per-PID continuity counters. Counter wrap, bursts and reordering limit its accuracy. Jitter averages smoothed arrival variation against RTP timestamps or the first observed programme clock. Missing timing data is unavailable. At least 32 payload packets and 12 timing intervals are needed for the respective metrics.
- A sample flags at least 1% loss with three or more missing packets, jitter of at least 40 ms, a missing track, or three seconds of black, frozen or silent content. Watched pairs normally use a 3.6-second window and a 1.75-second media threshold. If decoder work takes more than 2.5 seconds after capture, the probe uses 5.1-second windows for one minute to collect more evidence per decoder start. When a late keyframe leaves too little video, the probe requests a full sample before reporting a missing picture. The decoder checks the first video and audio tracks. Radio ignores picture faults. Intentional static scenes and long quiet passages can trigger warnings. Short interruptions between samples and faults downstream of the appliance can go undetected.
- The backend checks the full lineup about every ten seconds. A suspect background result prioritises a second check of the pair within the existing worker budget, at most once per minute per source and 128 queued sources. Watched channels refresh a 12-second lease, capped at 64 pairs per backend. Every 750 ms one compact request covers all watched sources. The normal sweep continues under load. These are polling intervals, not detection guarantees.
- Media faults need two distinct observations of the same fault within seven minutes. A simultaneous blackout and silence lasting at least 3.5 continuous seconds can supply both 1.75-second intervals in a single watched sample. Separate short events never add together. Watched transport faults can also be confirmed when both non-overlapping halves and the full sample independently exceed the threshold. Repeated polling of a single reading never counts as another observation. Quality switching requires a working connection to the probe and two signal-present readings no older than 90 seconds and within 45 seconds of each other.
- A replacement needs sound, motion for TV, no suspected faults, loss below 0.5% and jitter below 25 ms when measurable. Switching for jitter requires a measured replacement jitter value. Without a verified alternative the quality monitor leaves playback alone. Complete signal loss and stalled workers retain their separate recovery paths.
- Native TVs poll a scoped channel handle every 1.5 seconds while playing. The handle expires 75 seconds after its last lineup renewal. HLS viewers share a single decision per channel. An active pair can switch on a probe update without waiting for a playlist request. Warm copy workers target one-second segments and check for progress every 125 ms. A switch requires a fresh alternate segment and preserves numbering with a discontinuity. Longer keyframes increase the stall timeout. The first segments get extra startup tolerance. Cold or converted channels can take longer to start and respect conversion capacity. An active healthy alternate stays selected until it develops a fault or the session ends. Detection, polling, keyframe spacing and player buffering add to handoff time.

On macOS, install Python 3 for the fallback multicast listener when FFmpeg already holds a UDP port. Aurora uses the native socket listener. Both bind the requested group so other channels sharing a port cannot supply the reading.

### Local verification

Install dependencies and run `npm run build` in backend, iptv-probe and iptv-hls. Use a local FFmpeg build with libx264 and AAC. From the repository root run the following checks. The integration tests use only loopback. The load harness uses synthetic packet delivery and real decoders and HLS workers. It briefly loads up to eight CPU workers.

```sh
(cd iptv-probe && npm test)
(cd iptv-hls && IPTV_LOOPBACK_TEST=1 npm test)
(cd backend && node --import tsx --test --test-concurrency=1 test/iptv-quality.integration.ts test/iptv-loopback.integration.ts)
node iptv-probe/test/quality-load.mjs
node iptv-probe/test/quality-load.mjs --realtime
```

The default workload runs two 98-feed sweeps, pacing the live TV and radio pairs and bursting background samples. The real-time workload paces all 28 feeds across two sweeps. Both inject RTP sequence gaps and timing variation, check generated media faults, and decode the two resulting playlists. The reported handoff starts at the switch request and ends when both HLS workers report the alternate. It excludes detection time and player buffering.

### Paired IPTV startup and interruption

The copy-mode HLS pair keeps a single public timeline. After media begins arriving, pending first-playlist requests share a wait of up to 2.4 seconds for complete media. Completely silent starts keep returning a retry response. A worker without a packet observer can promote a fresh backup at four seconds when two segments have appeared at least 1.5 seconds apart. The normal primary grace still applies when the observer sees traffic.

For four recent segments of consistent length up to 2.1 seconds and steady arrival, the stall detector allows the longest recent duration plus 600 ms. Irregular feeds retain a wider margin. The alternate must also have fresh, advancing media. For commissioning, log time from watch request to first playable playlist separately from mid-stream worker failover and the interruption measured at the display. These measurements cover different stages of playback.

### Aurora VM fault timing

Use a disposable, network-isolated four-port Aurora QA clone with a confirmed boot, four vCPUs, no alert webhook and the QA MAC addresses in `os-image/tests/iptv-load.py`. The scripts generate multicast on loopback with TTL zero. Stage the compiled services separately so appliance services can continue running.

After building the three packages as above, prepare a new staging directory on the host. The comparison requires the previous HLS build in `old/dist`. Omit the comparison when no baseline is available.

```sh
stage=$(mktemp -d)
mkdir "$stage/candidate"
cp -R iptv-hls/dist "$stage/candidate/hls"
cp -R iptv-probe/dist "$stage/candidate/probe"
cp os-image/tests/iptv-live-load.mjs os-image/tests/iptv-live-fixtures.sh "$stage/candidate/"
cp os-image/tests/iptv-load.py "$stage/"
printf '%s\n' '{"type":"module"}' > "$stage/package.json"
backend/node_modules/.bin/esbuild backend/dist/iptv/health.js --bundle --platform=node --format=cjs --outfile="$stage/candidate/health.cjs"
(cd "$stage/candidate" && sh iptv-live-fixtures.sh)
```

Transfer the staging directory contents into a new `/run/speed` on that clone. Run the tests separately inside the guest.

```sh
cd /run/speed
ln -s /opt/iptv-hls/node_modules node_modules
python3 iptv-load.py /run/speed/candidate/hls
cd candidate
timeout 155 node iptv-live-load.mjs
timeout 130 node iptv-live-load.mjs --compare
```

The Python test verifies media delivery through the worker API and includes sequential HTTP requests and a simultaneous cold tune. The live test drives the backend health client and probe over a private socket and forwards the decision directly to the runner. It checks normal reception, black video and silence at a nominal 35 seconds, then decodes the replacement TV and radio media. Its timestamps include sampling and decoding. The comparison sends both builds the same programme and cuts primary packets at 35 seconds. It times the first readable backup segment after the discontinuity and requires both playlists to advance again. Repeat with the same CPU and memory allocation. These measurements exclude receiver buffering, the guest proxy and hardware tuner delay.

#### Reference measurements

Aurora 1.3.3, QEMU software emulation, four virtual CPUs, 1,792 MiB RAM, three CPU load processes and the normal appliance services. Baseline HLS sources came from `37e134a`. Each row covers a single simultaneous cut. Times are milliseconds from the nominal cut to observed backup playlist media.

| CPU busy | Previous TV | Updated TV | Previous radio | Updated radio |
| --- | ---: | ---: | ---: | ---: |
| 99.1% | 3569 | 1716 | 3138 | 1718 |
| 97.8% | 3079 | 1839 | 3572 | 1848 |
| 99.4% | 2890 | 1974 | 2900 | 2000 |

The final blackout test at 99.3% busy reported the first fault at 16.86 s, accepted the switch at 16.95 s and observed replacement media at 18.09 s for TV and 18.15 s for radio. A previous run requiring another decoder pass took 24.90 s. Sample alignment and decoder scheduling affect that comparison.

Separately, the sequential HTTP test under load observed TV and radio backup media after 7.02 s and 3.74 s, compared with 6.49 s and 2.78 s on the baseline. Tuning a silent channel took 8.88 s compared with 9.29 s. These single runs include concurrent startup and sequential client work. The paired test establishes faster publication. The HTTP runs do not establish a faster end-to-end viewing experience.

## Checking the effect of a change

* **Inspection.** The service compares the running engine's reload timestamp with the one observed before a policy change. If the engine keeps reporting without acknowledging it, the service retries one live reload. A late successful report cancels the retry. Check the local Security panel for the failed rule count, missing confirmation or zero loaded rules with threat inspection enabled. Review the engine log and last approved policy before acting. The Fleet gateway report carries these findings when the server advertises support.
* **WAN.** For the managed IPv4 default route, the gateway matches each expected device to its next hop and ECMP weight. The order printed by the kernel may change. Persistent differences after link stabilisation trigger route replacement. Externally managed defaults are outside this check.
* **Casting.** New web clients complete discovery after receiving the authorised room mapping and posting it back. A checkout invalidates the old session, including any late confirmation. The result does not measure playback on the receiver.
* **IPTV.** Where frame callbacks are available, measured HLS TV starts require playback and a picture callback from the current attachment. Check a timed-out tune against the upstream feed and the device decoder. Audio-only services use the playback event. External panel, speaker and receiver tests remain separate.

### Protecting guest service during shared faults

* In **Internet lines**, three confirmed WAN drops in one minute put a recovering link on a 15-second stability check when a healthy alternative exists. The gateway keeps probing and will use the last viable path immediately. Existing carrier-loss detection and connection marking remain in place. The stability timer is local to the running gateway and resets on a WAN plan change.
* Under **Automatic actions**, casting repair checks network status, the receiver assignment, occupancy and active casting. A down or unverified gateway pauses the restart and sends the case to staff review. Restart attempts are recorded before dispatch. Automatic casting repair allows three attempts per ten minutes across the hotel and one per receiver in six hours. Closing a case does not reset these limits. Staff should resolve any common network fault and retest affected rooms.
* Automatic TV and radio removal requires a sequence of fresh readings spanning ten minutes from all configured inputs. Either source can establish five minutes of recovery. A single repeated timestamp never establishes a transition. A feed change resets the observation window. Intervals longer than 150 seconds or readings older than 90 seconds break continuity. Slow sweeps may therefore leave a channel listed for staff review. Automatic removal stops at 30% and preserves the last station of each kind.
* The controller requests the full lineup every ten seconds. A 45-second gap marks that monitor stale even if a focused feed is working. Watching a protected pair wakes faster checks, shared by viewers. A short lease puts idle systems back on the normal schedule.
