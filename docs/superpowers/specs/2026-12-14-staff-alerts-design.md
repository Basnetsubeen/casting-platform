# Staff alerts: design

> **As built (2026-12-17).** The alerts live in **Operations → Service monitor** (`backend/src/alerts/`); README "Hotel service monitoring" describes the behaviour. Differences from this design:
> - Checks cover every appliance service, backups and the host watchdog, with their own keys (`service:*`, `signal:*`, `coverage:iptv`).
> - The console shows a notice on every page instead of a menu badge. There is no acknowledgement note and no filterable history: the last 40 resolutions are listed.
> - The home page's "Needs attention" list still works from the browser.
> - The "Resolved" email waits ten minutes, so a flapping fault sends one email. A failed send keeps retrying while the alert is open, not for one hour only.
> - The room TV alert needs at least five TVs to have stopped, and stays open until most are back.
> - The fleet list shows "Needs attention"; the alert count and list are on the hotel's page.

## Why

When a channel goes off air, a room's iPad drops off the network or the property system link breaks, hotel staff only find out if someone has the console's home page open — or when a guest calls. Today's "Needs attention" list on the console home is worked out in the browser on each visit: it has no memory ("since 02:14"), nobody is told when no one is looking, and it doesn't cover iPads, TVs or the video encoder.

Staff alerts make the appliance itself notice problems guests would feel, keep a record of each one (when it started, when it cleared, who dealt with it), show them on every console page, and tell the duty manager by email and the hotel group through the central fleet console.

Benchmark: competitors show status rings and counts. Ours says *what* is wrong, *since when*, *where to fix it*, and *who has it* — and reaches people who aren't looking at a screen.

## Goals

- One list of open problems, kept by the appliance, the same on every console page and device.
- Each alert has a start time, a clear time, and an optional acknowledgement (who, when, a short note). Acknowledging is audited.
- A count badge in the console's menu and the alert list on the home page.
- Email to configured recipients when an alert has lasted past a threshold, and again when it clears.
- Open alerts appear in the central fleet console for the hotel.
- No noise: brief blips never alert; a flapping problem is one alert, not ten emails.

## Non-goals

- SMS, push notifications, phone calls, Slack/Teams. Email and the fleet console cover v1.
- On-call rotas or escalation chains. One recipient list.
- User-defined alert rules. The checks are fixed; only the email threshold and recipients are settings.
- Alerts for guest requests and wake-up calls: they already have their own lists and the red wake-up banner, and they are guest service work, not faults.

## Anti-goals (a failure even if it technically works)

- Alerting every evening because guests switched TVs off.
- An email storm when the network blips or a channel flaps.
- Putting multicast addresses, guest names or the mail password anywhere a guest or a non-admin can see.

## What is checked

The backend runs one check every 30 seconds. Each check yields a set of *conditions*, each with a stable key. Severity: **critical** (guests are affected now) or **warning** (degraded, still working).

| Condition | Key | Severity | Source |
|---|---|---|---|
| A TV or radio channel has no working source (primary unhealthy and backup missing/unhealthy) | `channel-down:<channelId>` | critical | iptv-probe health, as the IPTV lineup uses today |
| An active channel is playing from its backup | `channel-backup:<channelId>` | warning | same |
| Channel checks are stale (probe not answering / results old) | `probe-stale` | warning | same, existing `probeStale` |
| Conversion lost its hardware encoder after a fault | `encoder-fault` | warning | iptv-hls `/status` `encoderReason` is the fault reason (not "no hardware found" — that is normal on boxes without a GPU) |
| Live TV streaming service not answering | `hls-down` | critical, only when any TV class uses "Stream from the appliance" or the phone switch is on | iptv-hls `/status` |
| One or more room iPads have not checked in for 5 minutes | `ipads-quiet` | warning | `RoomTablet.lastSeen` of paired iPads in active rooms, occupied or vacant (the iPad page polls every ~8 s, the server refreshes `lastSeen` at most once a minute, and the app keeps the screen awake) |
| Many room TVs stopped at once | `tvs-dropped` | critical | `RoomTv.lastSeen` (paired TVs refresh it at least every minute while on) |
| Property system link down | `pms-down` | critical | the same logic as `GET /api/pms/status` (moved into a shared function): `state === "error"`. Only the FIAS and OHIP adapters can produce it; `manual` and `webhook` never alert |

Only active channels count. A source that has never been checked ("unchecked") does not alert.

**Room TVs** are switched off by guests, so a single quiet TV is never an alert. `tvs-dropped` fires only on a sudden drop: at least 5 paired TVs *and* at least half of the TVs that checked in during the previous 30 minutes stopped within the last 10 minutes. That catches a switch, network or app failure while ignoring bedtime. Per-TV last-seen stays visible on the Room devices page as today.

iPads are one alert, not one per room: `ipads-quiet` lists the rooms in its detail ("iPads offline · 3 rooms: 101, 102, 215") and the list is refreshed each check. It clears when every paired iPad has checked in again. This avoids per-room alerts flipping into a group alert.

## Alert lifecycle

- **Open:** a condition must be present on 2 consecutive *readings* before an alert opens. For probe-based conditions (`channel-*`) a reading is a distinct probe result (the probe runs every 60 s, so ≈2 min); for the rest it is a 30 s check. Its `openedAt` is the first reading that saw it.
- **Clear:** absent on 2 consecutive readings → `clearedAt` is set.
- **Flapping:** if the same key comes back within 10 minutes of clearing, the old alert re-opens (clearedAt reset, `reopenCount` + 1) instead of a new one being created.
- **Acknowledge:** a staff member can acknowledge an open alert with an optional note (≤ 200 characters). It stays open until the condition clears; acknowledgement removes it from the badge count and stops reminder emails. Recorded in the audit log ("Acknowledged alert: Signal failure · BBC One").
- **Keep:** cleared alerts are kept 90 days for the history view, then deleted.
- **Detail updates:** an open alert's title and detail are refreshed each check (e.g. the iPad group's room list) without re-sending email.
- **Restart:** the open/clear counters live in memory; after a backend restart, alerts already open in the database stay open and are cleared or kept by the next two checks.

## Email

Settings (console **Settings → Alerts**, `config.manage` only):

- Hotel name (shown in the subject, e.g. "[Harbour View] Signal failure · BBC One") and console address (the link in each email, e.g. `https://console.hotel.example`). Both plain settings; email can't be sent until the hotel name is set.
- Mail server: host, port, security (STARTTLS / TLS / none), user name, password, "From" address.
- Recipients: up to 10 addresses.
- "Email when an alert lasts" — minutes, 0–60, default 5. "Email warnings too", default on.
- **Send test email** button, with the server's answer shown on failure ("Authentication failed", "Couldn't reach mail.example.com:587").
- Email is off until a mail server and at least one recipient are saved.

Sending:

- An alert is emailed once it has been open for the threshold and is not acknowledged. Alerts reaching the threshold within the same minute go out in one email.
- When an emailed alert clears, one "Resolved" email follows ("Signal failure · BBC One — resolved after 22 min").
- A reminder for a still-open, unacknowledged critical alert every 4 hours. No reminders for warnings.
- At most 20 emails an hour; beyond that, one "More alerts — open the console" email and a pause until the hour is over.
- Send failures are retried with back-off for up to 1 hour and shown on the settings page ("Last email failed at 03:12: …"). A mail failure never blocks the checks.
- Email body: plain text and simple HTML, English, hotel name, alert title, detail, since, and the console address. No multicast addresses, guest names or passwords.

The password is write-only: the API never returns it (the console shows "Saved" / "Not set"). Mail settings live in their own `SiteConfig` row (`id: "alerts"`), read only by the alerts module; the fleet report and other endpoints never include it. Like the rest of the database it is in backups. The audit log records that it changed, not its value.

## Console

- **Menu badge:** the shell's existing 30 s poll gains a second request for the open-alert summary, gated on `system.view` (today the poll only runs for `guests.manage` users, for missed wake-ups); the badge shows unacknowledged open alerts, red if any is critical.
- **Home "Needs attention":** shows open alerts from the server (critical first, then oldest first) with "since 02:14 · 22 min", the acknowledger if any, an "Acknowledge" button and a link to the page that fixes it. Open guest requests keep showing in the same list from today's source. The browser-side channel and PMS rules are removed in favour of the server's.
- **Alert history:** a page listing alerts of the last 90 days with filters (open / cleared, severity, kind) and duration.
- Viewing needs `system.view`; acknowledging needs `devices.control` (Front desk and IT have it); mail settings need `config.manage`.

## Fleet

The appliance's fleet report gains an optional `alerts` list (open alerts only: kind, severity, title, since, acknowledged; at most 200). The central side keeps them inside the hotel's existing `inventory` JSON (built by `inventory()` in `fleet/report.ts`), so no central table or migration is needed, and `inventory()` sets `issues` when an open critical alert is present. The central fleet console shows a per-hotel open-alert count with severity and the list on the hotel's page; a hotel's existing "issues" flag also becomes true when it has an open critical alert. The central report schema is strict, so the central side must accept `alerts` before appliances send it.

## Constraints

- English only on screens and emails.
- Backend: Fastify + Prisma + Postgres as today; one new table (`Alert`), one migration.
- One new dependency is acceptable for SMTP (`nodemailer`); nothing else.
- Checks must be cheap: one probe-health read, one iptv-hls status read, two `lastSeen` queries and the PMS status — every 30 s.
- The check loop must survive any single source failing: that source's conditions are *skipped*, not cleared. A dead probe must not "clear" every channel alert; `probe-stale` covers it.

## Approaches considered

- **A. The appliance keeps the alerts (chosen).** A backend loop with stored alerts, email and fleet reporting. Works when nobody is looking, gives history and accountability. Costs a table, a loop and mail settings.
- **B. Improve the browser-side list only.** Add TV and encoder checks and a badge to today's client computation. Quick, but still forgets everything and tells nobody.
- **C. The central fleet console raises all alerts.** Works even if the appliance can't send mail, but a hotel without the fleet link gets nothing, and detection lags behind report intervals. Kept as a complement: the fleet console shows what appliances report.

The user chose A on 2026-12-14 ("Yes, write the design").

## Left to the builder

- Exact table columns and indexes, file layout, and how the check loop is scheduled and stopped in tests.
- How the fleet console lays out the per-hotel alert count.
- Email HTML styling (plain, readable).
