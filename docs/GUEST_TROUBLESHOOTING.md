# Guest troubleshooting

Open **Rooms and devices → Guest troubleshooting** on the Controller. The room board, TV and casting checks, and service monitor also link here. In Fleet, administrators and technicians can choose **Guest experience → a hotel → Affected rooms → Diagnose** for a reporting room. This uses the existing authorised remote console. The site controller must run a version with the new route. Synthetic Fleet samples do not open remote sessions.

## How to investigate

1. Pick an affected room or enter its number. The queue ranks rooms by the number of services whose latest definitive result failed or timed out, then by recency.
2. Start with the highest-priority finding. Duplicate receiver assignments and TV cleanup holds take precedence over transient errors. Verify assignments and checkout cleanup before asking the guest to pair.
3. A fresh down reading on a matching dependency within two minutes of a failure suggests a shared cause. A count of affected rooms covers the previous two minutes. Check **Service monitor** before changing room settings. A stale reading cannot establish a cause.
4. Filter the timeline by service. A timeout means no confirmation arrived by the deadline. A successful retry is credited only after the operation has a matching positive result. A later ordinary success can clear a failure without earning a recovery.
5. If there is no evidence, ask the guest to repeat the affected step. Refresh manually or wait for the next 15-second poll. Confirm the result with the guest.

| Service | What confirmation means | Recovery boundary |
| --- | --- | --- |
| Wi-Fi | Gateway accepted the stay-linked sign-in | Reconcile the current authorised list. Never restore a revoked grant. Internet reachability still needs a separate check. |
| Casting | Discovery registration succeeded | Retry transient proxy registration within its deadline. App launch is separate and optional. |
| IPTV | A measured paired TV player reported startup | Use existing stream-start and player retries. Startup alone cannot establish ongoing video quality. |
| Room devices | A read returned the requested state | Read back the device. Never repeat a control command. |

Silent Wi-Fi and room operations can get one additional check at least 30 seconds after their first check if still pending and within the deadline. Room checks prioritise first attempts and cap batches at eight. The retry scheduler honours existing maintenance, cooldown and disable controls. The status in the page indicates whether retries are enabled. Individual operations may still be in cooldown. The existing audit log records service-level retry attempts and outcomes. Opening this page triggers no repairs.

## Privacy and coverage

The read-only endpoint `GET /api/ops/guest-care?room=201` requires `system.view`. Omit the room for the active directory and queue. The response is private and uncached. It excludes names, credentials, network addresses and stay IDs. The Controller correlates current-stay evidence with a process-local keyed digest. Anonymous sign-ins and activity without a verified stay do not appear in the room timeline. Device check-ins, TV resets and receiver assignments are room infrastructure observations and can span stays.

The in-memory window covers up to 15 minutes and 12,000 outcomes per path. The timeline shows the latest 60 events across all paths. Restarting the API clears this window. After checkout, the next successful refresh excludes prior-stay events. Fleet summary counts have a separate reporting cadence and may still include earlier activity.

## Local verification

- Run the integration suite with a disposable database. After changing the experience engine, run `os-image/tests/improvement/fault-drill.sh` on the local Debian VM fixture. Use `node deployment/appliance-local/prepare-review-test.mjs NEW_DRILL_DIRECTORY PREVIOUS_SYNTHETIC_ORIGINAL_JSON` to build test-only inputs and point `DRILL_TEST_DIR` at the new directory. Never import synthetic reviews into the operational database.
- Run `node cms/tests/guest-care.cjs` with Playwright Core available, `DISPOSABLE_CARE_TEST=1`, an empty migrated loopback database named `fleet_scope_test` in `FLEET_SCOPE_TEST_URL`, and loopback production web origins in `CARE_GUI` and `CARE_FLEET`. The test creates two rooms and expects the database to be discarded. Browser requests use a test identity, the actual Controller handler and a simulated Fleet relay.
