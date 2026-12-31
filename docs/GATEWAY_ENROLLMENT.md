# Connect a gateway to Fleet

Use **Hotels → Open hotel → Gateway connection** in [Fleet](http://localhost:3080/fleet). This is a first-report workflow for a new Aurora installation. Deploy the Fleet API and database migration `20270106100000_gateway_enrollment` first. The appliance needs the matching `aurora-enroll` program and reporter. Older images need an update. Never use the localhost browser URL as a hotel reporting address.

1. A Fleet administrator creates the hotel in its intended branch. Confirm the site name, hotel ID and physical port 1 MAC at the rack. Select **Connect gateway** on the hotel awaiting its first report.
2. Enter the MAC and the verified HTTPS reporting origin, normally `https://report.example.com:4443`. Protect the origin with a trusted certificate and the [dedicated reporting listener](FLEET.md). Where client certificates are required, provision the correct identity on each appliance first. For the A/B image the host directory is `/srv/casting/fleet-device` and the backend setting is `FLEET_DEVICE_TLS_DIR=/run/fleet-device`.
3. Leave remote actions off unless the hotel approves controller access. Issue the one-time code. Pass it privately to the authorised installer. Replace or cancel a pending code in this panel if it was disclosed. It expires in 15 minutes.
4. At the **active** gateway, verify the origin and hotel ID independently and run the displayed command as root. For example, `sudo aurora-enroll https://report.example.com:4443 hotel-01`. Use `--controller` only with explicit onsite approval. Enter the code at the hidden prompt. The command recreates the backend and can briefly interrupt service.
5. Check the first report, the hotel identity and the **Gateway connection** state. If a spare is installed, confirm settings replication before any maintenance. Both appliances must have the same working trust configuration. The portal records the original installation MAC, which is distinct from the MAC of a promoted spare.

The MAC identifies the installation. Possession of the one-time code and any required client certificate authenticates enrolment. The appliance generates a fresh reporting key. Fleet stores its digest and invalidates the former reporting key on claim. The program refuses existing identities, plaintext origins, incorrect MACs and standby enrolment. On an A/B system it preserves the settings link to the persistent partition. A failed restart after activation needs a backend check. If activation was uncertain, verify the state in Fleet before issuing another code. Inspect any staged settings file locally as a secret. Never paste its contents into support messages.

## Support

The existing reporter reconnects outbound and checks for authorised work. There is no imported RouterOS script, arbitrary remote command runner or inbound management listener. This implementation targets Aurora gateways.

* **Open controller** appears for an authorised administrator or technician after a fresh, opted-in support check-in. An online monitoring report alone is insufficient. The hotel can disable remote access. A suspended hotel, revoked identity, expired licence or missing heartbeat blocks access.
* Session scope follows the operator's hotel grants. The relay rechecks access and filters requests on both sides. Local credentials stay at the hotel. Session idle timeout is ten minutes and maximum duration is eight hours. Admins see active operators and can select **End sessions** to disconnect all for the hotel. Already executing actions may finish. Suspend access to prevent new visits.
* Review the Fleet audit for code issue, cancellation, activation, console actions and disconnects. The displayed one-time code and persistent reporting key do not belong in logs.
* Console visits and pending work live in one Fleet API process. A restart ends them. Use a single owner for this relay until session routing and revocation are shared across replicas.
