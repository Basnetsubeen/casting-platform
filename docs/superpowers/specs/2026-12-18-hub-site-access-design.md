# Hub site access, single sign-on and MFA

Status: draft for approval. Date: 2026-12-18. Follows up the later work named in [local roles](2026-12-03-local-roles-design.md).

## Why

Hotel staff need one central place to sign in. They see and manage only their own hotel. Head office decides what each site's staff may do. Sign-in uses the company's Microsoft or Google account, and every sign-in also needs an authenticator code.

## Goals

- Site staff accounts on the fleet hub, limited to named hotels.
- Read-only views of that hotel's TVs, Chromecasts, iPads and guest devices.
- Actions on that hotel, each a separate right:

| Right | Lets staff |
|---|---|
| `site.devices.view` | See TVs, Chromecasts and iPads, with their status |
| `site.guests.view` | See connected guest devices (live, see Privacy) |
| `site.wifi.bandwidth` | Change a guest device's or plan's speed limit |
| `site.wifi.codes` | Create, revoke and extend access codes |
| `site.network.allowlist` | Add or remove staff devices such as printers, VoIP phones and scanners |
| `site.content.tv` | Change TV home icons, images and text |
| `site.content.cast` | Change the Cast landing page |
| `site.content.portal` | Change the guest Wi-Fi landing page |

- Head office sets, for each hotel, which of these rights its staff may hold. A staff account's effective rights are its own rights limited by its hotel's setting.
- Sign-in with Microsoft Entra ID or Google Workspace.
- An authenticator code (Microsoft Authenticator, Google Authenticator or any TOTP app) on every sign-in, for every hub account, including administrators and SSO sign-ins.

## Non-goals

- Ports, VLANs, firewall, users, backups, OS updates and recovery actions stay with hub administrators.
- No self sign-up. Every account is created by an administrator first.
- SMS or email codes, passkeys and SSO on the hotel consoles. Passkeys can follow later.

## Anti-goals

These make the feature a failure even if it works:

- A site account seeing or changing anything at another hotel, through any page, count, filter, search, export or error message.
- The hub keeping a stored list of guest devices.
- An action reaching a hotel that has not opted in.
- An SSO account getting in without an invited hub account.
- A sign-in that skips the authenticator code.

## Approaches

| Approach | Trade-off | Decision |
|---|---|---|
| Hub accounts, actions relayed to hotels through the existing reporter channel | Works with today's outbound-only hotel connection. Actions take seconds, not milliseconds | **Chosen** |
| Staff use each hotel's console, with head office setting rights from the hub | Smaller and keeps guest data on site, but no central sign-in | Rejected by the user |
| Hub calls each hotel's API directly over a VPN | Fast, but needs inbound access to every hotel and a VPN per site | Rejected |

## Design

Four stages. Each one is a separate pull request and is useful on its own. They ship in this order.

### Stage 1: authenticator codes (MFA)

- TOTP per RFC 6238: SHA-1, 6 digits, 30-second step, one step of clock drift allowed each way. A used step cannot be reused.
- The secret is encrypted at rest with AES-256-GCM. The key comes from `FLEET_MFA_KEY` in the hub's protected environment. The hub refuses to start without it once MFA is on.
- After a password or SSO check, the hub issues a 5-minute token that can only complete MFA. The 12-hour session token is issued only after a valid code.
- First sign-in after rollout goes through setup: a QR code (`qrcode.react` is already in the console), the key as text, and a confirmation code. Then 10 one-time recovery codes, shown once and stored hashed.
- Wrong codes count toward the existing lockout and attempt limits.
- An administrator can reset another user's MFA. That forces setup at the next sign-in and is audited. Nobody can reset their own MFA without a recovery code.
- Hotel consoles share this code but keep it off until a later decision.

### Stage 2: Microsoft and Google sign-in

- OpenID Connect authorization code flow with PKCE, `state` and `nonce`. The client secret stays on the hub.
- ID tokens are checked with Node's crypto against the provider's published keys, RS256 only. The checks cover issuer, audience, expiry, issue time and nonce. No new library is needed.
- Microsoft uses the configured tenant only, never `common`. Google uses only the configured Workspace domains (`hd` claim) and requires `email_verified`.
- The first SSO sign-in links to an existing hub account with the same email, as invited by an administrator. After that, the account is bound to the provider's stable subject ID, so a later email change cannot take it over.
- An administrator can make an account SSO-only, which turns its password off.
- The authenticator code from stage 1 is still required after SSO.
- Settings: `FLEET_OIDC_MICROSOFT_TENANT`, `FLEET_OIDC_MICROSOFT_CLIENT_ID`, `FLEET_OIDC_MICROSOFT_CLIENT_SECRET`, `FLEET_OIDC_GOOGLE_CLIENT_ID`, `FLEET_OIDC_GOOGLE_CLIENT_SECRET`, `FLEET_OIDC_GOOGLE_DOMAINS` and `FLEET_PUBLIC_URL` for the callback. A provider whose settings are missing shows no button.

### Stage 3: site staff accounts and read-only views

- New hub role `SITE_STAFF`, with `fleetHotels` (1 to 20 exact hotel IDs) and `siteRights` (the rights above).
- New per-hotel setting `staffRights`: the rights that hotel allows. It is empty by default.
- One shared predicate, extending today's viewer visibility in `backend/src/fleet/access.ts`, limits every query to the account's hotels. Any other hotel returns 404, the same as a hotel that does not exist.
- A site account sees only the site pages, not fleet overview, health, brands or other hotels.
- `site.devices.view` uses the inventory the hub already receives.
- The **Users** page gets hotels and rights for site staff. Each hotel's page gets a **Staff rights** section. Both are administrator-only, and changes are audited.

### Stage 4: actions relayed to the hotel

- Each action becomes a typed command on the existing queue (`/api/fleet/report/:id/next` and `/result`), validated with zod on the hub and again on the hotel.
- The hotel runs a command only if `FLEET_DELEGATION_ENABLED=1` is set locally. It uses the same local functions its console uses, so the same limits apply.
- Commands carry the staff member's name and right, and are written to both the hub's and the hotel's audit logs.
- Speed: hotels poll the hub about every minute. While a hotel has a pending command, the hub tells it to check back in 5 seconds, so most actions land within 10 seconds. The page shows pending, done or failed.
- Images go through the hub with the console's existing 6 MB limit and the report endpoint's 8 MB body limit.
- A hotel whose software is too old to run a command reports it as unsupported, and the page says the hotel needs an update.

### Privacy: guest devices

- `site.guests.view` sends a command for a live list. The hotel returns device name, masked MAC (last 4), room, plan, speed and usage.
- The hub keeps the list in memory for at most 10 minutes for that one account. It never writes it to the database, telemetry, reports, alerts or logs. Every view is audited, without the device data.
- This is a deliberate exception to "guest data stays on site", made because central management was chosen. Hotels that do not allow `site.guests.view` never send it.

## Rollout

- Migrations only add columns and tables. Upgrade the hub first, then hotels. Hotels without stage 4 simply don't run new commands.
- Stage 1 turns MFA on for every hub account at once. Administrators set up their authenticator at the next sign-in, so tell them first.

## Testing

- Unit tests for TOTP (RFC 6238 test vectors, drift and replay), ID token checks (bad signature, issuer, audience, nonce, expiry, algorithm `none`) and the rights calculation.
- PostgreSQL tests proving that a site account gets 404 or an empty result for another hotel on every hub route.
- An end-to-end test from a hub action to the hotel's result, using the local fleet stack.
- Not testable here: real Microsoft and Google tenants. They need test app registrations from the user.

## Left to the builder

- Page layouts, following DESIGN.md.
- Exact command names and payload shapes, within the rules above.

## Calls I made (please check)

1. MFA applies to every hub account, not only site staff.
2. SSO still needs the authenticator code, as asked ("each sign in").
3. Accounts must be invited first and are matched by email once, then bound to the provider's ID.
4. Guest devices are fetched live and never stored on the hub.
5. A site account can cover up to 20 hotels, for area managers.
6. Hotels must opt in locally before any action from the hub runs.
