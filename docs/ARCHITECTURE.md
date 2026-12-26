# Architecture

How to run and test each part: [RUNNING_AND_TESTING.md](RUNNING_AND_TESTING.md). Fleet hub: [FLEET.md](FLEET.md). Appliance A/B layout: [os-image/ab](../os-image/ab/README.md).

## Overview

```
Guest phone / TV / iPad          Staff browser
        |                              |
 tv-landing :5173                  cms :3000  (also serves /tablet and /fleet)
 casting-proxy :4100                   |
        |                              |
        +--------> backend :4000 <-----+
                    |        |
               Postgres   Unix sockets under /run
                             |
   network-config-service, device-manager, portal-service,
   security-service, device-status, pms-service,
   headend-service, iptv-probe, iptv-hls
```

## Parts

| Folder | Runs in | Stack | Job |
|---|---|---|---|
| `backend` | Compose | Fastify 5, Prisma 5, Postgres 16, zod 4 | API, auth, rooms, sessions, alerts, fleet |
| `cms` | Compose | Next.js 16, React 18 | [Hotel console and hub](CONSOLE.md), tablet UI |
| `tv-landing` | Compose | Vite, React 18, hls.js | TV home, pairing, guides, guest portal pages |
| `casting-proxy` | Compose | Fastify 5 | Discovery for authenticated room sessions |
| `device-manager` | Host | Fastify 5 | [Sets up](DEVICE_SETUP.md), monitors and controls TVs and Cast dongles, reads switches and access points; `hotelctl` CLI |
| `network-config-service` | Host, root | Fastify 5, nftables, networkd | Port roles, VLANs, DHCP on them, policies, NAT, SD-WAN, VPN |
| `portal-service` | Host | Fastify 5 | Captive portal, DHCP, speed limits, usage |
| `security-service` | Host, root | Fastify 5, Suricata 8 | [App control, threat blocking, device isolation](SECURITY_GATEWAY.md). `security-tls` opens encrypted traffic on hotel-owned networks, as its own user |
| `device-status` | Host, root | Fastify 5 | [Status light, port checks, console menu, management page and reset button](DEVICE_STATUS.md) |
| `pms-service` | Host | Fastify 5 | PMS adapters |
| `headend-service` | Host | Fastify 5, DVBlast | [Tuners, channel scan, backup sources and output to the TVs](HEADEND.md) |
| `hotel-pair` | Host, root | Python 3, WireGuard, PostgreSQL replication | [Spare device: hears the other one, copies the data, takes over](SITE_CONTINUITY.md#a-spare-device). Lives in `os-image` |
| `hotel-update` | Host, root, sandboxed | Python 3, RAUC | [Downloads, installs and restarts into a release the hub chose](FLEET.md#system-updates). Lives in `os-image` |
| `hotel-multicast` | Host, two root powers | Python 3 | [IGMP querier and proxy for TV channels](PROPERTY_NETWORK_AND_CASTING.md#tv-multicast-igmp). Lives in `os-image` |
| `hotel-guest-check` | Host, root in a sandbox | Python 3 | [A pretend guest that tests each guest network](PROPERTY_NETWORK_AND_CASTING.md#a-pretend-guest). Lives in `os-image` |
| `iptv-probe` | Host | Fastify 5 | Channel signal checks |
| `iptv-hls` | Host | Fastify 5, FFmpeg | Multicast to HLS, conversion, failover |
| `os-image` | Build | Debian live-build, RAUC | Appliance image, watchdog, recovery |
| `ipad` | iPad | Swift | Locked-down shell around `/tablet` |

All services are TypeScript on Node, except `hotel-multicast`, `hotel-guest-check`, `hotel-pair`, `hotel-update` and the monitoring scripts, which are Python. The folders are independent npm projects with their own lockfiles.

## Key decisions

- Host services need root or host networking, so they stay out of containers. The backend reaches them over bind-mounted Unix sockets. On macOS, the `*_URL` settings use TCP instead.
- Postgres is never published on the host. Run Prisma inside the backend container.
- The browser calls the API on the console's own origin, through the Next.js `/casting-api` rewrite.
- Pairing is bound to room, stay and receiver. A database trigger ends sessions when any of those change.
- The watchdog runs outside the API and makes a limited number of recovery attempts. It never touches routes, DHCP, firewall or the database.
- Appliance OS slots roll back, but application state is shared between them. Migrations must work with the previous slot.

## Data

Schema: `backend/prisma/schema.prisma`. Changes go through a new migration in `backend/prisma/migrations`. The backend applies migrations when it starts.
