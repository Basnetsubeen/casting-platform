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
