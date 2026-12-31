# Bulk publishing load test

On 13 December 2026 the hub completed eight successive waves of 250 simulated hotels, 200 rooms each. Every wave published 24 TV and radio channels, a TV welcome page and an iPad policy, then rolled back. All 400,000 rooms returned to their defaults. The test checked each assignment revision and its three edition pointers after both operations. All 4,000 hotel tasks completed on both sides and the hub logged 16 confirmed actions.

| End-to-end time per wave | Median of 8 | Slowest |
| --- | ---: | ---: |
| Publish | 18.49 s | 22.93 s |
| Roll back | 19.52 s | 25.29 s |

The eight waves took about 5 min 24 s combined, excluding setup and the initial refresh before each wave. Times include preview, submission, history verification, property delivery, room checks, new inventory and completion reports and a final status read. The driver generated 93,532 idle polls, 10,324 background inventory updates and 521 dashboard reads alongside 4,000 delivery reports. The highest per-wave 95th percentiles were 64 ms for idle polls, 187 ms for background updates and 326 ms for dashboard reads. The hub peaked at 671 MiB resident memory, excluding PostgreSQL and the test driver.

## Individual 250-hotel measurements

Both single-wave runs included the same 2,000-hotel directory, status polls and dashboard reads without the extra background reporting. These are single observations.

| Metric | Baseline | Updated |
| --- | ---: | ---: |
| Hub peak resident memory | 1,449 MiB | 586 MiB |
| Publish history response | 6.98 MB | 1.23 MB |
| Rollback history response | 18.17 MB | 2.25 MB |
| Publish preview and submission | 6.39 s | 4.44 s |
| Rollback preview and submission | 8.93 s | 7.24 s |
| End-to-end publish | 15.12 s | 12.46 s |
| End-to-end rollback | 15.81 s | 17.41 s |

The single rollback took longer overall. Delivery and verification rose from 5.72 s to 8.89 s despite faster central preparation. Local frontends were being rebuilt during the updated run. More repetitions under controlled conditions are needed to measure consistent latency improvements. Clients offering gzip get compressed large manifests. The dashboard reuses the reviewed plan after confirmation. The benchmark still downloads and compares history.

## Reproduce

Use an isolated checkout with dependencies installed, a local Docker Unix socket and a cached postgres:16 image. From `backend` run the following commands.

```sh
npm run prisma:generate
npm run build
node scripts/fleet-load.mjs 1
node scripts/fleet-load.mjs 8
```

The script starts an auto-removed PostgreSQL container on an ephemeral loopback port, applies migrations to fresh databases, creates temporary credentials and launches a separate Fastify process with the fleet routes, authentication and audit hooks. The final JSON record has phase `verified` on success. The recorded environment used Node 22.22.3, Apple Silicon, Docker Desktop with 8 virtual CPUs and about 3.8 GiB of VM memory, and an emulated amd64 PostgreSQL 16 image.

The test uses HTTP and the real property executor with 12 independent database workers. Each worker uses disjoint hotel-prefixed room numbers. A first fixture sharing one database across concurrent property writers produced PostgreSQL 40001 serialization conflicts. Keep one database per property in production. Separate two-hotel integration tests used identical room numbers, distinct sources, stale changes and previous custom overrides.

Keep each wave within 250 hotels and 50,000 rooms. Review outcomes before sending the next wave. The driver accelerates collection of queued jobs. Validate WAN delays, actual polling intervals, TLS, device playback, concurrent large submissions, long-term storage growth and outages on the intended infrastructure before setting service targets.

## Guest Wi-Fi load test

On 13 December 2026 the local hub completed three successive Wi-Fi publish and rollback cycles across the same 250 simulated hotels and 50,000 rooms. All 1,500 deliveries completed. Each operation was hotel-wide. The driver checked all 200 room IDs, numbers, activity flags and modification times at each property after each operation. No room overrides were created.

### Results

| Measurement | Baseline | Updated |
| --- | ---: | ---: |
| Publish, median of three | 16.994 s | 14.371 s |
| Rollback, median of three | 14.999 s | 14.069 s |
| First publish with artwork | 18.721 s | 17.019 s |
| Slowest rollback | 15.252 s | 14.699 s |
| Wi-Fi history list, highest cycle p95 | 483 ms | 34 ms |
| Latest 200 audit records, highest cycle p95 | 60 ms | 38 ms |
| Per-hotel action history, highest cycle p95 | 23 ms | 24 ms |
| First publish task responses across 250 hotels | 167.04 MB | 167.04 MB |
| Repeat publish task responses with unchanged artwork | 167.04 MB | 3.01 MB |
| Peak hub resident memory | 325 MiB | 269 MiB |

The baseline used the backend from `4d7fe12` with the Wi-Fi workload added. Each run started with a fresh PostgreSQL 16 container. Timings include authenticated preview and submission, full history comparison, delivery, local database writes, receipt checks, updated inventory, results and room verification. The initial database setup, image upload, pre-cycle inventory refresh and post-cycle audit checks are outside those timings. The first cycle sends a 492,058-byte generated PNG to every property. Later cycles use the same image and change the headline. Task sizes count HTTP response bodies for job collection, excluding headers, hotel inventory reports and other traffic.

The run used Node 22.22.3, Docker Desktop with eight virtual CPUs and about 3.8 GiB of memory, and an amd64 PostgreSQL image on Apple Silicon. Each hotel had an isolated schema with tables copied from migrated property tables, identical room numbers, a distinct network name and property-specific plan speeds. The hub used a separate database. Twelve workers ran the property executor and simulated the reporters over loopback HTTP. Production polling delays, WAN links, captive portal authentication, real devices and access-point throughput were outside the test. Local contention and caching affect the measurements. Use these three samples for regression testing. Production latency can differ.

### Checks and changes

- Each cycle applied 24 plans per hotel, updating 12 by name and creating 12, switching free access and assigning room sign-in. The driver compared each reviewed snapshot with the stored Wi-Fi settings, verified the artwork digest, and checked restoration of the original portal, plans and IDs with an advancing revision. It checked counts of 500,000 existing session records and 50,000 access codes after each restore.
- On the final cycle the driver temporarily referenced one new plan with a code, then with an active session. Both attempts to restore that property failed atomically. The driver verified the complete configuration remained intact, removed its temporary references and completed the normal rollback.
- With 100,000 existing audit events, the updated run made 401 audit log reads, 407 Wi-Fi history list reads and 366 dashboard reads during the cycles. It reconciled all 18 signed-in write events, including duplicate submissions rejected with HTTP 409. It also read each hotel's action history after every cycle and checked the actor, job ID, action type, completion status and presence of a finish time. One batch generates one submission audit event and a separate receipt per hotel.
- A separate burst of 250 single-hotel previews with 12 workers completed in 488 ms with a p95 of 41 ms per preview. All 250 audit entries appeared and no deployment jobs were created.
- Changed plans use one parameterised upsert per hotel. Rollback checks codes and sessions in the deletion statement and aborts the whole transaction if any plan is protected. The hub shares up to four immutable artwork reads. Reporters can indicate previously received artwork and verify its hash locally. A restart or failed publish clears that optimisation. The Wi-Fi history filter uses an indexed classification without decoding each stored manifest.

### Reproduce and deploy

From `backend`, with dependencies installed, Node 22.22.3, a local Docker Unix socket and the cached `postgres:16` image, run

```sh
npm run prisma:generate
npm run build
node scripts/fleet-load.mjs --wifi 3
```

The Wi-Fi driver accepts one to eight cycles. It generates credentials and uses fresh databases on a disposable container. Check for the final `verified` record. The `auditBurst` record covers the separate preview burst.

For deployment, pause new publications while upgrading the hub. Apply migration `20261213161500_fleet_wifi_performance` to the hub and property databases and regenerate the Prisma client when building the backend. The migration classifies existing drafts and published records and creates indexes on publication history, code references and session references. Allow for index creation time and write locks on large tables. Upgrade the hub before the reporters. Older reporters still receive all required artwork.

## One hotel after a year

Measured on 1 January 2027 with made-up data for a busy 500-room hotel: 365,000 guest sign-ins, 146,000 casts, 365,000 audit records and 90 days of traffic (2.2 million rows), 767 MB in all. PostgreSQL ran in Docker with 700 MB of memory, and the real backend answered over HTTP.

- 130 requests that the console's pages make: half took 1 ms or less, and 127 took under 100 ms. Those that need the gateway or another service were not measured.
- Guest sessions: 54 ms before the index on `startedAt`, 16 ms after.
- The slowest is the traffic history over 90 days, at about 1.6 seconds. Reading the table once instead of six times saved only a tenth of that, so it was left as it is.

Many people using the console at once, and an appliance's own disk, were not measured. GraphQL would not change these times: it changes how a page asks, and PostgreSQL still does the same reading.
