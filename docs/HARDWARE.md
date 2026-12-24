# Appliance hardware

What to buy to run every service on one appliance: casting, IPTV, guest Wi-Fi, gateway and [security](SECURITY_GATEWAY.md). Nothing has been ordered or tested on this hardware. Prices are in US dollars, before tax and shipping, as seen on 2026-12-23. Check them before ordering.

## What the software needs

| Need | Why |
|---|---|
| Six Ethernet ports at most | The software names `port1` to `port6`. More ports stay unused |
| Intel network chips | i226 and X710 work with the current image. It also has the drivers for Realtek chips, for trying it on a spare computer |
| x86-64 processor with SSSE3, at least 8 threads | The inspection engine uses half the threads, up to eight |
| 32 GB memory | The engine may use 3 GB, TV conversion 10 GB and pausing live TV 3 GB. 16 GB is enough without TV conversion |
| 1 TB NVMe disk with good endurance | Two system slots, database, images and logs |
| TPM 2.0 | Unlocks the encrypted data disk. See [APPLIANCE_SECURITY.md](APPLIANCE_SECURITY.md) |

## Options

| | Standard | Large |
|---|---|---|
| Model | [Protectli VP6670](https://protectli.com/product/vp6670/) | [Supermicro SYS-110D-8C-FRAN8TP](https://store.supermicro.com/us_en/iot-edge-embedded-sys-110d-8c-fran8tp.html) |
| Processor | Core i7-1255U, 12 threads | Xeon D-2733NT, 16 threads |
| Ports | 4 × 2.5 Gb copper, 2 × 10 Gb SFP+ | 4 × 1 Gb, 2 × 10 Gb copper, 2 × 25 Gb SFP28. Six usable |
| Extras | Small, one power supply | Rack server, two power supplies |
| Internet to plan for | Up to 2 Gbps | Up to 2.8 Gbps |
| Price | $919 without memory or disk | From about $3,876 |
| Status | Recommended for the first test unit | Needs a port map first |

**The speeds are planning figures, not measurements.** They multiply the engine's queues (six and eight) by about 350 Mbps each, from an [older study](https://www.netdevconf.info/1.1/proceedings/papers/Suricata-IDPS-and-its-interaction-with-Linux-kernel.pdf) that found 300 to 400 Mbps per core. No current benchmark was found for these processors.

In a container on the development Mac (Apple processor, normal packet size), one engine core read 6.4 to 7 Gbps when it had to read everything. With long flows handed back to the kernel, 22 Gbps of large downloads used about 1% of a core. Real hotels have many short connections, so expect less.

SSL inspection costs far more. In the same kind of container, one large download ran at 12.1 Gbps closed and 6.2 Gbps opened, and opening used 1.07 cores. A new visit took 5 ms instead of 3 ms. Plan for one core for each few Gbps on an Apple processor, and measure it on the test unit before promising a figure.

For comparison, the [Meraki MX250](https://documentation.meraki.com/SASE_and_SD-WAN/MX/Product_Information/Overviews_and_Datasheets/MX250_Datasheet) is rated for 2 Gbps with threat prevention and 2,000 devices, with two 10 Gb internet ports and 24 local ports. This appliance has fewer ports, so it needs a switch behind it.

## Parts for the first test unit

| Part | Price |
|---|---|
| Protectli VP6670 | $919 |
| 32 GB DDR5 (2 × 16 GB) | $716 |
| 1 TB Samsung 990 Pro NVMe | $400 |
| Protectli TPM-02 module | $49 |
| 2 × 10 Gb SFP+ cable, 1 m | $22 |
| [blink(1) mk3](https://buy.thingm.com/blink1) USB status light | $30 |
| **Total** | **$2,136** |

The VP6670 has two serial console ports and comes with a console cable. Give one copper port the name `port6` in `/etc/hotelgw/port-map`, so a laptop fits the management port.

**Reset button:** no ready-made part was found. Use F12 on a keyboard for the first unit, or a small USB keypad key set to F24.

Optional: a 1U rack mount from another seller, about $90 to $96. For a standby unit, order the same parts twice. See [SITE_CONTINUITY.md](SITE_CONTINUITY.md).

The maker says the VP6600 line already has a firmware TPM. If it unlocks the disk reliably, later units can leave out the module.

## Our own case

What to ask a manufacturer for, so the case matches the software in [DEVICE_STATUS.md](DEVICE_STATUS.md). This is a request list, not a finished design.

| Part | Ask for |
|---|---|
| Network ports | Six, numbered 1 to 6 on the case in the same order as the board. Mark port 6 **Management** |
| Port lights | Jacks whose lights the system can set, if possible. On i226 chips they only show link and traffic |
| Status light | One red, green and blue light on the front, listed by Linux as one light with three colours |
| Reset button | A momentary button in a pinhole or behind a guard, wired to a board input that reports the Linux restart key (`KEY_RESTART`). It must not be wired to the board's hardware reset or power line |
| Console port | RJ45 or USB-C serial, 115200 baud, on the front |
| Security | TPM 2.0, and firmware that can hold our own Secure Boot keys |
| Watchdog | A hardware timer that restarts a frozen board |
| Approvals | Electrical safety and interference approval for each country, such as RCM in Australia, CE in Europe and FCC in the US |

Ask for two samples and run every check on them before a larger order.

## Test before ordering more

1. Run the hardware checks in [RUNNING_AND_TESTING.md](RUNNING_AND_TESTING.md), then map each physical port in `/etc/hotelgw/port-map`.
2. Measure internet speed with security off, with app rules, and with threats set to block. Use many short connections as well as large downloads.
3. Play IPTV and cast in several rooms during that test. Watch processor, memory and temperature for a day.
4. Pull the power during use. Test the TPM unlock and a rollback.
5. Replace the planning figures above with the results.
