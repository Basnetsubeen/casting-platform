# Security gateway

App control and threat blocking for every network that reaches the internet through the appliance. Open **Security → Threat protection** and **Security → Apps and websites**. It needs the network permission. Everything is off until staff turn it on.

## What staff can do

| Feature | What it does |
|---|---|
| Block apps | Blocks chosen apps (43 in 10 groups) and up to 500 websites on one network. Other networks keep working |
| Allow only | Lets a network use only the chosen apps and websites, plus the checks phones and computers make to confirm they are online |
| Threats, report only | Lists attacks and devices that behave as if infected. Blocks nothing. Start here for a week |
| Threats, block | Also stops traffic that matches a serious threat rule |
| Isolate a device | Cuts one device off the internet for a set time. It can be automatic for serious, high-confidence signs of infection (60 minutes) |
| If inspection stops | Internet continues, which is the default, or stops |

The page shows app totals for each network, never which device used an app. Threat reports name the device, because staff must be able to find it. They are kept for 7 days on the appliance.

## How it works

It needs no port of its own. The firewall sends the start of each internet connection to an inspection engine, [Suricata](https://docs.suricata.io/en/latest/setting-up-ipsinline-for-linux.html) 8.0.9, built from its checked source release. Once the engine has read what it can, the kernel forwards the rest directly. That covers encrypted connections after their first messages and other long flows after about 1 MB.

- `security-service` runs as root, owns the nftables table `inet hotelgw_security`, writes the engine's rules and tests them before use.
- `security-engine` reads hostile traffic, so it runs as its own user with one network power. It runs only while a check is on.
- Threat rules come from the [ET Open set](https://rules.emergingthreats.net/open/suricata-7.0.3/LICENSE) once a day over HTTPS. Only BSD-licensed rules are used. Rules that write files, run scripts or use address lists from other sources are left out.
- The service monitor shows **Traffic security**. Off and starting show as unknown, never healthy.

## How leading firewalls do it

From public documentation only. No vendor firmware was taken apart.

| Product | Method | Here |
|---|---|---|
| [Palo Alto App-ID](https://docs.paloaltonetworks.com/ngfw/administration/app-id/app-id-overview) | Signatures, optional decryption, decoders, then behaviour. Unknown traffic is its own category | Names and protocol detection. An allow-only network refuses unknown traffic |
| [FortiGate](https://docs.fortinet.com/document/fortigate/7.4.4/administration-guide/505842) | Certificate inspection reads the start of an encrypted connection. Deep inspection decrypts with a certificate installed on each device | The first method only. Guests' own devices must not get such a certificate |
| [Juniper Encrypted Traffic Insights](https://www.juniper.net/documentation/us/en/software/atp-cloud/atp-cloud-admin-guide/topics/concept/atp-cloud-encrypted-traffic-insights-overview.html) | Finds threats from certificates and connection patterns, without decrypting | Threat rules that match certificates and names. No connection scoring |
| [Meraki MX250](https://documentation.meraki.com/SASE_and_SD-WAN/MX/Product_Information/Overviews_and_Datasheets/MX250_Datasheet) | Its own detection and prevention rules, managed from the cloud | Suricata, managed from the hotel console |

## Limits

- It cannot read inside encrypted traffic, which is most of it. No product can without a certificate on the device.
- VPNs, private DNS and Encrypted Client Hello hide names. **Hidden traffic** can be blocked, but that also breaks honest uses.
- No product blocks every risk. This does not replace protection software on staff computers, such as Microsoft Defender, or a central log system such as Microsoft Sentinel. It has no connection to either yet.
- Traffic between devices on the same network does not cross the gateway, so it is not seen.
- Apps change their names. The list in `security-service/src/catalog.ts` needs upkeep.
- New rules apply to new connections. A video that is already playing continues.
- The daily rule download is protected by HTTPS, not by a separate signature.

## Tests

```bash
cd security-service && npm test && npm run build && bash test/packets.sh
```

`packets.sh` runs the real units on systemd in two containers and sends real traffic through them: TLS, QUIC, HTTP, hidden names, look-alike names, attacks, an engine crash, service restarts and automatic isolation. All 52 checks passed on 2026-12-23 with 26,754 threat rules. The engine used 719 MB.

`bash test/packets.sh speed` measures throughput. Results and sizing are in [HARDWARE.md](HARDWARE.md).
