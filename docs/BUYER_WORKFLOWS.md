# Controller and fleet acceptance review

28 December 2026 · Local Chrome review

## Purchase recommendation

Approve a limited hotel pilot with a named support owner and a rollback plan. Keep the existing perimeter firewall and production casting service in place while testing. A hotel operator can now isolate a set of suspect devices and open the right workflow more quickly. A global replacement decision still needs evidence from actual hotel equipment, several brands and more than one support team.

See the [master gateway acceptance record](MASTER_GATEWAY_ACCEPTANCE.md) for the latest firewall, failover, casting and IPTV measurements and the remaining purchase conditions.

## Evidence and gaps

Nine frames per file were sampled locally from 13 reference videos. [The recording index](REFERENCE_REVIEW.md) includes approximate times. The comparison covers observable workflows and published product capabilities. There was no access to the vendors’ backends or comparative performance testing.

| Buyer question and reference | What changed in Aurora | Evidence still needed for a rollout |
|---|---|---|
| Can the front desk distinguish an unresponsive receiver from a session left by the last guest? The casting and backend analytics videos show pairing previews, device lists and usage charts. [SONIFI](https://www.sonifi.com/streaming/) documents checkout disconnects. [Nonius](https://noniussolutions.com/chromecast-hotel/) describes usage analytics. | [Live casting](http://localhost:3000/casting/live) labels each receiver within a room. Offline devices with cached app names and receivers waiting for cleanup no longer count as actively casting. Pending or overdue cleanup takes precedence and pauses remote controls in this view. Fleet shows coverage before trends and allows day selection by touch or keyboard. | Run consecutive stays across two physical rooms with Cast and AirPlay, PMS delays, a lost broker acknowledgement and a disconnected TV. Prove the next guest cannot inherit access. The live wall reflects the Chromecast service and cannot certify AirPlay isolation. |
| Can staff distinguish a source outage from a playback problem? The IPTV and headend recordings show service inventories and status. [Triveni StreamScope](https://trivenidigital.com/products/streamscope-xm-atsc3.0-stream-monitor.php) provides a broadcast monitoring benchmark for notifications and reporting. | [Channel lineup](http://localhost:3000/iptv/channels) joins source health and one-hour playback counters by channel ID. A failed check, an unmonitored feed, an absent backup and an actual switch are separate filters. A stale probe marks readings as historical. | Exercise each TV model, codec and radio path with a real headend. Capture time to decoded video and audible sound after an injected fault. A backup start alone does not establish a playback outage. |
| Can staff see whether guest Wi-Fi trouble is a cable, an upstream path, a plan or a missing reading? The network, MX, Meraki, UniFi, MikroTik, Eleven and Reiver recordings show port inventories, activity charts and DHCP configuration. [Eleven](https://www.elevensoftware.com/hubfs/Resources%20-%202023%20Website/Nomadix-Eleven-Guest-WiFi-Solution-NEW.pdf#page=2) describes central Wi-Fi management and performance dashboards. | [Ports](http://localhost:3000/network/interfaces) shows assigned function, speed and link state. [Guest devices](http://localhost:3000/gateway/devices) separates areas, missing samples and consumption above 90% of allowance. Selected sessions follow the session ID. Staff see when a selection spans hidden rows. Fleet separates faults from missing readings. | Repeat sign-in, roaming, voucher renewal and WAN failover with representative APs. Verify billed sessions against the PMS and measure support time for an operator who has never seen Aurora. |
| Can a network engineer review changes without misreading policy order? The FortiGate recording shows interfaces and settings. [Fortinet policy lookup](https://docs.fortinet.com/document/fortigate/7.0.13/administration-guide/497952/policy-views-and-policy-lookup) groups interface pairs. [Palo Alto Networks](https://docs.paloaltonetworks.com/ngfw/administration/monitoring/view-policy-rule-usage) documents rule usage. | [Firewall](http://localhost:3000/security/policies) now filters by path, service, list and disposition. Filtered rows preserve absolute positions and cannot be reordered until filters clear. Draft changes compare each displayed row to its running position. Existing usage counters stay bound to the running order. Fleet security highlights incomplete reports. | Validate policy equivalence, logging, active-session behaviour under HA and sustained inspection throughput on target hardware. This view does not measure security efficacy. A removed rule has no remaining row and should be reviewed in the full draft diff. |

## Local verification

- Rebuilt both web consoles. The controller runs against its existing local backend. The local fleet uses the dashboard compatible with its deployed API plus the shared UI changes. Existing credentials and databases were left intact.
- Scanned all 121 controller menu destinations and 20 fleet menu destinations at 390 and 1366 CSS pixels. Checked document overflow, content presence, browser errors, compact controls, controller section jumps and related link destinations. The additional controller widths tested on Line use and speed were 768, 1024 and 1440 pixels.
- Signed into a disposable fleet with MFA, registered a region and hotel, opened the hotel, exercised the casting, security and gateway filters, nine directory tabs at two scopes, and guest history. The test fleet was removed. An unconfigured VPN relay left My VPN unavailable. The simulator returned HTTP 503 for appliance-only backups and workloads.
- [Browser regression cases](../cms/tests/workflows.cjs) cover stale casting, checkout, combined search, policy position, reorder protection, stale probe data, radio editing focus and replacement Wi-Fi sessions. To repeat, use a simulated six-port property at localhost port 3000 with the sample radio channel. Make Chrome and playwright-core available to Node, supply local test credentials through ADMIN_USERNAME and ADMIN_PASSWORD, then run `node cms/tests/workflows.cjs`. The test supplies synthetic fault responses in Chrome and blocks API writes after login.
- The scope was navigation, layout, status and focused interactions. Destructive controls, every possible role, provisioning, physical hardware and the Aurora OS build were excluded.

## Pages checked

The counts below are visible navigation destinations. The two directory scopes and guest history were tested separately.


**Overview (1)**

[/](http://localhost:3000/)

**Review (4)**

[/review](http://localhost:3000/review) · [/review/automatic](http://localhost:3000/review/automatic) · [/review/browsers](http://localhost:3000/review/browsers) · [/review/decisions](http://localhost:3000/review/decisions)

**Casting (10)**

[/casting](http://localhost:3000/casting) · [/casting/live](http://localhost:3000/casting/live) · [/casting/quality](http://localhost:3000/casting/quality) · [/casting/chromecasts](http://localhost:3000/casting/chromecasts) · [/casting/paired](http://localhost:3000/casting/paired) · [/casting/meeting-rooms](http://localhost:3000/casting/meeting-rooms) · [/casting/discovery](http://localhost:3000/casting/discovery) · [/casting/rules](http://localhost:3000/casting/rules) · [/casting/landing](http://localhost:3000/casting/landing) · [/casting/troubleshoot](http://localhost:3000/casting/troubleshoot)

**Iptv (25)**

[/iptv](http://localhost:3000/iptv) · [/iptv/tvs](http://localhost:3000/iptv/tvs) · [/iptv/assignments](http://localhost:3000/iptv/assignments) · [/iptv/clone](http://localhost:3000/iptv/clone) · [/iptv/waiting](http://localhost:3000/iptv/waiting) · [/iptv/models](http://localhost:3000/iptv/models) · [/iptv/channels](http://localhost:3000/iptv/channels) · [/iptv/packages](http://localhost:3000/iptv/packages) · [/iptv/earlier](http://localhost:3000/iptv/earlier) · [/iptv/viewing](http://localhost:3000/iptv/viewing) · [/iptv/headend](http://localhost:3000/iptv/headend) · [/iptv/headend-channels](http://localhost:3000/iptv/headend-channels) · [/iptv/headend-cards](http://localhost:3000/iptv/headend-cards) · [/iptv/headend-output](http://localhost:3000/iptv/headend-output) · [/iptv/classes](http://localhost:3000/iptv/classes) · [/iptv/themes](http://localhost:3000/iptv/themes) · [/iptv/films](http://localhost:3000/iptv/films) · [/iptv/announcements](http://localhost:3000/iptv/announcements) · [/iptv/menus](http://localhost:3000/iptv/menus) · [/iptv/services](http://localhost:3000/iptv/services) · [/iptv/pages](http://localhost:3000/iptv/pages) · [/iptv/events](http://localhost:3000/iptv/events) · [/iptv/media](http://localhost:3000/iptv/media) · [/iptv/screens](http://localhost:3000/iptv/screens) · [/iptv/troubleshoot](http://localhost:3000/iptv/troubleshoot)

**Rooms (15)**

[/rooms](http://localhost:3000/rooms) · [/rooms/board](http://localhost:3000/rooms/board) · [/rooms/ready](http://localhost:3000/rooms/ready) · [/rooms/floors](http://localhost:3000/rooms/floors) · [/rooms/guests](http://localhost:3000/rooms/guests) · [/rooms/devices](http://localhost:3000/rooms/devices) · [/rooms/setup](http://localhost:3000/rooms/setup) · [/rooms/activity](http://localhost:3000/rooms/activity) · [/rooms/orders](http://localhost:3000/rooms/orders) · [/rooms/messages](http://localhost:3000/rooms/messages) · [/rooms/emergency](http://localhost:3000/rooms/emergency) · [/rooms/tablets](http://localhost:3000/rooms/tablets) · [/rooms/requests](http://localhost:3000/rooms/requests) · [/rooms/wake-ups](http://localhost:3000/rooms/wake-ups) · [/rooms/survey](http://localhost:3000/rooms/survey)

**Gateway (15)**

[/gateway](http://localhost:3000/gateway) · [/gateway/areas](http://localhost:3000/gateway/areas) · [/gateway/portals](http://localhost:3000/gateway/portals) · [/gateway/plans](http://localhost:3000/gateway/plans) · [/gateway/codes](http://localhost:3000/gateway/codes) · [/gateway/keys](http://localhost:3000/gateway/keys) · [/gateway/events](http://localhost:3000/gateway/events) · [/gateway/charges](http://localhost:3000/gateway/charges) · [/gateway/promotions](http://localhost:3000/gateway/promotions) · [/gateway/devices](http://localhost:3000/gateway/devices) · [/gateway/limits](http://localhost:3000/gateway/limits) · [/gateway/allowed](http://localhost:3000/gateway/allowed) · [/gateway/reports](http://localhost:3000/gateway/reports) · [/gateway/usage](http://localhost:3000/gateway/usage) · [/gateway/activity](http://localhost:3000/gateway/activity)

**Security (20)**

[/security](http://localhost:3000/security) · [/security/rating](http://localhost:3000/security/rating) · [/security/policies](http://localhost:3000/security/policies) · [/security/addresses](http://localhost:3000/security/addresses) · [/security/incidents](http://localhost:3000/security/incidents) · [/security/threats](http://localhost:3000/security/threats) · [/security/behaviour](http://localhost:3000/security/behaviour) · [/security/signatures](http://localhost:3000/security/signatures) · [/security/lists](http://localhost:3000/security/lists) · [/security/files](http://localhost:3000/security/files) · [/security/traffic](http://localhost:3000/security/traffic) · [/security/explore](http://localhost:3000/security/explore) · [/security/ssl](http://localhost:3000/security/ssl) · [/security/nat](http://localhost:3000/security/nat) · [/security/apps](http://localhost:3000/security/apps) · [/security/boundaries](http://localhost:3000/security/boundaries) · [/security/sd-wan](http://localhost:3000/security/sd-wan) · [/security/vpn](http://localhost:3000/security/vpn) · [/security/attacks](http://localhost:3000/security/attacks) · [/security/logs](http://localhost:3000/security/logs)

**Network (14)**

[/network](http://localhost:3000/network) · [/network/connected](http://localhost:3000/network/connected) · [/network/equipment](http://localhost:3000/network/equipment) · [/network/interfaces](http://localhost:3000/network/interfaces) · [/network/lines](http://localhost:3000/network/lines) · [/network/spare](http://localhost:3000/network/spare) · [/network/networks](http://localhost:3000/network/networks) · [/network/dhcp](http://localhost:3000/network/dhcp) · [/network/multicast](http://localhost:3000/network/multicast) · [/network/routes](http://localhost:3000/network/routes) · [/network/dns](http://localhost:3000/network/dns) · [/network/guest-test](http://localhost:3000/network/guest-test) · [/network/tools](http://localhost:3000/network/tools) · [/network/history](http://localhost:3000/network/history)

**System (17)**

[/system](http://localhost:3000/system) · [/system/report](http://localhost:3000/system/report) · [/system/availability](http://localhost:3000/system/availability) · [/system/reports](http://localhost:3000/system/reports) · [/system/timeline](http://localhost:3000/system/timeline) · [/system/automations](http://localhost:3000/system/automations) · [/system/monitor](http://localhost:3000/system/monitor) · [/system/services](http://localhost:3000/system/services) · [/system/server](http://localhost:3000/system/server) · [/system/backups](http://localhost:3000/system/backups) · [/system/hardware](http://localhost:3000/system/hardware) · [/system/pms](http://localhost:3000/system/pms) · [/system/location](http://localhost:3000/system/location) · [/system/alerts](http://localhost:3000/system/alerts) · [/system/users](http://localhost:3000/system/users) · [/system/audit](http://localhost:3000/system/audit) · [/system/cli](http://localhost:3000/system/cli)

**[Fleet](http://localhost:3080/fleet) (20)**

Hotels · Monthly report · Devices · Organisation · Standards · Casting · Guest Wi-Fi · Guest experience · Security · Gateways · Service quality · Availability · Alert rules · Automation · Bulk publish · System updates · Site access · My VPN · Users · Audit log
