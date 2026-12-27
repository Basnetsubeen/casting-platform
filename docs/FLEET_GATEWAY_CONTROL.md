# Fleet firewall control and guest isolation

## Deployment boundaries

The controller stores the desired policy in the existing fleet database. Each opted-in property uses its authenticated outbound reporting connection to retrieve the effective policy for its organisation path. The property keeps a local copy for restart and disconnected operation. The security service compiles nftables rules for that site's interfaces. The controller does not take over packet forwarding.

Upgrade the fleet API, site backend, security service, network configuration service, portal service, casting proxy and CMS together. Apply the backend Prisma migrations including `20270105100000_guest_isolation`. Configure a unique proxy secret at both ends. Keep the portal control socket private. Preserve guest source addresses at both the API and casting proxy. Confirm that the site's guest subnet policy covers every guest network.

## Publish a firewall ruleset

1. Open **Fleet → Hotels → Standards** and choose the smallest pilot group. Add a named group of IPv4 addresses or aligned networks, with prefixes from /8 through /32. Each level accepts up to 12 groups, each with 64 addresses and 12 rules.
2. Select a traffic direction and optional TCP or UDP destination port. Begin with **Count only**. Inspect the inherited preview and the number of hotels before saving. Rules at lower levels can add restrictions. They cannot override a higher-level block.
3. Review the site's nftables counters in `inet hotelgw_security`. Guest and hotel rules match destinations on ingress before transparent proxying, excluding local addresses. Hotel rules cover corporate, LAN, IPTV, PMS and trunk traffic. WAN rules match the source of new forwarded connections and the original public destination port. Counters reset on table reload. A count rule lets evaluation continue.
4. Switch the reviewed rule to **Block** and verify status before expanding the pilot. A site can report a failed install or removal and retry. A report older than three minutes is stale. An older controller without the firewall capability cannot fetch a firewall-bearing standard. Verify site versions before the rollout.
5. The security worker checks for missing fleet rule markers during its ordinary 30-second cycle. This repairs missing rules and tables. It cannot prove the real packet path or detect every alteration to a set's contents. Verify data-plane behaviour separately.

Use the hotel's **Security → NAT** for per-line source NAT, one-to-one mapping and port forwarding. Ordinary internet access uses masquerading when enabled. These settings depend on the property's public addresses, routing and port assignments. Use the opt-in [fleet routing workflow](LIVE_ROUTING.md) for a timed change to one property from head office.

## Command line

In `backend`, set `AURORA_FLEET` to the fleet API HTTPS origin and supply `AURORA_TOKEN` through the operator's secret manager. Use a short-lived administrator session. HTTP is limited to literal loopback addresses. The client refuses redirects. The following commands are for an authorised pilot. Replace `UNIT` with its organisation ID.

```sh
npm run --silent auroractl -- get UNIT > candidate.json
# Edit the firewall array. Preserve the unit, version and seen fields.
npm run --silent auroractl -- diff candidate.json
npm run --silent auroractl -- apply candidate.json > rollback.json
npm run --silent auroractl -- status
# To undo this change after reviewing the diff
npm run --silent auroractl -- diff rollback.json
npm run --silent auroractl -- apply rollback.json > redo.json
```

An example `firewall` array follows.

```json
[
  {
    "name": "Guest mail",
    "addresses": ["192.0.2.0/24"],
    "rules": [{"zone":"guest","protocol":"tcp","port":25,"action":"count"}]
  }
]
```

A successful write returns a rollback manifest bound to the saved revision. If another administrator edited the standard, retrieve the current revision and review again. A successful write confirms that the hub accepted the policy. Check the next property reports for enforcement. The status summary includes all counts and up to 200 sites behind. Firewall changes record the operator, organisation unit and revision in the audit log.

## Site network tools

**Network → DHCP** supports guest ports and guest VLANs. Select relay and one or two fixed IPv4 addresses on the directly connected staff network outside its DHCP pool. Both servers receive requests. Local pool settings are retained but inactive. Configure the upstream scope, a return route to the relay address, gateway, DNS, captive portal option and renewal handling. Test renewal as well as first assignment. The implementation uses [dnsmasq DHCP relay](https://thekelleys.org.uk/dnsmasq/docs/dnsmasq-man.html). A full proxy for all renewal traffic needs additional server support. External leases are unavailable to local lease monitoring.

**Network → Routes** can generate a downloadable FRRouting candidate for an active private transit LAN without a served pool. BGP imports are exact prefixes with explicit denies, a prefix limit and no exports by default. Select other private LANs or explicitly redistribute exact imported routes for export. BGP, OSPFv2, RIPv2 and EIGRP can run together over up to eight authenticated peer tunnels. Assign separate peer groups for redistribution. EIGRP can only supply redistributed routes. Use Fleet → Bulk publish → NAT & routing to deploy site-specific changes with timed trials. On a provisioned gateway, stage the peer and use the normal timed gateway review to activate it. See [live routing and verification](LIVE_ROUTING.md) for transit requirements and the limits of protocol authentication.

## Guest isolation

Every monitor cycle checks active room assignments, current room codes, Wi-Fi sessions, local DHCP leases, casting receivers and issued HLS tickets. The property checks the Wi-Fi session on each phone playlist and segment request. A shared voucher authenticates the device without asserting a room. A valid TV code is still required for pairing. A meeting room can admit a hotel guest from another room under the meeting event gate.

Conflicting grants are ended by session ID. The property requests a Wi-Fi allowlist refresh and drops invalid viewing tickets. A duplicate receiver blocks casting until staff correct the mapping. Suspect requests alone cannot disconnect the legitimate guest. The system records a short room label and reason, suppresses repeats for one minute and keeps evidence visible to the alert monitor for ten minutes. Critical isolation events bypass the normal first-email delay when hotel mail is configured. Check the monitor and the current gateway allowlist after containment.

Missing lease evidence generates a coverage warning. It does not prove a conflict. Use switch and access point isolation, VLAN controls and the approved receiver broker for direct device traffic. The monitor cannot inspect unmanaged peer-to-peer traffic, terminate native receiver playback outside the proxy, or enforce a ticket on raw multicast.

## Pilot checks still needed

On disposable appliances, verify the migration against an existing stay, two-room proxy and HLS playback, DHCP lease changes, firewall counters before and after DNAT, removal during an outage, and recovery after reboot. Check rejection of a stale manifest and a mismatched policy revision. Confirm real staff mail delivery and verify upstream DHCP renewal. Keep an independent management path during network testing.
