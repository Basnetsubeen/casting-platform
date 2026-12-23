# Security gateway: draft design

Status: built on branch `security-gateway`. How it works today, the vendor comparison and the limits are in [SECURITY_GATEWAY.md](../../SECURITY_GATEWAY.md). Not built from this design: the mirrored port and the hub totals.

## Goal

Add security as a platform service beside casting, IPTV and guest Wi-Fi: block or allow applications, detect and stop attacks, and show what each hotel's network is facing.

## What exists today (read from the code)

- `network-config-service/src/plan.ts` allows port rules only: from, to, protocol, port, accept or drop, with optional address lists. Nothing recognises applications.
- `portal-service/src/generators.ts` drops unsigned guests at forward priority -10 and sets a packet mark (`SITE_MARK`) for sign-in websites. Any new marks must not clash with it.
- `portal-service` already uses dnsmasq `nftset`, so names can fill firewall address sets.
- The appliance image has no packet inspection engine.
- Guests get per-device speed limits. Inspection must not bypass them.

## Proposed shape

| Part | Proposal |
|---|---|
| Where it runs | Inside the gateway, on traffic between networks and the internet. It protects every port, so it needs no port of its own |
| Optional port | A spare port can receive a switch's mirrored traffic, to watch devices that never cross the gateway. Watch only |
| Engine | An open-source inspection engine (Suricata is the first candidate) fed from nftables |
| Application control | Allow or block by application or category, for each network, using DNS names, TLS and QUIC names, and engine detection |
| Attack blocking | Start in watch mode. Staff turn on blocking after reviewing results |
| If the engine stops | Guest internet keeps working and an alert is raised, unless the hotel chooses to block. Show inspection as down, never healthy |
| Console | A Security page in the hotel console, with totals for each hotel on the hub |

## Limits to state plainly

- Most traffic is encrypted. Reading inside it needs a hotel certificate on the device, which is not acceptable for guests' own devices. Guest control relies on names, addresses and behaviour. Decryption is possible only for hotel-owned, managed devices.
- Encrypted Client Hello, private DNS and VPNs hide names. A hotel can block them, but that also breaks honest uses.
- No product blocks every risk. Network inspection does not replace endpoint protection on staff computers.
- Reports must hold no guest names or browsing history.

## Order of work

1. Finish the vendor and engine comparison, including the package version in Debian 12 and rule licences for commercial use.
2. Application block and allow rules, with tests on real traffic.
3. Inspection engine in watch mode, then blocking, with a stop and overload test.
4. Console and hub screens.
5. Device risk: combine device identity from [device setup](2026-12-23-device-setup-design.md) with alerts, and isolate a risky device.
6. Measure throughput with inspection on, then write the hardware specification. Buying hardware before that is a guess.
