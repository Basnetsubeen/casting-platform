# Captive portal on the hotel gateway — design

Date: 2026-12-03. Status: awaiting approval.

## Why

Hotels expect guest Wi-Fi the way ElevenOS and Nonius do it: a branded sign-in page, access codes from the front desk, speed limits per plan, code and device, and a view of who is online and how much they use. Today the gateway's guest port gives no sign-in at all — and it doesn't even hand out addresses (nothing answers DHCP on the HOTSPOT port, and guests can't use the gateway for DNS). This project makes the guest network work and puts a portal in front of it.

Each hotel runs its own gateway; a central AWS platform with an agent per gateway comes later. Everything here keeps its state in the backend database so that agent can read it later.

## Goals

- Guests on the HOTSPOT network get an address, are held at a portal until they sign in, then reach the internet at their plan's speed.
- Sign-in methods, each switchable per hotel: **accept terms** (gives the free plan) and **access code** (gives the code's plan).
- **Plans**: name, download and upload speed per device, device limit, duration.
- **Codes**: single guest codes (printable, one or many at a time) and shared codes (events), each tied to a plan.
- **Speed control** per plan, with optional override per code and per device.
- **Usage**: live list of devices online with plan, speed and data used; totals per code and per day; disconnect a device; 90 days of history.
- **Portal design**: theme settings with a live phone preview.
- Phones open the sign-in page by themselves (captive portal detection).
- Guests can pair with and cast to the room TV before signing in.

## Non-goals (v1)

- Hotels' own Wi-Fi controllers (RADIUS, external portal) — our gateway only.
- Paid tiers, card payments, charge to room.
- Room number and surname sign-in (needs the PMS project).
- Collecting any guest details (name, email, phone). Only device IDs and usage are stored.
- Drag-and-drop page builder or custom CSS.
- Data caps, walled-garden domain lists, social login, IPv6 for guests.
- The central AWS platform and SSO.

## Anti-goals

- Saving a network port change must not sign every guest out.
- A gateway or service restart must not leave guests blocked who still have time left, or let everyone through.
- Card data, guest names or browsing history must never be stored.

## Approaches considered

- **A. Own gateway service on kernel tools (chosen).** A `portal-service` owns its own nftables table, `tc` shaping and `dnsmasq`; the backend holds plans, codes and sessions. Fits the existing network-config-service and device-manager pattern; costs us writing and testing the firewall and shaping rules.
- **B. Off-the-shelf portal (openNDS, CoovaChilli).** Rejected: both want to own the network (DHCP, firewall) and clash with networkd and the existing ruleset; openNDS targets OpenWrt, CoovaChilli is barely maintained; custom shaping and reporting would still be ours to build.
- **C. Force all guest traffic through a proxy.** Rejected: only handles web traffic well and is heavy on CPU.

## Design

### Parts

| Part | Where | Does |
|---|---|---|
| `portal-service` | new Node service on the gateway, root, systemd, Unix socket (like device-manager) | owns nftables table `inet hotelgw_portal`, `tc` classes, the `dnsmasq` config for the guest port; applies a desired allowlist; reports byte counters and the IP→MAC table |
| backend | existing | plans, codes, sessions, usage, portal theme, portal sign-in API, 60 s reconcile job |
| guest portal page | new view in `tv-landing` at `/portal` (already reachable from the hotspot on 5173) | branded sign-in page |
| console | existing CMS | Guest Wi-Fi screens |

### Guest network basics

- `dnsmasq` serves DHCP and DNS on the HOTSPOT interface only (pool from `ZoneConfig.guestSubnet`, gateway's address as router and DNS). It also sends DHCP option 114 (RFC 8910) with the portal URL.
- The guest subnet must fit the hotel: the console warns when the pool is smaller than rooms × 2. Changing the subnet stays in the existing Network ports screen.
- network-config-service keeps owning `inet hotelgw`; its HOTSPOT → WAN forward rule becomes conditional on the portal (it jumps to a chain the portal table decides, or the portal table drops unauthorised guest forwards at an earlier priority — builder's call, as long as a port re-apply never clears the allowlist).

### Before and after sign-in

Before sign-in a device can reach: DHCP, DNS (gateway), the portal page and sign-in API, the TV pairing page, pair API and casting proxy (5173, 4000, 4100). All other forwarding is dropped. Plain HTTP (port 80) from an unauthorised device is redirected to a tiny responder in `portal-service` that answers `302` to `http://<gateway>:5173/portal`, which triggers the OS sign-in sheet (Apple `hotspot-detect.html`, Android `generate_204`, Windows `connecttest.txt`). HTTPS is simply dropped. `portal-service` also serves RFC 8908 captive-portal API JSON.

After sign-in the device's MAC+IP is in the nftables allow set and gets a `tc` class at its rate.

### Device identity

A device is its MAC address. On sign-in, the backend sees the guest's IP (must be the real source IP — verify Docker's published-port DNAT preserves it on this box; if not, the portal API is served by `portal-service` and forwarded) and asks `portal-service` for the MAC from the dnsmasq leases / neighbour table. If the MAC changes (rotating private addresses), the guest signs in again — this is accepted.

### Plans, codes, sessions

- **Plan**: name, downKbps, upKbps, maxDevices, durationMinutes, isFreePlan (exactly one plan is the accept-terms plan), active.
- **Code**: code text (8 characters, no look-alike letters, unique), kind (`GUEST` | `SHARED`), planId, optional downKbps/upKbps override, optional maxDevices override, for SHARED `validFrom`/`validUntil`, for GUEST the clock starts at first use and ends after the plan's duration; `note` (e.g. "Conference room B", never a guest name), createdBy, revokedAt.
- **Session**: mac, ip, method (`TERMS` | `CODE`), planId, codeId?, rate (resolved at sign-in: device override > code override > plan), startedAt, expiresAt, endedAt, endReason (`EXPIRED` | `DISCONNECTED` | `CODE_REVOKED` | `REPLACED`), bytesDown, bytesUp.
- A device signing in again replaces its own active session (no double counting against the device limit).
- Device limit: a code with N active sessions refuses the N+1th device with "This code is already in use on N devices. Ask the front desk." Front desk can disconnect a device to free a slot.
- Accept terms: allowed again once the previous free session expires.
- Per-device rate override: set from the Online devices screen on an active session; it lasts for that session.

### Reconcile loop (source of truth: backend)

Every 60 s and right after any sign-in, disconnect, revoke or plan change, the backend:
1. ends sessions past `expiresAt` or whose code is revoked / past `validUntil`;
2. sends `portal-service` the full desired allowlist `[{mac, ip, downKbps, upKbps}]` (idempotent replace);
3. reads per-device byte counters since the last read and adds them to the session and to `UsageDaily(day, mac, codeId?, planId, bytesDown, bytesUp)`.

On start, `portal-service` blocks everyone until the first allowlist arrives (fail closed); the backend pushes on its own start. Sessions survive restarts because they live in the database. Usage rows older than 90 days are deleted daily. "Day" is the gateway's local date.

### Portal theme

Stored in site config `hotspot` (extends today's unused `portalTitle`/`welcomeText`): hotel name, logo image, background image, brand colour, font (pick from 4 bundled families — no font downloads, the guest isn't online yet), welcome text, terms text, button labels, which sign-in methods are on. Images are uploaded through a new `POST /api/portal/assets` (PNG/JPEG/WebP, ≤ 2 MB, stored in the database, served from the gateway) because guests can't reach outside hosts before sign-in. The console shows a live phone-sized preview of `/portal` using the unsaved settings. The page stays accessible (contrast check on the brand colour, real labels, works at 320 px).

### Console screens and who sees them

| Screen | Where | Permission |
|---|---|---|
| Access codes (create one / batch, print, revoke, extend, see devices on a code) | Operations → Guest Wi-Fi | `guests.manage` |
| Online devices (live list, data used, disconnect, speed override) | Operations → Guest Wi-Fi | `guests.manage` or `network.manage` |
| Usage (per day, per code, top devices, 90 days) | Operations → Guest Wi-Fi | `guests.manage` or `network.manage` |
| Plans | Configuration → Guest Wi-Fi | `network.manage` |
| Portal design and sign-in methods | Configuration → Guest Wi-Fi | `network.manage` |

No new permissions. Every change goes through the existing audit log. Printing a code produces a small card: hotel name, network name, code, valid for.

### Guest-facing copy (portal)

Short and plain: "Connect to <hotel> Wi-Fi", "Enter your access code", "I accept the terms" + link, errors that say what to do ("That code has expired. Ask the front desk for a new one."). On success: "You're online" with time left.

## Constraints

- Debian gateway image: add `dnsmasq` and `iproute2` to the package list; new systemd unit and OS hook like device-manager's.
- No guest personal data stored.
- Rates in kbit/s; at least 100 kbit/s; at most the WAN speed the hotel enters on the plan screen (warning only).
- Must handle 500 concurrent guest devices on the reference hardware (shaping via HTB with per-device classes and a hash filter so lookup stays fast).
- Tests: generators (nftables, tc, dnsmasq) are pure functions with unit tests like network-config-service's; the backend rules (rate resolution, device limit, expiry, code validity) with vitest; one QEMU boot test step that a guest VM is redirected before sign-in and reaches the internet after.

## Left to the builder

- Exact nftables layout (priorities, set types with timeouts vs explicit removal) and how it coexists with `inet hotelgw` — within the anti-goal that a port re-apply never clears the allowlist.
- `tc` structure (HTB + IFB for upload, or nftables-marked classes).
- Code alphabet and batch print layout.
- Component structure in the console and the portal page, following the existing ConsoleShell and theme.
