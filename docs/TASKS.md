# Tasks

Updated 2026-12-23. Statuses come from GitHub and [RUNNING_AND_TESTING.md](RUNNING_AND_TESTING.md).

## Waiting to merge

PRs #1 to #17 are merged. Branch `combine-staff-alerts` holds main plus the 42 later `staff-alerts` commits. It has no pull request yet.

## Before deploying

- [ ] Rebuild the containers and apply the new migrations
- [ ] Update the fleet hub before the hotels
- [ ] Add `FLEET_MFA_KEY` to the hub's secret store and warn hub staff they will set up an authenticator at their next sign-in
- [ ] Confirm room iPads run iPadOS 16.4 or later
- [ ] Add any custom console hostname to `allowedDevOrigins` in `cms/next.config.js`
- [ ] Test a real printer and VoIP phone on the guest network with the new appliance image
- [ ] Test fleet email against a controlled relay and verify each opt-in repair on pilot equipment before enabling it across hotels
- [ ] Calibrate fleet health deductions and warning thresholds against recorded hotel incidents before using them for dispatch

## Service quality follow-up

- [ ] Commission a private relay, verify signed license delivery on deployed hardware and test HTTPS and SSH identities across two authorized properties. See [Site continuity](SITE_CONTINUITY.md).
- [ ] Exercise independent hypervisors and exclusive storage fencing, including loss of the management network. Record physical recovery time.
- [ ] Run [two-node gateway failover and receiver isolation tests](SERVICE_QUALITY.md#market-comparison-and-remaining-tests) before a multi-property rollout
- [ ] Validate disk and memory pressure and boot reporting in the next signed appliance build
- [ ] Measure real TV first frame and display revision receipts, then introduce canary publishing gates

## Not tested yet

- [ ] Real room TVs and iPads
- [ ] Real appliance hardware
- [ ] A real mail provider for alert emails
- [ ] Real Microsoft Entra and Google Workspace sign-in (needs test app registrations)
- [ ] Authenticator setup with a real phone app
- [ ] End-to-end integration against a hotel PMS

## Not started

- [ ] Deploy [monitoring rules](MONITORING.md) to a test collector and verify Alertmanager delivery
- [ ] Grafana fleet dashboard
- [ ] Serial and HDMI console
- [ ] Per-box SSH keys and secrets for a fleet
- [ ] Choose and certify appliance hardware

## Housekeeping

- [ ] Remove the stray ` 2` copies (65 in `git status` on 2026-12-17). Compare each with its original first
- [ ] Confirm the expanded CI jobs on the next pull request run
