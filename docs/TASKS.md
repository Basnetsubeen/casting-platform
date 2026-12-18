# Tasks

Updated 2026-12-18. Statuses come from GitHub and [RUNNING_AND_TESTING.md](RUNNING_AND_TESTING.md).

## Waiting to merge

`main` is at 2026-12-03 and all work since is in open pull requests. #7 is stacked on #6; check each base branch before merging.

| PR | Work |
|---|---|
| #1 | Device manager, console roles, guest Wi-Fi portal |
| #2 | PMS integration |
| #3 | TV home: classes, themes, room assignment |
| #4 | Weather, nearest airport, live flights |
| #5 | Media library |
| #6 | Live TV for LG, Samsung, Android TV and phones; guest services |
| #7 | Staff alerts, failover and recovery, security updates |

## Before deploying #7

- [ ] Rebuild the containers and apply the new migrations
- [ ] Update the fleet hub before the hotels
- [ ] Confirm room iPads run iPadOS 16.4 or later
- [ ] Add any custom console hostname to `allowedDevOrigins` in `cms/next.config.js`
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
