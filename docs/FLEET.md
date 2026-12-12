# Central hotel monitoring

Run the central service once on its own infrastructure. Each hotel keeps its existing appliance, database and accounts. Reporting is off unless configured. A disconnected hub does not stop local room controls. The central API has no route for sending commands to hotel equipment.

## Launch a hub

1. Use a separate database, origin, signing key and admin account for the hub. The standalone Compose project provides a dedicated PostgreSQL volume. Back it up independently of the hotel appliances. Supply these values through your deployment secret store or a restricted environment file outside version control.

```dotenv
FLEET_DB_PASSWORD=<unique URL-safe database password>
FLEET_JWT_SECRET=<at least 32 random characters>
FLEET_ADMIN_USERNAME=admin
FLEET_ADMIN_PASSWORD=<unique bootstrap password of at least 14 characters>
```

2. From the repository root, run `docker compose --env-file /secure/fleet.env -f docker-compose.fleet.yml up -d --build`. This is an independent project. Keep its volume and project name distinct from any property stack. The API runs migrations on startup and the initial account is created only in an empty user database. Change the password through the account menu. Changing the bootstrap variable does not reset an existing account.
3. Use a trusted HTTPS origin. Forward only `POST /api/fleet/report/<hotel-id>` to the API on loopback port 4080 with the original path and Authorization header. Allow up to 8 MiB per report. Forward the console, including `/casting-api/`, to loopback port 3080 on the management network. Restrict console access to central staff, including the alternate API paths proxied through the CMS. Enforce upload and request rate limits at ingress. Avoid logging credentials, request bodies or responses. Do not expose PostgreSQL. Both containers bind their published ports to loopback.
4. Open `/fleet`. Administrators can add hotels, manage credentials and central accounts, and inspect the audit log. Viewers can read **every** hotel without changing settings. Only grant these roles to people authorised across the fleet. Property staff should keep their local accounts. No regional or franchise-specific restrictions are implemented.

## Connect a property

1. Choose **Register hotel**. Enter a name, region and unique permanent ID of 2–63 lowercase letters, digits or hyphens, starting with a letter or digit. Save the one-time reporting key in the hotel's secret store. Only a digest is retained centrally.
2. Set `FLEET_URL` to the hub's HTTPS origin without a path, `FLEET_HOTEL_ID` to the ID and `FLEET_REPORT_KEY` to the key in the property backend environment. The ordinary hotel Compose file passes these through. Install the updated backend using the property's deployment process and apply its migrations. Confirm time synchronisation at both ends.
3. Look for a first report within about a minute. Check the room list and compare several room assignments with local **Room iPads** and **Devices**. The reporter only reads the registered inventory in device-manager. Unregistered equipment cannot be discovered centrally.
4. **Rotate key** invalidates the old key immediately and shows the replacement once. Update that property and check the next report. **Revoke key** stops reports without erasing historical inventory. To reconnect, rotate the key and install its replacement. Remove all three variables to turn reporting off locally.

## Interpret the dashboard

- Reports run roughly once a minute, with jitter and retry backoff. The console refreshes every 30 seconds. After three minutes of silence, a hotel is offline. Its last inventory remains visible with a historical warning. Key changes mark a hotel as awaiting a report or revoked.
- Search by hotel name, ID or region. Use the status filters to prioritise offline sites, overdue iPads, device faults or open requests. Select a hotel, then open Rooms, iPads or Devices. Select a room's device count to restrict the list to that exact room. Device search also accepts controller labels, platforms and device IDs.
- Inventory totals include last known records. Fault and overdue totals only cover reporting properties. An iPad is identified by its room assignment. An iPad over 100 seconds since check-in at capture time is overdue. An unassigned room is distinct from a missing heartbeat. This is app-level monitoring, without battery, serial number or MDM telemetry.
- Device-manager checks older than five minutes are unknown. If device-manager is unreachable, the hub retains its previous inventory as unknown. A successful empty list clears that inventory. Room controller endpoints reuse tablet observations, becoming unknown after two minutes without a reading. Idle rooms can have unknown endpoints. No extra probes run on physical devices. A TV and its room control can count as two endpoints.
- A report contains room labels, activity flags, pending request counts, app check-in times, operational device IDs, types, platforms, control labels and health timestamps. Keep personal details out of room labels. Guest identities, media titles, credentials, network addresses, pairing data and request text are excluded. Only the latest inventory is retained, plus the existing account audit trail.
- Report limits per property are 5,000 rooms, 15,000 managed devices and 35,000 room controls, subject to the 8 MiB cap. Reports must be newer than the previous capture and within two minutes behind or 30 seconds ahead of hub time. Repeated errors appear in the property backend log. A dashboard refresh failure hides potentially stale results and offers a retry.

## Verify before deployment

Run `npm run prisma:generate`, `npm run build` and `npm test` in the backend, then build the CMS with `FLEET_CONSOLE=1` and the intended internal `BACKEND_URL`. For an isolated test the hub can run as `node dist/fleet/server.js` with its own migrated database, and the reporter accepts HTTP only to 127.0.0.1.

Exercise different hotels with identical room labels, delayed reports, revoked credentials, device-manager loss and restoration, and a disabled console account. Measure sustained report traffic, database growth, restoration and failover on the intended infrastructure. Local synthetic load results are not production capacity guarantees.
