# Fleet container security

Apply migration 20270112100000_fleet_image_security to the hub before starting the updated API. Upgrade the Controller reporter and the workload manager at participating hotels. Older peers continue to send basic inventory. Set FLEET_SHARE_IMAGES=0 at a site to disable image sharing. Only Fleet administrators can open Admin centre → Container security.

The authenticated report contains one row per custom template or profile image digest at each hotel. It includes template and profile names, scan and feed times, operating system support, severity counts and the first three blocking findings. It excludes uploads, publisher keys, scanner errors, environment variables and network configuration. Built-in service probes and system image upgrades are separate. Hotel evidence is self-reported.

## Interpreting coverage

A pass requires a clear result, a supported OS, zero critical, high or unknown findings, a scan under 24 hours old and a feed under 72 hours old. Pending or failed scans do not pass. Scores use passing images divided by reported images, rounded down, counting a shared digest once per hotel. A stale heartbeat (three minutes), expired passing scan, offline scanner, simulated site, revoked key, placement change or empty inventory leaves a hotel unverified. Last known results during a scanner outage are for diagnosis only. The summary excludes unverified hotels and shows their count separately. Search covers hotel identity and the reported evidence, including sample findings. Status filters narrow the list.

## Remediation

1. At the hotel import a signed replacement through Services, complete independent local approval and wait for a passing scan.
2. In Fleet expand the hotel. Choose an approved template and a 15–480 minute window within 90 days. Review the digest, time zone and UTC time. Enter a ticket or reason.
3. A different MFA administrator reviews the change in Approvals within 30 minutes and before the start. Changes to authority or reviewed evidence require a new proposal. Up to eight open orders are allowed per hotel. Cancel an open window with a reason before rescheduling.
4. The Controller displays scheduled, due or overdue work under Image monitoring on subsequent reports. Notices expire locally after three minutes without refresh. Schedule changes never install software, open ports, stop processes or restart services. The site operator must check backups, arrange cutover and retain the rollback image and configuration.
5. Move the affected profiles to the approved digest, keeping their names. Retire unused blocked templates in Services. Retirement archives the template in the workload store's retired directory and keeps Docker data. Request a scan of the replacement after the window starts. A fresh passing result, absence of the old digest and matching profile assignments close the order automatically. Overdue orders remain visible until verified or cancelled. Verification covers inventory and scan evidence only. Test application readiness separately.

Review actions and closure are recorded in the audit log. The hotel view shows open and recent windows. Review records are tied to their window IDs.
