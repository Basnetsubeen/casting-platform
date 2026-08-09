# Hotel Gateway: Network Architecture + Custom Linux OS — Design

## Context

The casting platform (`backend` / `cms` / `tv-landing` / `casting-proxy`) currently assumes
deployment on a Proxmox VM behind a third-party VLAN-aware router (see
`deployment/proxmox-runbook.md`). The goal of this project is to replace that assumption with
purpose-built hardware and a custom Linux OS: a single appliance that is both the property's
core network gateway *and* the host for the casting/IPTV platform, aimed at hotel properties of
500+ rooms.

This is the first of four sub-projects in the larger "best casting platform in the world"
initiative. Build order:

1. **Network architecture + custom OS** — this document
2. **Hardware qualification** — pick/certify physical SKUs against the spec in this document
3. **Software platform expansion** — IPTV channel management, on-screen ordering menus, deeper
   500-room-scale features (separate spec, later)
4. Ongoing: guest-experience polish across the whole stack

## Goals

- Replace the "bring your own VLAN router" assumption with a single certified appliance per
  property.
- Port roles are **operator-configurable**, not hardcoded — a hotel's IT/installer assigns each
  physical port a role from a dropdown in the CMS.
- Ship as a single box by default, but architect the network config and app data layer so an
  **HA pair is a config toggle + extra box**, not a redesign, for clients who want it.
- Include real observability (Prometheus/Grafana) from the first build, not deferred.
- Keep the existing casting-platform containers (`backend`, `cms`, `tv-landing`,
  `casting-proxy`, `db`) unchanged in their internal design — they move from a Proxmox VM onto
  bare metal, still as Docker Compose services.

## Non-goals

- Fabricating custom PCBs/silicon. Hardware selection means qualifying COTS multi-NIC x86
  appliances against a spec, not designing a board.
- Building the guest WiFi RF/captive-portal/RADIUS stack. The Hotspot port uplinks to
  third-party APs; the gateway only handles DHCP/firewall/VLAN for that segment.
- IPTV channel management, on-screen ordering menus, and other guest-facing software features —
  covered by sub-project 3.
- PMS (property management system) integration — deferred to sub-project 3/4.

## 1. Architecture & port-role model

Single Debian-based Linux appliance with **6 physical NICs**. Each port's role, mode
(access/trunk), and VLAN ID(s) are stored as config and applied live — no hardcoded role, no
reboot required to change one.

| Role | Default port | Function |
|---|---|---|
| WAN | 1 | Upstream internet uplink |
| Hotspot | 2 | Trunk/access to guest-facing WiFi APs (third-party hardware) |
| VLAN Trunk | 3 | Tagged VLANs downstream to floor/room managed switches (TV, IPTV set-tops, casting devices) |
| Spare | 4 | Unassigned until a role is picked |
| Corporate | 5 | Staff/ops devices, PMS integration point (future) |
| Spare | 6 | Unassigned until a role is picked |

A **network-config service** running on the box owns this mapping. Changing a port's role in the
CMS calls the backend, which calls this service, which rewrites the relevant
`systemd-networkd` + `nftables` fragments and reloads them.

## 2. VLAN & traffic policy

Extends the existing `proxmox-runbook.md` model, now enforced by the gateway itself:

- **Guest VLAN** (behind Hotspot port): guest phones/tablets. Allowed → Casting Proxy (`4100`)
  and Backend Pair API (`4000`) only. No direct access to the TV/IPTV subnet.
- **TV/IPTV VLAN(s)** (behind VLAN Trunk port, one or more tagged VLANs per floor/wing):
  Chromecasts, TV set-tops, IPTV boxes. Allowed → Backend API (pairing, channel/menu data).
  Reachable from Guest VLAN only via the mDNS reflector path.
- **Corporate/Ops VLAN** (behind Corporate port): staff devices, PMS (future), CMS/backend admin
  access, DB access.
- **mDNS reflection** across Guest ↔ TV VLANs (Avahi in reflector mode) runs natively on the
  gateway OS, replacing the separate relay VM from the current runbook.
- **Default-deny** between all VLANs; every cross-VLAN path is an explicit allow rule scoped to
  the ports/services listed above.

## 3. OS build & app hosting

- **Base**: Debian 12 minimal, built via `debootstrap` + `live-build` into a flashable/installable
  image. No desktop environment, no unnecessary packages.
- **Network stack**: `systemd-networkd` (interfaces/VLANs), `nftables` (firewall/routing),
  `avahi-daemon` (mDNS reflector), plus the network-config service from Section 1.
- **App stack**: Docker + Docker Compose runs `backend`, `cms`, `tv-landing`, `casting-proxy`,
  and `db` (Postgres) on the same box, bound to the Corporate/Ops VLAN interface — same compose
  topology as today's `docker-compose.yml`, now on bare metal instead of a Proxmox VM.
- **Observability**: Prometheus (port link state, VLAN traffic, container health, Postgres
  stats) + Grafana (pre-built dashboards for network health and casting-session activity) +
  Alertmanager (notifies on-site staff or a central NOC on degradation) run as additional
  containers in the same stack from the first build.
- **Boot/update model**: A/B partition scheme. Updates write to the inactive partition; a health
  check must pass before switchover. Automatic rollback on boot failure.
- **Recovery/management**: both supported —
  - *Local*: serial/HDMI console access for on-site recovery when the network itself is down.
  - *Remote*: SSH + the CMS Network section for day-to-day management.

## 4. HA-readiness

Ships single-box by default. Designed so HA is a **config toggle + a second identical box**,
not a redesign:

- Postgres configured with streaming-replication capability from day one, even with no replica
  present initially.
- The network-config service is stateless/config-driven, so a second box can sync the same
  config and take over via VRRP/keepalived.
- Sold as an optional add-on for clients who want it.

## 5. Admin UI

A new **Network** section in the existing `cms` Next.js app, alongside room/menu management:

- Port-role dropdowns (per Section 1's role list) and VLAN ID assignment
- Firewall policy view (read-only summary of the rules in Section 2)
- Failover status (for HA-enabled properties)
- Links out to Grafana dashboards for network/casting health

Backed by a new `/api/network/*` route group on the `backend` service, which talks to the
network-config service on the box.

## 6. Reference hardware spec

The OS targets a **spec**, not one vendor, so properties aren't locked to a single supplier.
Hardware qualification (sub-project 2) certifies specific SKUs against this:

- **CPU**: x86-64, 4+ cores (Intel N100/N305-class or better)
- **RAM**: 16 GB minimum, 32 GB recommended for 500+ room scale (DB + monitoring stack alongside
  networking)
- **Storage**: 256 GB+ NVMe SSD, supporting the A/B partition scheme
- **NICs**: 6× 2.5GbE, Intel i225/i226 chipset preferred (best Linux driver support)
- **Form factor**: fanless, rackmountable or DIN-rail, for a hotel comms closet

## Open items for sub-project 2/3

- Which specific hardware SKU(s) to qualify against the Section 6 spec.
- PMS integration design (Corporate port's stated future use).
- IPTV channel management and on-screen ordering menu features (separate spec).
