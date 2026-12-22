# Property networks and casting

## Gateway and ports

Open **Configuration → Gateway & ports**. Save a draft and review the generated policy before applying it. Keep the management path available while confirming an appliance change. The existing trial and automatic revert workflow covers the new fields. Localhost uses the simulator. Its preview does not configure the host network.

- Each LAN, management and IPTV access network and each tagged IPTV network can have a separate DHCP pool and lease. Only enable a pool if this appliance should serve DHCP on that segment. The first usable address belongs to the gateway. Trunk tags remain TV networks with TV access rules.
- Each Guest Wi-Fi interface has a separate dnsmasq scope. Customising its range and lease leaves one DHCP owner. When customisation is off, automatic guest DHCP remains enabled. Deploy the matching portal service and network service together.
- **Firewall** lets staff reuse named IPv4 address lists and populate a rule from a service preset. The rule stores the actual protocol and port. An allow from management stays inside the selected PMS, LAN or IPTV subnet. WAN blocks require an enabled internet path. Existing sessions may continue.
- **Pre-login HTTPS passthrough** permits TCP 443 to explicit public IPv4 addresses on the guest WAN path before authentication. Leave it blank unless a dedicated endpoint is needed. Shared IPs permit access to all services on that address and port, outside plan limits. This does not open other room networks. Wi-Fi plans and per-device shaping still govern authenticated clients.
- **Routing** can distribute traffic for a static destination across two on-link routers with equal weights using [networkd multipath routes](https://man7.org/linux/man-pages/man5/systemd.network.5.html). Both routers need a usable path. Keep next hops outside DHCP pools. Those destination-specific routes stay fixed. Automatic health checks apply to the multi-WAN default route. The fenced active/passive VM pair in `os-image/ha` covers appliance ownership separately.

## Automatic WAN selection

Assign another unused port to **WAN uplink**. Give each provider a static IPv4 address, distinct connected network, gateway, DNS and a trusted TCP health endpoint reachable through that provider. A single WAN can still use DHCP. Choose a target beyond the gateway if upstream connectivity matters. An outage of that endpoint counts as a path failure. A successful TCP connection does not verify DNS, TLS or application content.

- Set both links to tier 1 for sharing. Weights of 3 and 1 aim for a 3-to-1 split across many independent routes. Linux hashes flows, so one transfer or a small sample can favour a single provider. Use tier 2 for a standby link. The lowest healthy tier wins.
- Aurora checks both the source IP and interface using a resident Python 3 sampler. Allow about four TCP connections per second per WAN to a nearby, stable endpoint. A round targets 250 ms between starts with a shared 350 ms timeout. Slow rounds finish before another starts. Scheduling, route updates and concurrent gateway edits can add delay.
- One successful check activates a new link. Loss of carrier or the configured source address withdraws it on the next sample. Two consecutive TCP failures withdraw an unresponsive path. Three consecutive successes readmit it. A sampler error keeps the last installed routes and triggers a retry. When every path fails, Aurora removes its managed default and keeps checking each provider.
- Changing the default route leaves local DHCP leases, Wi-Fi grants, casting sessions and local IPTV feeds in place. Existing Internet streams can reconnect if the public address changes. Services hosted upstream still require a working provider.
- Reserve IPv4 routing tables and rule priorities 12401 through 12406 and the main-table default with protocol 196 and metric 42 for Aurora. Avoid competing default routes. Preserve the management network. Use upstream-independent DNS reachable through both paths.
- Verify **Live topology** during the trial and confirm only after testing guest traffic. The map reads active interface state, negotiated speeds, counters, VLANs, DHCP scopes and WAN checks every four seconds. Rates are differences between samples. Counter resets and missing telemetry show a dash. Traffic drops are cumulative. The simulator displays configured connections only. History records changes to the set of routing paths.
- A new WAN or guest role now adds a segment. To move the only uplink, review addressing and all rules or routes referencing the old port before removing it. Internet block rules follow every provider.

## Guest separation and QoS

Give each guest port a different aligned IPv4 network from /16 to /27. Use the first usable address as its gateway. Guests on different ports cannot route directly to each other. Configure client isolation on the access points for guests on the same segment. DHCP advertises each segment’s own welcome URL and unsigned HTTP requests redirect there. Do not hide guest source IPs behind another NAT before the appliance.

Enable **Share a bandwidth budget** to set total signed-in download and upload limits separately for each guest interface. Device plans cap each direction. The download speed threshold selects the higher priority group in both directions when borrowing unused bandwidth. HTB and fair queuing separate clients, with a dedicated upload interface for each guest port. The budget excludes pre-login exceptions and control traffic. If a device’s queue fails to install, access stays blocked until reconciliation succeeds.

## Wi-Fi welcome pages

Open **Configuration → Portal design → Style → Network-specific pages**. Add up to 32 source networks, each with its own name, headline, copy, layout, theme and colour. Preview each before saving. For a guest network of 10.10.20.0/24 and a lounge range of 10.10.20.128/25, the lounge design wins for 10.10.20.150. Unmatched clients see the property default.

Match on the address visible to the backend. Verify this with a guest device before rollout. If a proxy hides source addresses, or if DHCP assigns arbitrary addresses to guests on the same network, these pages cannot identify a floor or SSID. Select all hotel sign-in options or restrict a network to access codes, room sign-in or the free plan. Enable the corresponding method and plan first. The backend enforces the same restriction when creating a session. Existing sessions retain their grants until revoked or expired. The hotel plan catalogue is shared. The public response omits the list of designs. Fleet design patches preserve local selectors.

## Casting and reporting

Open **Operations → Casting page**. Choose the heading and either a full-height pairing panel or an instruction banner. Add up to 16 active library photos or videos or use public HTTPS media URLs. Use URLs without private data or credentials. TVs must be able to play each selected codec. Adjust the order, duration (4–180 seconds), logo, colours, fallback image and instruction steps. Preview before saving. The preview conceals the live pairing code. Playback is muted and skips broken assets. The guide can be paused. Reduced-motion displays use a static image where available.

Open **Operations → Cast controller** for 7, 14 or 30 UTC days, day drill-down, CSV and paired TV check-ins. A five-minute gap is marked overdue. Unknown means no check-in time. A check-in measures TV app contact. It does not establish receiver or display hardware health.

- Pairings count new sessions. TV menu selections come from authenticated paired TVs. These are separate from streaming app starts. Daily usage counters use 32 rotating slots and contain no room, title or guest identifier. Counts reflect received events and retries can overcount.
- Optional receiver integration requires an independent random secret of at least 32 characters in the backend process environment as `CAST_APP_REPORT_TOKEN`. Pass it only to the trusted broker and backend via the deployment secret manager. Keep this endpoint on a protected server-to-server route over HTTPS. Leave the secret unset to disable receiver reports. Never put it in the TV bundle.
- For each confirmed app start send one authenticated POST to `/api/casting/app-start` with a Bearer token and JSON fields `guestSessionId` (the active 16-character session ID) and `application`. Accepted categories are YouTube, Netflix, Prime Video, Disney+, Spotify, Apple TV, Mirroring and Other. A successful report returns 204. Unknown or expired sessions return 409. Do not infer app identities from DNS or pairing traffic.

## Local verification

For the multi-WAN packet test, use a disposable QEMU Aurora appliance with external networking disconnected. Build the network and portal services. Stage both service directories (package.json, dist and Linux node_modules) and os-image/tests/multiwan under an empty /run/meridian. Run `unshare -nm --propagation private bash /run/meridian/os-image/tests/multiwan/check` as root in the VM. The harness creates a private router and four peer namespaces, translates generated networkd probe rules into kernel routes, uses the native firewall and traffic shaper, and runs its own dnsmasq and responder. It does not restart system services or exercise a persistent networkd boot. Use a fresh directory for each run.

On Aurora 1.3.3 the isolated packet test gave two clients leases on separate networks, returned different portal URLs and blocked unsigned internet traffic. After admission, both links carried requests. A provider outage left the Ethernet interface up. The second miss moved new requests to the other link. The recovered link rejoined on its third success. Higher-tier standby, individual sign-out, complete outage and recovery also passed. A 1 MiB download on a 4 Mbps plan took 2.33 seconds in this run. This is a functional test, not a throughput benchmark.

The 21 December 2026 QA run used a disconnected Aurora guest, a temporary database and synthetic receivers. Generated firewall and dnsmasq files passed native checks. An isolated client obtained a lease, reached the listed HTTPS host and was blocked on another host and another port. Unit tests checked TV VLAN scope generation, multipath route rendering, invalid lists, destination boundaries and subnet preference. Real switch tagging, forwarding through two live routers, HA cutover with the new scopes and a production broker remain deployment tests. These changes are newer than the signed 1.3.4 QA bundle.
