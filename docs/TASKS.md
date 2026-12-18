# Tasks

Updated 2026-12-18. Statuses come from GitHub and [RUNNING_AND_TESTING.md](RUNNING_AND_TESTING.md).

## Waiting to merge

PRs #1 to #13 are merged.

| PR | Work |
|---|---|
| Next | Guest Wi-Fi actions for site staff (stage 4 of [hub site access](superpowers/specs/2026-12-18-hub-site-access-design.md)) |

## Before deploying

- [ ] Rebuild the containers and apply the new migrations
- [ ] Update the fleet hub before the hotels
- [ ] Add `FLEET_MFA_KEY` to the hub's secret store and warn hub staff they will set up an authenticator at their next sign-in
- [ ] Confirm room iPads run iPadOS 16.4 or later
- [ ] Add any custom console hostname to `allowedDevOrigins` in `cms/next.config.js`
- [ ] Let site staff upload images from the hub, including guest Wi-Fi page images, instead of pasting links
- [ ] Build a new appliance image so devices without a fixed IP address can be allowed, then test a real printer and VoIP phone on the guest network
- [ ] Calibrate fleet health deductions and warning thresholds against recorded hotel incidents before using them for dispatch

## Not tested yet

- [ ] Real room TVs and iPads
- [ ] Real appliance hardware
- [ ] A real mail provider for alert emails
- [ ] Real Microsoft Entra and Google Workspace sign-in (needs test app registrations)
- [ ] Authenticator setup with a real phone app
- [ ] End-to-end integration against a hotel PMS

## Not started

- [ ] Hub site access stage 3: site staff accounts and per-hotel rights
- [ ] Hub site access stage 4: actions relayed to hotels
- [ ] Deploy [monitoring rules](MONITORING.md) to a test collector and verify Alertmanager delivery
- [ ] Grafana fleet dashboard
- [ ] Serial and HDMI console
- [ ] Per-box SSH keys and secrets for a fleet
- [ ] Choose and certify appliance hardware

## Housekeeping

- [ ] Remove the stray ` 2` copies (65 in `git status` on 2026-12-17). Compare each with its original first
- [ ] Confirm the expanded CI jobs on the next pull request run
