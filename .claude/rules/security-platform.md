---
paths:
  - "security-service/**"
  - "backend/src/**"
  - "backend/prisma/**"
  - "cms/app/components/security/**"
  - "portal-service/src/**"
---

# Project Rules: Security Platform

## Commands

- Test: `npm test` in the folder you changed | Security scan: `npm audit --omit=dev --audit-level=high`
- Backend access rules: `npx vitest run route-permissions sql-safety console-audit` in `backend`
- Packet inspection with the real engine: push to a `drill/<name>` branch, which runs `security-service/test/packets.sh`

## Security Invariants

- Authorize every protected action server-side *before* reading or mutating the resource (prevent IDOR/tenant-crossover by default).
- Validate and sanitize all inputs at system boundaries (API bodies, headers, file uploads, webhooks, query params). Use parameterized queries only; enforce strict upload type/size/path rules.
- Treat auth, session, token-rotation, crypto, and file-upload code as high-risk: explicitly list edge cases and abuse paths before writing tests.
- Redact tokens, passwords, session cookies, and PII from logs, error responses, and audit payloads.
- Do not bypass TLS verification, disable CORS restrictions with wildcards on authenticated endpoints, or silence security linter warnings to make tests pass.
