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

The console waits for two distinct failed standby observations before opening a backup-loss incident. Repeated copies of the same reading do not confirm a failure. Missing probe readings do not clear a confirmed signal outage. The monitor never retunes a room or changes a gateway port.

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
