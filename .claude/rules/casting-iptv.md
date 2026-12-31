---
paths:
  - "casting-proxy/**"
  - "device-manager/**"
  - "iptv-hls/**"
  - "iptv-probe/**"
  - "headend-service/**"
  - "pms-service/**"
  - "tv-landing/**"
  - "backend/src/iptv/**"
  - "backend/src/tv/**"
  - "backend/src/pms/**"
  - "backend/src/alerts/**"
  - "backend/src/cast-*.ts"
---

# Project Rules: Casting & IPTV

## Commands

Run in the service folder you changed.

- Test: `npm test` | Typecheck: `npx tsc --noEmit -p .` | Lint: none is set up, so the typecheck is the static check
- Backend: `npx prisma generate && npx tsc --noEmit -p . && npm test` | TV app: `npm test && npm run build`

## Media & Control-Plane Invariants

- Keep media-plane handling (HLS/playlist/transcoder/stream state) decoupled from control-plane workflows (device registry, room/PMS sync, alerting).
- Explicit timeouts, backoff, and bounded retries on all external device, encoder, and upstream API calls. Never leak orphaned ffmpeg/stream workers or timers on disconnect.
- Model device discovery and casting across subnets/VLANs explicitly (e.g., mDNS/SSDP/DIAL, session TTL, room isolation). Never assume flat L2 broadcast reachability.
- Alerting/health checks must distinguish transient network blips from sustained stream/encoder faults (debounce, deduplicate, and track recovery state).
- Verify channel/playlist parsing, empty/corrupt manifest inputs, and room-teardown/privacy-reset flows with deterministic tests.
