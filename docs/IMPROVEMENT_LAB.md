# Fleet improvement lab

Open [Operations → Improvement lab](http://localhost:3080/fleet#improvements). Select **Awaiting review** to see passing proposals. Technicians see proposals for the hotels in their scope. Administrators can run scans, start a synthetic exercise and record a decision with a rationale. Synthetic proposals appear under Local validation and are visible only to administrators.

## From observation to proposal

Fleet scans at startup and every ten minutes. **Scan hotels** runs the same checks on demand. Eligibility requires a fresh live report (within three minutes), an active reporting key, support enabled, recovery permitted and the default recovery profile. Older controllers without profile telemetry are excluded. The scanner aggregates 24 completed UTC hours for each service and hotel. It suppresses duplicate proposals for the same service and site revision for 24 hours and while a proposal is pending.

| Evidence | Proposed setting | What to check before considering a rollout |
| --- | --- | --- |
| At least three failures across two or more hours, plus at least two recent attempts held between 15 and 30 seconds after success | `burst-wifi`, `burst-room`, `burst-cast` or `burst-iptv` shortens the cooldown after success to 15 seconds for one path | More calls can increase load. Compare upstream capacity, outages and recovery timestamps. |
| At least three timeouts across two or more hours and a current timeout | `early-wifi` or `early-room` makes a pending verification eligible after 10 seconds instead of 15 | Check normal acknowledgement delays. A one-time check can happen too early. The controller checks pending work every five seconds. |

If another live service at the same property recorded a failure or timeout in at least two of the affected hours, investigate shared connectivity or missing telemetry first. Hourly overlap is a clue. Confirm the incident timeline and rule out other causes.

With code generation disabled, the rules select candidate settings. After a passing comparison, optional local Gemma 3 4B selects a follow-up diagnostic from two relevant checks. Only categorical evidence and fixed choices reach the model. Fleet accepts a validated index and falls back to a predefined check on error. Use `AURORA_BRIEF_MODEL=desktop` for the local Docker Desktop host or `1` for loopback inference on port 11434. Leave unset to use rules alone. The model has no shell, configuration access or approval authority.

## Generated code reviews

Code generation defaults to off. A separately approved Fleet release can enable it with `AURORA_CODE_LAB=1` on Fleet API. Use matching API, console and worker builds. The existing JSON evidence records whether each job needs source generation. A settings comparison cannot satisfy a code job. The ten-minute scanner uses the same thresholds above. **Test code generation** creates six synthetic jobs for validation. **Run lab exercise** continues to queue settings comparisons.

The local worker uses Gemma 3 4B at loopback port 11434. It sends a fixed task for a service and a risk flag derived from overlapping failures or a lack of prior recovery. Jobs for the same service and change type in a batch share the higher risk flag. The model returns a single TypeScript expression within a strict grammar. It cannot choose a file or run commands. Missing inference or invalid generation fails the job.

* For a successful retry, the model writes a conditional cooldown based on response time. Only fast responses within one to four seconds qualify for a cooldown of 16 to 20 seconds. A slow dependency retains the normal delay. The patch preserves the retry failure guard and explicit operator profiles.
* For pending verification, the model writes a queue-size condition. A queue of up to one to eight items becomes eligible for verification at ten seconds. A larger queue keeps the 15-second threshold.

The worker applies a unified diff to a private copy of `backend/src/alerts/experience.ts`, type-checks that module, compiles it and applies the inverse patch. Restored source and compiled bytes must match the original. One VM runs the original build. A second runs each generated build followed by the build compiled from its reverted source. All use the default profile. Additional assertions cover a different service, explicit profiles and slow upstream responses or crowded queues. This rehearses a source rollback under a synthetic workload. Whole-appliance rollback and real hotel performance require separate testing.

For an approved local lab installation, use the prerequisites below plus an installed Gemma 3 4B model, Git and the matching backend TypeScript dependency. Run the separate worker in the foreground from the project root.

```sh
node os-image/tests/improvement/code-worker.mjs ../route-vm/buyer-wan3 --watch
```

Use `--once` for one batch of up to six proposals. Stop the worker before changing versions. Keep the original worker for settings jobs. Both workers target the local Docker Desktop Fleet project. When rolling back Fleet itself, drain pending code jobs before starting an older server that cannot distinguish them.

### Monitor the worker

When code generation is enabled, administrators can see the count of live controllers eligible for analysis, excluded simulated reports, the last completed hotel scan in this API process and the last code worker poll. A worker poll confirms queue access. Model availability and VM execution are proven by the comparison receipts. Five minutes without a poll triggers a stale indication. The counts exclude suspended, revoked and stale sources. An eligible controller can have zero failures or no completed history yet.

A host scheduler may run the code worker with `--once` every minute instead of a foreground watch. Avoid starting overlapping schedulers. Keep Docker access on the trusted operator machine. Do not give the Fleet API or either VM a Docker socket.

### Engineering decision

Review the exact patch, the inverse patch and all three receipts. Confirm the cause with independent evidence. Compare the extra calls with the upstream capacity budget. The review ID covers the generated expression, patches, hashes, plan and measurements. Fleet rejects changed source, stale evidence, an incorrect review ID, loss of site authorization or a second decision. Only an administrator can record a decision. The decision is audited and creates no merge, rollout, task or automatic rollback. Separate release approval is required even after engineering accepts the patch.

Keep a previous signed build available. Stop any separately authorized pilot if failures, timeouts or upstream load rise above baseline or isolation fails. Restore the previous application release and verify health, guest outcomes and isolation. Use the downloaded inverse patch against the exact candidate on a clean engineering branch. Verify the original source digest and repeat tests before release. Each generated patch stands alone. Combining fixes requires a new review and comparison.

## Run the lab

Use a trusted Apple Silicon Mac with Swift, codesign, Apple Virtualization, Docker Desktop, Node 24 and installed backend dependencies. Prepare the Debian ARM64 [routing fixture](LIVE_ROUTING.md) used for the [gateway tests](HA_PEAK.md). Its directory needs `kernel`, `initrd-apple` and a clean `root.ext4` with Node supporting fetch and a boot service that extracts the second virtio disk as a tar archive and runs `bash start.sh` there. Allow for two writable disk copies and two VMs with 1 GiB and two virtual CPUs each.

Use matching builds of the local backend and Fleet API, with the engineering queue migration applied. From the project root run

```sh
(cd backend && npm run build)
node os-image/tests/improvement/worker.mjs ../route-vm/buyer-wan3 --watch
```

Replace the fixture path as needed. This foreground worker polls once per minute. Stop with Ctrl-C. Restart after logout or reboot. Use `--once` to process a single batch of up to 12 pending proposals. The worker uses the local `desktop-linux` context and runs the queue CLI inside `casting-fleet-local-fleet-api-1`. Run it only as a trusted local Docker operator. Keep the checkout and fixture under operator control. A privileged operator can fabricate evidence. The digest checks version consistency and provides no independent attestation.

**Run lab exercise** queues all six synthetic profiles once per UTC day. A worker compares them on fresh, network-isolated guest disks against loopback HTTP responses with a controlled clock. Each batch reuses the same standardized tests across properties. Guest records and hotel credentials stay out of the lab. The worker removes its temporary disks and files. For a diagnostic run retaining the serial logs without modifying the queue, run

```sh
out=$(mktemp -d)
bash os-image/tests/improvement/compare.sh "$(cd ../route-vm/buyer-wan3 && pwd)" "$out"
grep '^REVIEW ' "$out"/*.log
```

## Review the evidence

The test requires a matching recovery module digest on both machines, no calls when disabled, one call for 50 concurrent attempts and one call during six successive fault samples. The retry exercise expects 12 of 24 attempts admitted at 20-second spacing on the baseline and 24 on the candidate. The early verification exercise expects the first check by 10 seconds in 0 of 24 baseline trials and 24 candidate trials with identical call volume. These measure policy behaviour. They cannot establish real guest recovery, improved service quality or suitability for a specific site.

Missing or inconsistent comparisons fail closed. A testing lease lasts five minutes. Queued and review entries expire after 24 hours from creation. If results fail, check the fixture, virtualization support, local build and Fleet version. The operator CLI has no HTTP result endpoint. Fleet audits queue transitions and decisions. Approval requires current evidence, an unchanged module and continuing site access.

**Approve evidence** records a decision only. Engineering must independently review real incident data and plan a separate controlled change. For an authorized pilot, use one `GUEST_RECOVERY_PROFILE` setting on a compatible controller. Monitor confirmed guest outcomes, timeouts and upstream load. Restore the default by removing the setting and restarting the controller through normal change control. The lab never deploys a change.

## Replay service failures on isolated appliances

Run this from the repository root with the fixture described above, local FFmpeg, the cached postgres:16 image, and Ollama serving gemma3:4b on loopback. Choose a new output directory outside the repository.

```sh
bash os-image/tests/improvement/fault-drill.sh ../route-vm/buyer-wan3 ../route-vm/guest-drill-01
```

The drill compiles a private copy of the backend. It boots three pairs of fresh offline Debian guests for observation, code comparison and service replay. It creates a temporary loopback PostgreSQL database, migrates it, then removes the database container at exit. It does not send simulated reports or decisions to the running Fleet. The ordinary scheduled worker does not run these additional experiments.

The guests execute the pairing and discovery handlers, HLS watch and playback handlers, Wi-Fi reconciler, room controls and guest experience tracker. Fastify dispatch, credentials, session storage and upstream devices are fixtures. Loopback HTTP injects first-request 503s, sustained outages and a bridge that stops answering before the usual read. The simulated player checks the playlist and segment bytes against a reference decoded by FFmpeg on the host. The simulated gateway checks the exact allowlist entry. Two hours of service time are accelerated. This measures confirmations under selected conditions, with no RF, multicast, real receiver, screen or wall-clock latency claims.

Gemma classifies observations using constrained choices. The test compares the result to the known fault and requires independent counter evidence. Only recoverable patterns can proceed. The lab exercises Fleet scanning, duplicate heartbeats, claiming and approval submission. The local model supplies a constrained timing expression. The template controls all surrounding code. These changes mitigate the observed confirmation failures. Investigate the upstream cause of actual 503s separately.

Room verification includes a slow light that changes after 12 seconds. If an early read returns a valid, mismatching state, the revised candidate allows one further read of that receipt on the normal tick. No command is repeated. The VM checks cancellation, replacement, disabled recovery, missing or unknown readings, expiration and concurrent ticks. Compare the request counts with the site's capacity before considering a pilot.

Inspect evidence.json for diagnoses, service counters, patch identities, approval state and audit events. The patch pairs are independent alternatives against the same base. Applying them together requires separate review and combined testing. lab-only.sql contains synthetic data for an empty, migrated test database only. Never import it into operational Fleet. Review records expire normally and the export does not extend eligibility. A different patch ID requires a new review. A failed command or incomplete export provides no passing evidence.

## Attach a completed service drill to localhost reviews

The operator-only CLI in `dist/fleet/import-drill.js` accepts JSON on stdin. Supply the unmodified evidence.json file as the string `raw` and a `targets` array of four objects containing `profile`, `id` and `patchId` from the original pending local exercises. Check the packet checksums and review IDs independently. The database must be the local Fleet lab. Run with `--check` first. The explicit `--attach` action locks the four matching reviews and saves the validated evidence in one transaction. Keep the operator input and database backups private.

Only the three identical retry patches and the revised room verification patch are eligible. The previous room record is expired with a supersession reason and remains visible under Superseded. The replacement uses the test timestamp. The other reviews retain their original expiry. Repeating an attachment, changing a target, attaching incomplete evidence or targeting a hotel fails the transaction. No approval or deployment occurs.

Open Operations → Improvement lab and select a row marked VM results. Compare guest confirmations across baseline, candidate and rollback, check request counts and inspect the source and inverse patches. A decision must refer to the displayed evidence digest. Approving a code proposal also requires the original patch identity, valid source and a current review. A separate release decision is required for any rollout.

For the isolated regression test, set DRILL_TEST_URL to a fresh migrated PostgreSQL database named aurora_review_test on 127.0.0.1. Set DRILL_TEST_DIR to a private directory with the CLI input as input.json and the pre-attachment pending synthetic rows as original.json. Run `node node_modules/vitest/vitest.mjs run test/drill-review.test.ts` from backend. Never use the operational Fleet database as the test database.
