# Property service monitoring

Open **Management → Operations → Service monitor**. Start with Failed, then Degraded. Expand a service and move the minute slider to see when the issue began. Follow the diagnostic link if your account has access. Search open incidents by text or operator, or narrow them to critical incidents. Resolved shows the latest 40 resolutions.

The property API checks every 30 seconds. Each bar records the worst observation in that minute. Empty minutes have no sample. The last hour lives in memory and resets on restart. The incident log lives in PostgreSQL and resolved incidents are pruned after 90 days. If checks are more than 90 seconds old, current readings become unverified and feed totals disappear.

Viewing requires `system.view`. Acknowledging requires `devices.control` or `config.manage`. Acknowledgment records the operator and leaves the incident open until recovery. If a fault reopens or changes severity before you click, review it again. Update the backend and CMS together and refresh old tabs. API clients sending `POST /api/ops/monitor/:id/acknowledge` must include the displayed `reopenCount` and `severity` as JSON. On HTTP 409, fetch the incident again.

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

## Automatic programme guides

1. In **Operations → IPTV and radio**, give each TV and radio channel the matching XMLTV guide ID.
2. An administrator with both `content.manage` and `config.manage` can save a direct HTTPS URL under **Programme guide**. For the first import, keep **Manual only**, save the feed and select **Sync now**. Check listings in Live TV. A successful import replaces the property guide.
3. Choose an interval from 15 minutes to one day and save. The scheduler checks every minute and on startup. **Manual only** pauses automatic requests and leaves listings in place. An accepted manual upload supersedes an in-flight fetch and postpones the next scheduled run by one interval.

The public URL field accepts a DNS name resolving to public IPv4 addresses on port 443. Use a credential-free path. For a private headend or a query token, supply `IPTV_XMLTV_URL` in the backend service environment and select **Use provisioned site feed**. The console only receives a marker for that source. The feed must use trusted HTTPS, respond directly without redirects and return XMLTV or gzip within 12 seconds. The download and expanded file are each limited to 8 MB. Include UTC offsets. The importer keeps up to 10,000 upcoming or current listings within seven days. Guests can browse up to 24 entries per channel over the next 12 hours.

The scheduler stores status and a time-limited work claim in PostgreSQL. Network requests run outside the publication transaction. Invalid XML, missing matches and provider updates that would remove a mapped channel's existing or currently airing coverage leave the last saved guide in place. Retries start at five minutes and double up to the shorter of the schedule interval and 160 minutes. Check the last attempt and last success after any error. The audit log records operator requests and completed scheduler attempts.

## Guest experience and channel quality

In **Operations → Service monitor**, expand Casting, Guest Wi-Fi or TV home. Compare page requests with pairing, sign-in, room actions, proxy authorisation, Wi-Fi status and channel lists. These are API measurements. A slow request took at least two seconds. Refusals are tracked separately from server errors. Low traffic and missing readings limit what can be inferred.

Channel quality compares the latest 15 minutes with the preceding 15. Starts and unavailable events count as attempts. Failover events are shown separately. Open **Needs review** to inspect signal checks, success rates, fallback frequency and listing expiry. Three or more failures or fallbacks affecting at least 20% of attempts warrant review. A five percentage point increase in failures also qualifies with at least ten attempts in both windows and two current failures. Signal trouble points to the headend or probe. A healthy signal with poor starts warrants checking conversion capacity, codecs and the TV network.

Aggregate request windows and bounded playback history reset on process restart. The incident history persists. Repeated polling of the same guest observation does not confirm a fault. The service monitor also checks for overdue refreshes, repeated guide failures and mapped channels with under two hours of listings left. Alerts follow the existing local incident and configured notification paths. These diagnostics do not restart equipment or change a guest's channel.

## Stream quality and automatic switching

Open **Operations → Service monitor → Channel quality**. Select **Needs review**, then expand a channel. Compare sample times, loss, jitter, picture and sound for both feeds. **Preferred** identifies the recommended source. Check streaming status for the source actually serving HLS. The player may still be buffering or using a different source.

Deploy the backend, CMS and both host services (`iptv-probe`, `iptv-hls`) together. The probe needs FFmpeg on PATH with MPEG-TS decoding and the blackdetect, freezedetect, silencedetect, showinfo and ashowinfo filters. Configure the headend interface, active channel type and a distinct backup carrying the same programme. Without a live interface or running probe, the console cannot establish media quality.

- The probe samples for six seconds per feed, up to eight at a time. A timer starts an idle sweep every 30 seconds. Big lineups take multiple ticks. Two FFmpeg processes can inspect up to 8 MiB each from a pool of up to eight captures. The service keeps samples in memory and sends measurements to the backend. A failed decoder reports unchecked media.
- RTP loss uses sequence gaps with a 128-position reorder window. UDP loss estimates missing MPEG-TS payload packets from per-PID continuity counters. Counter wrap, bursts and reordering limit its accuracy. Jitter averages smoothed arrival variation against RTP timestamps or the first observed programme clock. Missing timing data is unavailable. At least 32 payload packets and 12 timing intervals are needed for the respective metrics.
- A sample flags at least 1% loss with three or more missing packets, jitter of at least 40 ms, a missing track, or three seconds of black, frozen or silent content. The decoder checks the first video and audio tracks. Radio ignores picture faults. Intentional static scenes and long quiet passages can trigger warnings. Short interruptions between samples and faults downstream of the appliance can go undetected.
- The backend polls every ten seconds. A new suspect reading prioritises another check of both feeds within the same worker budget, rate limited to once per minute per source and 128 queued sources. Staff alerts require two distinct bad observations. Quality switching requires the same fault in two distinct samples no more than seven minutes apart, a working probe connection and two signal-present readings no older than 90 seconds and within 45 seconds of each other.
- A replacement needs sound, motion for TV, no suspected faults, loss below 0.5% and jitter below 25 ms when measurable. Switching for jitter requires a measured replacement jitter value. Without a verified alternative the quality monitor leaves playback alone. Complete signal loss and stalled workers retain their separate recovery paths.
- Native TVs receive a switch request on lineup refresh. Active HLS playlists coalesce requests across viewers. A warm pair waits for a new segment and inserts a discontinuity while keeping the public sequence and old segments. Cold or converted channels can take longer to start and respect conversion capacity. An active healthy alternate stays selected until it develops a fault or the session ends. Detection, polling, keyframe spacing and player buffering add to handoff time.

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
