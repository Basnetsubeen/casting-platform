# Hotel connectivity and service review

## Changes available for local testing

Open [Connection activity](http://localhost:3000/management?section=wifi-activity) in Operations → Guest Wi-Fi. Use the Wi-Fi and Casting selectors, choose 7, 14, 30 or 90 days, then select a day. A CSV includes both series. Counts are UTC days of retained property records. Refresh to pick up recent traffic. A session can include multiple visits. A pairing record begins after code validation. An attempt that ends in under 30 seconds is a troubleshooting lead. It cannot establish a playback failure or guest satisfaction. The aggregate CSV omits pass codes, usernames and network addresses.

For a function, an IT technician or administrator sets the total event bandwidth budget in Mbps. Enable code sign-in and provide an active plan. Front desk staff enter dates in the browser's time zone, name the event, choose the plan and preview a device count. Overlapping bookings consume downstream and upstream capacity independently. Issuing a pass checks capacity again in a serializable transaction. The resulting timed pass uses the existing portal and can be printed or revoked in Access codes. Guest access still depends on a commissioned gateway.

The budget is a planning limit for the event planner. Other shared passes are counted, but the regular code editor, later plan changes and edits to the budget can bypass the limit. No bandwidth is reserved on a switch or WAN. Account separately for normal guest traffic and backhaul headroom. Avoid entering guest details in event names.

[Service containers](http://localhost:3000/management?section=service-containers) provides private, per-service controls. See the [deployment guide](SERVICE_CONTAINERS.md).

## Reference review

I sampled the 4 minute 48 second desktop recording at six-second intervals. The table records approximate observations. No screenshots, site records or configuration credentials from the recording belong in the deployment.

| Recording | Observed workflow | Product decision |
| --- | --- | --- |
| 00:00–00:48 | Property hierarchy, authentication clients, plans | Keep scoped fleet access. Add a separate FreeRADIUS process with its own health check. Commission NAS clients individually. |
| 01:06–02:08 | Branded sign-in and gateway network policy | Reuse the existing portal editor and gateway rollback. Next, add a staged VLAN and portal acceptance test before bulk rollout. |
| 02:12–03:06 | Payment providers, loyalty and templates | Defer live billing and membership until sandbox credentials, consent, settlement and reversal rules are available. |
| 03:18–04:48 | Daily activity, VLAN reports, bandwidth and exports | Combine property Wi-Fi and casting activity with capacity planning. Scheduled delivery and fleet-wide usage aggregation are separate follow-ups. |

Public product descriptions informed the comparison. [Eleven](https://www.elevensoftware.com/) covers guest connectivity across properties. [Nomadix](https://nomadix.com/nomadix-hotel-portal/) describes portal management and reporting. [SONIFI](https://www.sonifi.com/streaming/) describes the pairing experience. [Nonius](https://noniussolutions.com/it/2023/01/19/track-streaming-services-usage-with-the-new-nonius-cast-cloud-managed-solution/) describes streaming analytics with occupancy context. [MikroTik](https://help.mikrotik.com/docs/spaces/ROS/pages/84901929/Container) explains the risks of adding third-party workloads to a router.

Our approach connects event demand forecasting to real guest pass issuance and puts service health next to property operations. Vendor pages cannot establish which features competitors lack. Prioritise measuring time to first playback, correlating failures with WAN or receiver outages, and obtaining an accurate occupied-room denominator before ranking properties. Verify each measure against a physical TV and an authorised test PMS before treating it as a service commitment.
