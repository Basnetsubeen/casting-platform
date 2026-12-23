# Product requirements

Drafted 2026-12-17 from the code, specs and README. Goals and users are inferred from those, so correct anything that is off.

## Product

A multi-tenant hospitality platform that runs a hotel's in-room TV, casting, guest Wi-Fi and network gateway from one console. It ships as a bootable appliance, and a fleet hub monitors many hotels centrally.

## Problem

Hotels usually run casting, IPTV, Wi-Fi, PMS links and TV control as separate systems. Guests can end up seeing other rooms' devices, and staff find out about faults from complaints.

## Goals

- A guest can cast only to the TV in their own room, and access ends at checkout.
- Live TV and radio keep playing when a source fails.
- Staff see and get told about faults before guests report them.
- A hotel can update or recover its appliance without a site visit.

## Users

| User | Needs |
|---|---|
| Guest | TV home, casting, live TV, Wi-Fi, room iPad |
| Front desk | Guests, rooms, TV actions |
| IT technician | Devices, network ports, configuration, status |
| Content editor | Menus, pages, media, announcements, schedules |
| Administrator | Everything, including users and the audit log |
| Viewer | Read-only status |
| Fleet operator | Many hotels: alerts, backups, bulk publishing |

## Core features

1. Room pairing and casting by QR and code
2. TV home: classes, themes, menus, media, guest services
3. Live TV and radio, native and HLS, with failover
4. Guest Wi-Fi: captive portal, plans, access codes, speed limits
5. Network gateway: port roles, VLANs, firewall, [app control and threat blocking](SECURITY_GATEWAY.md), and [status light, console and management ports](DEVICE_STATUS.md)
6. PMS integration for guest names, check-in and checkout
7. Device management for TVs and Cast dongles
8. Room iPads
9. Monitoring, email and webhook alerts, bounded automatic recovery
10. Fleet console
11. Appliance image with A/B updates, backups and recovery

## Not yet covered

See [TASKS.md](TASKS.md). Each feature's detailed requirements are in [superpowers/specs](superpowers/specs).
