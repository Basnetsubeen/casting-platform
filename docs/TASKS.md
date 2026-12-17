# Tasks

Updated 2026-12-17. Statuses come from GitHub and [RUNNING_AND_TESTING.md](RUNNING_AND_TESTING.md).

## Waiting to merge

PRs #1 to #9 are merged.

| PR | Work |
|---|---|
| #10 | Fleet health scores, service history, wider CI |

## Before deploying

- [ ] Rebuild the containers and apply the new migrations
- [ ] Update the fleet hub before the hotels
- [ ] Confirm room iPads run iPadOS 16.4 or later
- [ ] Add any custom console hostname to `allowedDevOrigins` in `cms/next.config.js`
- [ ] Calibrate fleet health deductions and warning thresholds against recorded hotel incidents before using them for dispatch

## Not tested yet

- [ ] Real room TVs and iPads
- [ ] Real appliance hardware
- [ ] A real mail provider for alert emails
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
