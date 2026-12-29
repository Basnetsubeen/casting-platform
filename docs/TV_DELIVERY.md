# Confirming a TV landing rollout

## Operator workflow

1. Open [Fleet bulk publishing](http://localhost:3080/fleet#publish) as an administrator. Choose a landing change and two or more hotels. Use the preview to check each hotel's room list.
2. The interface defaults to **A few hotels first** for these changes. Choose a pilot with enrolled TVs. **All hotels at once** deliberately skips the pilot hold. API callers specify the pilot using `first`. A single hotel has no second wave.
3. In delivery results, open **Check TV delivery** on a completed hotel. Search by room or reason. The panel refreshes every 30 seconds while open. It distinguishes an applied configuration from an observation by the screen client.
4. Wait for all pilot rooms and every currently enrolled TV in those rooms. The existing ten-minute health observation starts at hotel task completion. Confirmations can arrive during that time. An administrator must still send the remaining hotels. The API rechecks readiness even if the browser's last check passed.
5. To reverse a bad change, choose the completed hotels and preview rollback. The previous landing assignment gets a new revision. Open the rollback's delivery results and check for fresh confirmations. A submitted rollback cancels expansion of the original pilot.

| What Fleet shows | How to investigate |
|---|---|
| No enrolled TV | Check the room assignment and pair an approved TV. A pending setup code does not count. |
| Waiting for TV home | Check the installed TV client and return to the home page when convenient. Avoid interrupting an occupied room. |
| TV offline | Check power, network and TV check-in. A screen without a check-in within three minutes cannot pass. |
| Checkout reset pending | Verify the room turnover before testing again. |
| Different revision or room changed | Review the latest assignment and re-preview any proposed change. |
| Report out of date or screen reporting unavailable | Check the controller connection, clock and software version. A controller without this reporting capability cannot clear a landing pilot. |

## Evidence and limits

The TV client observes the home container in a foreground tab, outside preview and idle mode, at least half visible for one continuous second. A failed request can retry at the next home refresh. The controller verifies room identity, current assignment, enrollment, reset state and revision. Each TV stores one latest observation. The hotel sends per-room totals and a room reference through the existing negotiated reporting channel. Receipt data contains no guest names, tokens or viewing history.

This is a client observation. It cannot establish physical screen power, pixel output, asset quality, guest attention or an uninterrupted video stream. Confirmations persist for the current revision while a screen checks in. All screens need not show home simultaneously. Counts use current enrollment. Removing a device changes that set. Other room settings can advance the shared revision, which can require another visit to home. The check covers the landing page only, including changes that also contain a lineup or tablet settings. It does not certify those additional changes.

Apply the additive migration `20270111100000_screen_delivery` and update Fleet, the controller and TV client before running a pilot. Remote reporting must be enabled. The default rollout selection is a UI safeguard. Properties requiring mandatory pilots need a server-enforced policy covering direct API submissions too.

## Buyer comparison and next acceptance tests

The review sampled eight frames each from the local IPTV, casting and backend analytics recordings. Examples include channel configuration around 00:49 in IPTV, guest-facing design around 03:20 in casting and chart views around 00:27 and 00:46 in analytics. These observations and vendor materials describe workflows. They do not establish competitor failure behaviour.

| Buyer question | Reference and Aurora assessment | Next evidence needed |
|---|---|---|
| Which TVs actually displayed a change? | [Samsung LYNK Cloud](https://www.samsung.com/au/business/display-solutions/lynk-cloud/) describes TV monitoring and central configuration. [Meraki staged upgrades](https://documentation.meraki.com/Platform_Management/Product_Information/Compatibility_and_Firmware/Firmware_Upgrades/Meraki_Switching_Firmware_Upgrades) illustrate operator control over rollout groups. Aurora now connects screen observations to the next decision. | Test two physical TV families, a disconnected room, a reboot and rollback. Measure time to display at portfolio scale. |
| How many guests tried to cast and failed? | [Nonius Cast](https://noniussolutions.com/it/2023/01/19/track-streaming-services-usage-with-the-new-nonius-cast-cloud-managed-solution/) describes cross-property usage analytics. Aurora already records guest journey outcomes. | Follow one stay from Wi-Fi through receiver discovery to first playback and checkout. Compare rates by receiver model and site, with missing evidence shown separately. Validate with real Cast and AirPlay receivers. |
| What caused a sign-in failure? | [ElevenOS](https://www.elevensoftware.com/hospitality/it-teams) describes AP health, error codes and connected-device information. | Correlate AP association, DHCP, DNS and portal observations under one short-lived incident reference. Validate by roaming between two APs while an uplink fails. |

## Repeatable checks

The integration suite includes PostgreSQL coverage in `backend/test/bulk-stages.test.ts` and `backend/test/tv-delivery.test.ts`. The TV client suite covers visibility, retry, deduplication and preview exclusion. For the browser scenario use a fresh, disposable and fully migrated loopback database named `fleet_scope_test`. It will contain synthetic records after the run. With dependencies installed, Chrome available, `playwright-core` on NODE_PATH and FLEET_SCOPE_TEST_URL set for that database, run `DISPOSABLE_SCREEN_TEST=1 node cms/tests/landing-delivery.cjs` from the repository root.

The browser test mounts the production TV home and Fleet delivery components in Chrome. Requests go to in-process API handlers with real PostgreSQL. It uses synthetic enrollments, a test policy and an in-memory TV class, injects hotel reports and advances the ten-minute observation clock. It exercises the offline hold, authorized continuation and fresh observations on rollback. The test excludes transport between appliances, physical TV behaviour and load testing.
