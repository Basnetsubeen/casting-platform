# Service health implementation plan

Use Executing Plans for the approved local work.

**Goal** Give staff and the fleet consistent status even when a process is still responding.

**Architecture** Classify the existing gateway and HLS responses in the property collector. Use the existing guest meters to refine Cast status before telemetry is committed.

**Stack** Node 24, TypeScript, Zod, Vitest and PostgreSQL 16.

**Spec** [Accurate property and fleet health](../specs/2026-12-22-service-health-design.md)

## Global constraints

Keep existing fleet IDs and redaction. No additional probes, dependencies, restarts, commands or database changes.

## Review focus

- A standby with no active route can be healthy.
- A pending configuration must still show failed WANs.
- Missing, duplicate, future or stale probes cannot establish recovery.
- Refusals and proxy outages take different paths.
- A stream using a working backup differs from a completely failed set.

### Task 1: Property and fleet readings

- [x] Exercise the real collector, guest meters, telemetry, alert engine and fleet score in `backend/test/service-health.test.ts`.
- [x] Run `npm test -- --no-cache test/service-health.test.ts` in backend and confirm false healthy states.
- [x] Update `backend/src/alerts/checks.ts` to handle gateway probe coverage, route state, physical evidence and HLS failures. Use 15 seconds for freshness against the 250 ms sampler. Hold existing outage evidence during missing readings. Keep host failures authoritative.
- [x] In `backend/src/alerts/guest-diagnostics.ts`, reuse current stage thresholds for Cast server failures, with one existing diagnostic incident per stage.
- [x] Document operator decisions in `docs/MONITORING.md`. Run the targeted suite and TypeScript checks, repeat the isolated failure scenarios, then run `sh ../.github/backend-test.sh` from backend with the proxy dependencies installed.
- [x] Commit only the reviewed changes locally.
