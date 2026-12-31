---
paths:
  - "network-config-service/**"
  - "portal-service/**"
  - "os-image/**"
  - "backend/src/network-*.ts"
  - "backend/src/portal-*.ts"
  - "backend/src/guest-*.ts"
  - "backend/src/router-care.ts"
  - "backend/src/path-care.ts"
  - "cms/app/components/gateway/**"
  - "cms/app/lib/gateway.ts"
---

# Project Rules: Gateway & Networking

## Commands

- Validate/Test: `npm test` in `network-config-service` or `portal-service` | Lint/Check: `npx tsc --noEmit -p .` (no linter is set up)
- Real packets and real network services: push to a `drill/<name>` branch, which runs `.github/workflows/drills.yml`
- Appliance scripts: `python3 -m unittest discover -s os-image/tests` | Full appliance: push to an `image-test/<name>` branch

## Network Safety Invariants

- Default to fail-closed behavior for firewall, ACL, NAT, captive portal, and route-policy changes. Never generate broad allow-all rules as a workaround.
- Make config generation and sync operations idempotent and diffable; include explicit dry-run/validation checks and a concrete rollback path for disruptive changes.
- Verify CIDR/subnet boundaries, VLAN IDs, port ranges, and rule ordering via script/code. Never calculate overlaps or masks mentally.
- Clearly separate control-plane config/management access from guest/data-plane traffic.
- Mark any vendor-specific CLI syntax, OID, or firmware-version behavior not present in this repo as `[VERIFY]` before applying.
