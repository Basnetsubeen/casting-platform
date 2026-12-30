# Controller and Fleet action checks

Run `bash deployment/appliance-local/check-actions.sh` at the repository root. This creates a random Compose project, generates temporary credentials, migrates two fresh PostgreSQL databases, and binds the consoles to loopback on ports 37281 and 37282. It tests a forced stop of its own disposable services and removes the project and volumes on exit. Keep these ports free.

Use a local Docker socket, Compose v2, Node, openssl, curl, Chrome, and playwright-core available to Node. Compile the backend first for the local MFA test helper. Set these environment variables to trusted local image tags. The script never pulls or builds images.

| Variable | Required build |
| --- | --- |
| BACKEND_IMAGE | Controller API with Prisma migrations and Fleet server |
| CMS_IMAGE | Production Controller web build targeting http://backend:4000 |
| FLEET_IMAGE | Production Fleet console targeting http://fleet-api:4000 |
| GATEWAY_IMAGE | network-config-service/Dockerfile.simulator |
| RECEIVER_IMAGE | deployment/appliance-local/Dockerfile |
| IPTV_IMAGE | deployment/iptv-local/Dockerfile |

Also have `postgres:16` available locally. The simulators run without a network. APIs and databases use an internal Docker network. Browser tests use generated accounts with Fleet MFA. All writes are confined to the disposable stack.

## What a pass establishes

| Area | Evidence |
| --- | --- |
| Guest content | Browser creates hidden services, events, pages and image links, edits and publishes them. Guest reads exclude hidden rows. Conflicting edits and deletes fail. TV home resolves five tile types and no longer returns removed items. |
| Menus | Browser edits menus and dishes. Guest reads reflect prices, sold-out state, availability and deletion. |
| Wi-Fi | API edits and retires plans, assigns portal designs, rejects deleting an assigned portal, then detaches and deletes it. Browser checks service area edits after reload. |
| Casting and IPTV | Guest endpoints reflect instruction and TV/radio lineup changes. A conflicting browser save rolls back the page and instructions together. Duplicate channel numbers and stale deletes are rejected. |
| Controller accounts | A new viewer can sign in, lacks write access and loses session access on deactivation. |
| Gateway | The simulator saves a nightly schedule and a draft, confirms a firewall rule, reverts an edit and removes the rule. |
| Fleet | An empty group with an alert rule or standard cannot be deleted until the dependency is explicitly cleared. Disabled rules count. A saved target is masked. |
| Restart | New authenticated sessions check selected retained and deleted records, the gateway schedule, TV homepage and administrator audit entries after SIGKILL and restart. |

## Operational limits

The suite combines real browser interactions and authenticated API calls. It does not exercise every screen or verify packet forwarding, physical receiver behaviour, video playback quality, real notifications or hardware power loss. Use `check-settings-restart.sh` for interrupted gateway draft, confirmation and trial changes. Legacy API callers must send the original `updatedAt` as the `revision` query parameter to get the content editors’ stale-write protection.
