# Would I deploy Aurora across a global hotel portfolio?

**Procurement decision — fund a supervised evaluation. Keep existing security, network and TV providers in service.** My first purchase would be a small trial of guest experience monitoring with no automatic changes to production. I would defer any worldwide replacement contract.

This is a prospective buyer's assessment from public documents, Aurora's [recorded video review](REFERENCE_REVIEW.md), code and local tests. It does not represent any hotel company, establish which vendors it uses, or imply certification. The suggested acceptance gates below are proposals.

## What would make me buy

A front desk agent gets a complaint that the TV in one room cannot cast. Can they tell whether the Wi-Fi, room assignment, receiver or TV is at fault, resolve it safely, then verify the next guest has a clean room? Can the operator prove that outcome without retaining a guest's identity or viewing history? That is the trial I would fund first. Measure time to resolution, calls per 100 occupied room nights, repeat incidents, false alerts and cost per occupied room against an equivalent set of rooms on the existing system.

## How I would split the purchase

| Purchase | Evidence available | What would change my decision |
|---|---|---|
| Fleet operations | The [directory](FLEET.md#site-directory-and-access) supports region, group, brand and site filters, scoped technicians and viewers. The [publishing drill](FLEET_LOAD.md) covered 400,000 synthetic rooms in eight successive batches of 250 hotels. | Show independent owner, operator and brand permissions with no data leakage, including during a property transfer. Run reporting, support, bulk changes, rollback and recovery concurrently at the contracted peak. |
| Guest network | Port assignment, captive portals, WAN health, traffic policies and device controls are candidates for a lab. [Eleven](https://www.elevensoftware.com/hospitality/it-teams) is a useful benchmark for personal networks, onboarding and access point visibility. | Demonstrate roaming, multi-device stays, conference traffic, loyalty access, PMS outages and redundant gateways with the property's actual switches, access points and authentication service. |
| Casting and TV | [SONIFI](https://www.sonifi.com/streaming/) and [Nonius](https://noniussolutions.com/hotel-tv/) set expectations for guest privacy, connectivity and in-room services. Aurora has room assignment, cleanup workflows and stream diagnostics. | Prove isolation and account removal on supported physical TVs, verify picture and sound after stream failure, document receiver support and content rights by territory. |
| Enterprise firewall | [Juniper](https://www.juniper.net/documentation/us/en/software/nce/nce0092-chassis-cluster-srx-configuring/topics/example/chassis-cluster-srx-active-passive-configuring.html) describes stateful failover. [Palo Alto](https://docs.paloaltonetworks.com/ngfw/administration/high-availability/reference-ha-synchronization) documents what its peers synchronise. Aurora's [spare takeover](SITE_CONTINUITY.md) drops open connections by default. The optional static WAN trial covers only selected guest web flows. | Retain the perimeter. Require independent security and throughput evaluation with inspection enabled, a tested session continuity matrix, identity integration, external audit export, incident support and a patch commitment. Keep payment and corporate networks outside the pilot. |

### The brand boundary that matters

An Accor manager with only the Sofitel remit should have both group and brand selected. A brand name alone can match across groups. Multiple values per level can create unintended combinations. A hotel changing its placement changes who can see it. Central administrators have broader powers. Use explicit site grants for exceptions and verify effective access before granting any account.

A useful benchmark is how [Microsoft Entra lifecycle workflows](https://learn.microsoft.com/en-us/entra/id-governance/what-are-lifecycle-workflows) handle changes in organisational membership. Apply that question to the property itself. When a hotel changes operators, who gains access, which engineers lose it and which exceptions survive?

Aurora now has a [handover review](FLEET.md#reviewing-a-hotel-transfer). The local test moved 500 synthetic hotels between two regions with 100 scoped viewers, checked both directions of the access change and matched every hotel's audit entry to the review ID. A separate two-person test exercised a reviewed transfer, concurrent submissions, stale approvals and return to the original brand. These tests covered hub decisions and relay manifests. A live tunnel and property equipment still need a witnessed test.

Before multi-owner production, enforce independent approval for transfers and extend the same protection to account delegation. Include an owner with properties across two brands, a management company operating only some of them, a brand reviewer, and a technician with time-limited access. Test removal while signed in. Check dashboards, direct APIs, historical reports, exports, email recipients, backup restores, VPN sessions, logs and outstanding commands. Any out-of-scope read or action blocks rollout.

### What changed in this review

[Meraki client policies](https://documentation.meraki.com/Wireless/Design_and_Configure/Configuration_Guides/Group_Policies_and_Block_Lists/Pre-configure_Network_Policy_for_Client_Devices) and [FortiGate automation](https://docs.fortinet.com/document/fortigate/7.6.6/administration-guide/881990/default-automation-stitches) provide context for an admission review. Aurora previously shared device approvals across protected interfaces. A grant now covers a single network, with one-hour expiry or ongoing approval and individual revocation. An offline Linux VM tested two virtual interfaces sharing one client MAC, revocation and a shortened expiry with no running controller. The test checked both gateway access and forwarding to a third virtual network. Physical switch enforcement, tagged trunks and authentication with device certificates remain separate work. Read the [migration warning](SECURITY_GATEWAY.md) before upgrading.

## Separate approval paths

Marriott's [2026 US Marriott and JW Marriott disclosure, PDF page 85](https://www.hotel-development.marriott.com/ResourceFiles/2026-fdd-document/2026-marriott-and-jw-marriott-fdd-3-31-2026.pdf#page=85) describes GPNS and approved LAN service providers. [Page 87](https://www.hotel-development.marriott.com/ResourceFiles/2026-fdd-document/2026-marriott-and-jw-marriott-fdd-3-31-2026.pdf#page=87) describes approved entertainment applications and the franchisor's content control. Confirm the current standard separately for each proposed brand and country.

| Who to approach | First question |
|---|---|
| [Marriott supplier programme](https://help.marriott.com/s/article/marriott-supply-partnership) and regional technology team | Can an approved provider sponsor a monitoring pilot, and which GPNS and entertainment reviews apply? |
| [Accor procurement](https://group.accor.com/en/news-stories/accor-global-procurement-creating-value-for-hotels-and-partners), regional IT and brand leads | Which changes may a property operator make, and which templates or interfaces require brand approval? |
| [IHG suppliers](https://www.ihgplc.com/en/business/suppliers), technology and owner representatives | Which TV and receiver combinations must coexist with current systems? [Apple describes AirPlay at select IHG properties](https://www.apple.com/newsroom/2024/04/airplay-is-now-available-in-select-ihg-hotels-and-resorts-properties/). |
| Ascott procurement, regional operations and serviced residence teams | How should long stays, renewals, room changes, shared apartments and device turnover work? |
| Independent owners, operators and managed service providers | Who can approve the scope, provide a test property, authorise a rollback and handle overnight support? |

Get written scope, data handling requirements, integration rights, support responsibilities, acceptance criteria and purchasing authority for each deployment. Supplier registration, property consent and technical approval are separate checks.

## Proposed release gates

1. **Isolated lab.** Use two adjacent physical rooms with test accounts. Run at least 100 stay transitions per supported receiver integration, including room moves, duplicate and delayed PMS events, an offline TV and interrupted cleanup. Require zero cross-room control, retained credentials or premature room releases. Missing cleanup evidence must block the next pairing and alert staff.
2. **Read-only trial.** With written permission, start at one independent property and measure a 30-day baseline. Minimise data collection. Compare findings with staff tickets and known faults. Agree on support coverage, acceptable alert volume, and recovery targets before enabling changes.
3. **Limited automation.** Enable one reversible action on a small room cohort. Log each decision and verify the guest outcome. Simulate WAN loss, device restart, power loss and controller disconnection in the lab. Require a witnessed restore and a tested kill switch. Pause on privacy failure, unexplained state, or unsuccessful rollback.
4. **Regional qualification.** Repeat with a managed and a franchised site where applicable. Validate regional hosting, retention, access reviews, integration contracts, independent security assessment, on-call escalation, replacement hardware and a three-year cost model. Scale only the modules that pass.
