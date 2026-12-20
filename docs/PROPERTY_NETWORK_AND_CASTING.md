# Property networks and casting

## Gateway and ports

Open **Configuration → Gateway & ports**. Save a draft and review the generated policy before applying it. Keep the management path available while confirming an appliance change. The existing trial and automatic revert workflow covers the new fields. Localhost uses the simulator. Its preview does not configure the host network.

- Each LAN, management and IPTV access network and each tagged IPTV network can have a separate DHCP pool and lease. Only enable a pool if this appliance should serve DHCP on that segment. The first usable address belongs to the gateway. Trunk tags remain TV networks with TV access rules.
- The guest interface has a separate dnsmasq scope. Customising its range and lease leaves one DHCP owner. When customisation is off, automatic guest DHCP remains enabled. Deploy the matching portal service and network service together.
- **Firewall** lets staff reuse named IPv4 address lists and populate a rule from a service preset. The rule stores the actual protocol and port. An allow from management stays inside the selected PMS, LAN or IPTV subnet. WAN blocks require an enabled internet path. Existing sessions may continue.
- **Pre-login HTTPS passthrough** permits TCP 443 to explicit public IPv4 addresses on the guest WAN path before authentication. Leave it blank unless a dedicated endpoint is needed. Shared IPs permit access to all services on that address and port, outside plan limits. This does not open other room networks. Wi-Fi plans and per-device shaping still govern authenticated clients.
- **Routing** can distribute traffic for a static destination across two on-link routers with equal weights using [networkd multipath routes](https://man7.org/linux/man-pages/man5/systemd.network.5.html). Both routers need a usable path. Keep next hops outside DHCP pools. This feature has no health probe or automatic withdrawal. A single WAN and single captive interface are still required. The fenced active/passive VM pair in `os-image/ha` covers appliance ownership separately.

## Wi-Fi welcome pages

Open **Configuration → Portal design → Style → Network-specific pages**. Add up to 32 source networks, each with its own name, headline, copy, layout, theme and colour. Preview each before saving. For a guest network of 10.10.20.0/24 and a lounge range of 10.10.20.128/25, the lounge design wins for 10.10.20.150. Unmatched clients see the property default.

Match on the address visible to the backend. Verify this with a guest device before rollout. If a proxy hides source addresses, or if DHCP assigns arbitrary addresses to guests on the same network, these pages cannot identify a floor or SSID. The selection changes presentation only. Sign-in, plans and speed limits remain property-wide. The public response omits the list of designs. Fleet design patches preserve local selectors.

## Casting and reporting

Open **Operations → Casting page**. Choose the heading and either a full-height pairing panel or an instruction banner. Add up to 16 active library photos or videos or use public HTTPS media URLs. Use URLs without private data or credentials. TVs must be able to play each selected codec. Adjust the order, duration (4–180 seconds), logo, colours, fallback image and instruction steps. Preview before saving. The preview conceals the live pairing code. Playback is muted and skips broken assets. The guide can be paused. Reduced-motion displays use a static image where available.

Open **Operations → Cast controller** for 7, 14 or 30 UTC days, day drill-down, CSV and paired TV check-ins. A five-minute gap is marked overdue. Unknown means no check-in time. A check-in measures TV app contact. It does not establish receiver or display hardware health.

- Pairings count new sessions. TV menu selections come from authenticated paired TVs. These are separate from streaming app starts. Daily usage counters use 32 rotating slots and contain no room, title or guest identifier. Counts reflect received events and retries can overcount.
- Optional receiver integration requires an independent random secret of at least 32 characters in the backend process environment as `CAST_APP_REPORT_TOKEN`. Pass it only to the trusted broker and backend via the deployment secret manager. Keep this endpoint on a protected server-to-server route over HTTPS. Leave the secret unset to disable receiver reports. Never put it in the TV bundle.
- For each confirmed app start send one authenticated POST to `/api/casting/app-start` with a Bearer token and JSON fields `guestSessionId` (the active 16-character session ID) and `application`. Accepted categories are YouTube, Netflix, Prime Video, Disney+, Spotify, Apple TV, Mirroring and Other. A successful report returns 204. Unknown or expired sessions return 409. Do not infer app identities from DNS or pairing traffic.

## Local verification

The 21 December 2026 QA run used a disconnected Aurora guest, a temporary database and synthetic receivers. Generated firewall and dnsmasq files passed native checks. An isolated client obtained a lease, reached the listed HTTPS host and was blocked on another host and another port. Unit tests checked TV VLAN scope generation, multipath route rendering, invalid lists, destination boundaries and subnet preference. Real switch tagging, forwarding through two live routers, HA cutover with the new scopes and a production broker remain deployment tests. These changes are newer than the signed 1.3.4 QA bundle.
