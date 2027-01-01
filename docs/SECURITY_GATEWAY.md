# Security gateway

App control and threat blocking for every network that reaches the internet through the appliance. Open **Security → Threat protection** and **Security → Apps and websites**. It needs the network permission. Everything is off until staff turn it on.

## What staff can do

| Feature | What it does |
|---|---|
| Block apps | Blocks chosen apps (561) and up to 500 websites on one network. Other networks keep working |
| Block categories | Blocks a whole kind of website, such as adult, games, torrents or AI, on one network. There are 21. **Always open** lists sites that stay reachable |
| Incidents | Joins everything one device did into one story, with a score, how far it got and what to do. Staff close it with a note |
| Threat lists | Up to 10 lists of harmful names and addresses from a provider or head office, fetched every six hours over HTTPS |
| Hidden data in lookups | Finds devices that send data inside name lookups, or that look up many made-up names. When blocking is on, the receiving name is blocked for a day |
| Floods | Limits new connections a second for each device, and for each visitor to a forwarded port |
| Allow only | Lets a network use only the chosen apps and websites, plus the checks phones and computers make to confirm they are online |
| Threats, report only | Lists attacks and devices that behave as if infected. Blocks nothing. Start here for a week |
| Threats, block | Also stops traffic that matches a serious threat rule |
| Isolate a device | Cuts one device off the internet, every hotel network and the gateway itself until someone lets it back in. It can be [automatic](#automatic-holds-and-review) |
| Approve new devices | On chosen staff, TV and private networks, a device nobody approved gets nothing but an address |
| Shut out attackers | Drops everything new from an internet address that attacks a forwarded service: 1 hour, then 6 hours, a day, a week and 30 days |
| Countries | Blocks traffic to and from chosen countries, on every network |
| Safe search | Locks strict results on Google, Bing and DuckDuckGo, and restricted YouTube, for guests |
| Decoy addresses | Unused addresses nobody should contact. A device that tries one is reported, and can be isolated |
| SSL inspection | Reads inside encrypted connections on hotel-owned networks. See below |
| Signatures | Changes what one signature or a whole category does |
| Your own signatures | Up to 200 written by staff or pasted from an advisory, in Suricata's format. The engine tests each one before it is saved |
| Device behaviour | Learns for a week what each hotel-owned device usually does, then reports a large upload, a new service or country, or a device that calls many others |
| Downloads | Stops chosen file types on each network: programs, scripts, Office files with macros, archives, disk images, Android apps |
| Downloaded programs | Knows every program and script by its fingerprint on hotel-owned networks. See [below](#downloaded-programs) |
| Live traffic | What each network uses now and over the last week, by app |
| Log export | Sends threats, alerts and staff changes to the hotel's own log server as JSON or CEF, over TLS, TCP or UDP |
| If inspection stops | Internet continues, which is the default, or stops |

The page shows app totals for each network, never which device used an app. Threat reports name the device, because staff must be able to find it. They are kept for 7 days on the appliance.

## Zones, hours and temporary access

**Security → Firewall policies → Zones, services and hours** holds names that policies use.

- **Zones** cover several networks. Guest and hotel networks can't share one.
- **Service groups** cover several ports, such as cameras or a Windows domain. Eleven come ready-made.
- **Hours** are days and times on the hotel's clock. Hours that pass midnight belong to the day they begin.

A policy or port forward can also end by itself, after an hour, a day, a week or at a chosen time. The appliance does this alone, so it works without the console or the hub. If the appliance stops checking the time, timed access closes within two minutes.

When a policy ends, is removed or is replaced by a block, the connections it had opened end too. Other connections stay up. Each connection carries a number for its policy, so connections opened before this version are not ended.

**Blocked lately** lists connections between hotel networks that no policy allowed in the last day. **Allow** drafts a policy for those two devices and that service only. Nothing changes until someone applies it. A policy can also list what it matched. Guests are never in either list.

A port range always goes to the same ports on the device.

### Names, VPNs and protection in a policy

- **Names on the internet** in an address list are looked up every minute. They work only in policies to the internet. A name shared by many websites opens or blocks those too. An address counts for an hour after it was last given, so a name that can't be looked up for longer stops matching.
- **The staff VPN and links to other hotels** can be either side of a policy, so staff who connect from outside reach only what a policy allows.
- **Protection** on an allow policy is **Look for threats in it**, also between two hotel networks, or **Don't inspect**. Looking for threats needs threat protection to be on and uses the server's processor. **Don't inspect** doesn't undo SSL inspection for websites that are already opened.

## Downloaded programs

**Security → Threat protection → Downloads → Programs people downloaded** lists each program and script that arrived on the staff and private networks you choose: its name, size, website, device and SHA-256 fingerprint. The file itself is never kept.

- **Block** stops that exact file on those networks from then on, whatever it is called. The last part never arrives, so the download fails. A device that already has the file keeps it.
- **Threat lists** can hold fingerprints as well as names, one on each line. A list set to **Block** stops what it names. When a list names a program that came in days ago, staff get a critical event with the device that has it.
- **Allow** lets through a file that a list blocks by mistake.
- **Look up** opens VirusTotal in your browser with the fingerprint only.

It is off at first. Whole downloads are read while it is on, which needs more processor time. Programs on encrypted websites are seen only where SSL inspection is on. Programs inside a zip file, from a USB stick or by email aren't seen. The list keeps 1,000 programs, and those nobody decided about for 90 days. Guests' downloads are never followed.

This is not a sandbox: nothing is opened or run to see what it does.

## Rating, review and stored traffic

- **Security rating** scores 18 checks out of 100 and lists what to fix first, with the points each fix adds. What can't be read is left out and shown as not known. With less than half known there is no score. The hub shows each hotel's newest score and the average over time under **Security**.
- **Firewall policies** marks policies that never apply, repeat another, open too much or that nobody has used for 30 days. It remembers use across restarts and network changes, and counts only the time it could watch. **Switch off** does what it says. **Limit to these** replaces a policy that opens everything with one for each service used in the last weeks, after at least 14 days and for up to eight services. Both change the draft only, and neither ever opens more than before. Unused policies that block are never offered. **Which policy decides?** answers for any two networks and a service, before saving.
- **Apps and websites → Apps nobody uses here** offers to block the apps a staff or private network has not used for 30 days, such as remote control and VPN apps. It needs traffic measuring and at least 14 days of it. It changes the draft only.
- **Traffic → Explore** keeps traffic by hour, app, country and network for 90 days, and by device on the hotel's own networks. Guest devices are never stored. Choose any row to narrow the rest down. It needs traffic measuring to be on.

## How it works

It needs no port of its own. The firewall sends the start of each internet connection to an inspection engine, [Suricata](https://docs.suricata.io/en/latest/setting-up-ipsinline-for-linux.html) 8.0.9, built from its checked source release. Once the engine has read what it can, the kernel forwards the rest directly. That covers encrypted connections after their first messages and other long flows after about 1 MB.

- `security-service` runs as root, owns the nftables table `inet hotelgw_security`, writes the engine's rules and tests them before use.
- `security-engine` reads hostile traffic, so it runs as its own user with one network power. It runs only while a check is on.
- Threat rules come from the [ET Open set](https://rules.emergingthreats.net/open/suricata-7.0.3/LICENSE) once a day over HTTPS. Only BSD-licensed rules are used. Rules that write files, run scripts or use address lists from other sources are left out.
- The service monitor shows **Traffic security**. Off and starting show as unknown, never healthy.

## Automatic holds and review

**Review** in the console lists what the platform stopped by itself. It stays stopped until someone decides, and each answer is kept with who gave it and why. **Review → Automatic actions** turns each one on. All start off.

| What happens | What the gateway does | Where it stops |
|---|---|---|
| A device talks to malware, scans a decoy, claims the gateway's address, hands out addresses, attacks the console, guesses casting codes, or reaches three stages of an attack | Cuts it off | 10 devices an hour and 3 for the same cause in a day. After that it only reports |
| An unapproved device joins a network that needs approval | Allows DHCP requests to the gateway and blocks other input and forwarding there | Guest Wi-Fi and the management network never wait |
| An internet address attacks a forwarded service | Drops everything new from it | The hotel's own connections to it continue |

- **The answers** are keep it out, let it back in, or let it in and never cut it off again. Threats from a trusted device are still reported.
- **Turning on approval** automatically approves devices visible in the gateway neighbour table on that interface and subnet, except isolated devices. Check the inventory before enabling it. Offline devices may need approval when they return. Toggling the policy off and on repeats this step.
- **New devices** can be approved for one hour or indefinitely in **Review**. Check the interface before deciding. Approval is tied to that interface, role, subnet and MAC. Changing the assignment or removing protection clears the grant. Refusing a device isolates it across eligible networks. To withdraw permission on just one network use **Review → Automatic actions → Approved devices → Revoke**.
- **Enforcement** uses an interface and MAC pair in nftables. Its timer expires temporary access even if the service stops. A restart uses the remaining time. Keep the appliance clock accurate. A pending firewall change means the previous rules may still be active. Check again after the automatic retry before reporting success.
- **Upgrade warning** — Old approvals contain only a MAC. They are discarded and networks already requiring approval stay protected. Schedule a maintenance window with separate management access and an inventory of authorised devices. Upgrade the security service, backend and console together. Expect interruptions until staff reapprove devices as they reconnect. Old review requests must be refreshed.
- **Guest devices** can be set to come back after one hour, for hotels with nobody on duty at night.
- **Someone is told** through the usual alert emails and the hub. Those never name a device or an address.

What it can't do:

- A device that copies an approved device's hardware address on the same network gets past approval. Keep Wi-Fi passwords and locked switch ports. The hotel's own devices can [sign in with a name](PROPERTY_NETWORK_AND_CASTING.md#devices-that-sign-in-with-a-name-8021x) instead, which a copied address doesn't get past.
- Where DHCP is off on a network, another address server is expected there. A false one on that network goes unnoticed.
- An attacker on the same network can send traffic with another device's hardware address and get that one cut off. Add devices that must never stop to **Never cut off**.
- The gateway can't stop two devices on the same switch or access point from reaching each other. Turn on client isolation there.

`bash test/packets.sh defend` checks this with real traffic, including an impostor DHCP server and a device that claims the gateway's address.

## Incidents, lists and hidden data

- **Incidents.** Events from one device less than a day apart are one incident. The stages are named as in MITRE ATT&CK, from the signature itself where it says so. The score rises with the worst event, with anything that got out, and with each further stage. An incident that starts again after it was closed opens again.
- **Threat lists.** There is no built-in list from another provider, because the free ones we checked limit commercial use. Check the terms of any list you add. Each list holds up to 200,000 entries. Hotel networks and ranges wider than 16 million addresses are never taken from one.
- **Hidden data.** 60 long, different lookups under one name within five minutes count as hidden data. 15 made-up names within ten minutes count as a sign of infection. Names stay in memory for minutes and only the receiving name is kept.
- **Categories.** The names come from the [v2fly list](https://github.com/v2fly/domain-list-community) (MIT licence), built into the release. They are updated only with a new release.

## Device behaviour and your own signatures

**Device behaviour** (Security, Threat protection) needs **Live traffic**. It learns staff, private and hotel-system devices only. Guests, TVs and phones that change their address are never learned. A device is judged against its own past, so an unusual upload is several times its own normal, not a fixed size. Each finding is reported once, then counts as normal, and joins the device's incident. Reports only: it never blocks.

**Your own signatures** (Security, Threat protection, Signatures) work even when threat protection is off. Report first, block later. Inside encrypted connections only the website's name can be read unless SSL inspection is on. `bash test/packets.sh own` checks both with the real engine and real traffic.

## SSL inspection

Off until staff choose a network. The hotel gets its own certificate authority, and every device on that network must install its certificate. Without it, sites show a warning.

- **Guest and TV networks can never be opened.** The service refuses, whatever the console sends.
- Sites can be left closed, such as banking and health. Apps that accept only their own certificate stay closed.
- QUIC is refused on an opened network, so browsers fall back to a connection that can be read.
- The opened traffic then goes through the same signatures, app rules and download rules.

Limits: IPv4 only. A client that speaks only HTTP/2 is read, but gets no block page and no match by file name. A device could claim the name of a closed site to stay closed.

### Your company's own certificate authority

If your computers already trust a certificate authority of yours, such as Active Directory Certificate Services, let it sign this gateway's certificate. Then there is nothing to install on them.

1. Under **Security → SSL inspection → Your company's own certificate authority**, choose **Download request**.
2. Have your certificate server sign it as a subordinate certificate authority. On Windows Server, choose the Subordinate Certification Authority template and download the result as Base-64.
3. Choose **Upload signed certificate**. If your authority is itself signed by another, put its certificate in the same file.

- The key is made on this gateway and never leaves it, so there is no key to email or upload. A file that holds a private key is refused.
- The gateway refuses a certificate that isn't from its own request, may not sign others, isn't allowed for websites, or ends within 30 days. The current one stays in use until a good one arrives.
- Inspected connections restart once when it changes. Devices that trusted only the previous certificate stop accepting websites.
- **Review** reminds you 30 days before the certificate ends, while inspection is on. To renew, download a new request.
- **Replace certificate** goes back to one made here.

Limits: tested with certificates signed by OpenSSL, not with a real Windows certificate server. The gateway signs websites with P-256 keys, which every current device accepts.

Log export over UDP can lose messages, and TCP can lose the last few when the link drops. An alert that reopens is not sent again.

## How leading firewalls do it

From public documentation only. No vendor firmware was taken apart.

| Product | Method | Here |
|---|---|---|
| [Palo Alto App-ID](https://docs.paloaltonetworks.com/ngfw/administration/app-id/app-id-overview) | Signatures, optional decryption, decoders, then behaviour. Unknown traffic is its own category | Names and protocol detection. An allow-only network refuses unknown traffic |
| [FortiGate](https://docs.fortinet.com/document/fortigate/7.4.4/administration-guide/505842) | Certificate inspection reads the start of an encrypted connection. Deep inspection decrypts with a certificate installed on each device | Both. Deep inspection is for hotel-owned networks only, because guests' own devices must not get such a certificate |
| [Juniper Encrypted Traffic Insights](https://www.juniper.net/documentation/us/en/software/atp-cloud/atp-cloud-admin-guide/topics/concept/atp-cloud-encrypted-traffic-insights-overview.html) | Finds threats from certificates and connection patterns, without decrypting | Threat rules that match certificates and names. No connection scoring |
| [Meraki MX250](https://documentation.meraki.com/SASE_and_SD-WAN/MX/Product_Information/Overviews_and_Datasheets/MX250_Datasheet) | Its own detection and prevention rules, managed from the cloud | Suricata, managed from the hotel console |

## Countries and safe search

- A country means where an address is registered, not where the server stands. Large services use addresses from many countries.
- The address file is about 55 MB. It is only fetched when a country is chosen. Set `SECURITY_COUNTRIES_URL` to use a mirror.
- Safe search answers name lookups with the safe address. Encrypted DNS on its usual port is refused on those networks. A VPN, or DNS hidden inside web traffic, still avoids it unless **Hidden traffic** is blocked too.

## One device with its own public address

**Security → NAT and port forwarding → One-to-one addresses** gives a phone system or property server a public address from your provider's block, in both directions. Nothing answers from outside until you list ports. Leave **Allowed from** empty only if anyone may connect. With two internet lines the device keeps to the line of its address, unless a line rule for its network says otherwise. If SSL inspection covers that network, inspected connections leave with the network's address instead, so leave the partner's website out of inspection.

## Limits

- On guest and TV networks it cannot read inside encrypted traffic, which is most of it. No product can without a certificate on the device.
- VPNs, private DNS and Encrypted Client Hello hide names. **Hidden traffic** can be blocked, but that also breaks honest uses.
- No product blocks every risk. This does not replace protection software on staff computers, such as Microsoft Defender, or a central log system such as Microsoft Sentinel. **Log export** can feed one. Delivery to a real TLS log server has not been tried.
- Traffic between devices on the same network does not cross the gateway, so it is not seen.
- Apps change their names. The lists in `security-service/src/catalog.ts` and `library.ts` need upkeep. A category covers known names only, so a new or rare website may not be in one.
- There is no sandbox that opens unknown files, no connection scoring and no protection program on staff computers. Leading firewalls sell these as cloud services.
- New rules apply to new connections. A video that is already playing continues.
- The daily rule download is protected by HTTPS, not by a separate signature.

## Tests

```bash
cd security-service && npm test && npm run build && bash test/packets.sh
```

`packets.sh` runs the real units on systemd in two containers and sends real traffic through them: TLS, QUIC, HTTP, hidden names, look-alike names, attacks, an engine crash, service restarts and automatic isolation. All 52 checks passed on 2026-12-23 with 26,754 threat rules. The engine used 719 MB. On 2026-12-25 the longer set (`fence`, `apps`, `threats`, `tls`, `files` and `guard`) passed 150 checks. Speed was not measured again with the longer app list.

`bash test/packets.sh speed` measures throughput, and `tls-speed` measures SSL inspection. Results and sizing are in [HARDWARE.md](HARDWARE.md).

### Offline device admission drill

From the security-service directory with development dependencies installed, run `node --import tsx test/packets/admission.mts <empty-output-directory>`. Copy the resulting three .nft files and [admission.sh](../security-service/test/packets/admission.sh) to a disposable Linux VM with no external NIC. Use an isolated boot with `init=/bin/bash`, mounted /proc and /sys, writable temporary storage, nftables, iproute2 and Python 3. Run `bash admission.sh` from the fixture directory inside that VM only. It changes forwarding and creates virtual interfaces, namespaces and listeners. Discard the VM afterwards.

The same client MAC appears on two links. Check access to both the gateway and a routed test server before enabling approval. With the ongoing grant, only the TV link should work. It should stop working after revocation, reopen for the five-second test grant, then close without any controller running. The short test duration replaces the normal hour in the fixture. The link named vlan30 is a virtual Ethernet pair. This drill does not exercise a physical tagged trunk.
