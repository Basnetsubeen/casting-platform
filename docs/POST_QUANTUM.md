# Post-quantum rollout

Deploy the new hub first. Keep offline administrator access and a tested rollback slot during commissioning. Use a staging hotel to verify each rollout step. A site on older software can continue reporting under the previous policy. Do not describe those connections as hybrid.

## What is covered

| Surface | New protection | Activation |
| --- | --- | --- |
| Site inventory, telemetry, remote command polling, results and license delivery | TLS 1.3 with X25519MLKEM768 | Require the hybrid listener and strict reporter below |
| Controller administrator recovery | Ed25519 and ML-DSA-65 over the same versioned approval | Install separate recovery keys on the hub and site |
| License verification | Ed25519 and ML-DSA-65 over the same versioned grant | Install separate license keys on the hub and site |
| Appliance SSH including engineer sessions over WireGuard | Hybrid SNTRUP761 and X25519 exchange | Opt in when building A/B roots |
| New encrypted state | AES-256-XTS with two 256-bit keys, optional two-host TPM enrollment | Follow the [appliance guide](APPLIANCE_SECURITY.md) |

The goal is to reduce exposure to [recorded traffic and future quantum decryption](https://www.nist.gov/cybersecurity-and-privacy/what-post-quantum-cryptography). ML-KEM is used for key establishment. ML-DSA provides signatures. XTS protects storage confidentiality. It supplies neither authenticated storage nor a trusted boot chain. The application combines two signatures with a purpose tag and both public keys. This application format needs independent review before deployment. It is not a standardized composite certificate or a FIPS validation.

TLS certificate authentication, SSH host and user signatures, WireGuard itself, signed RAUC bundles, the boot chain, backups, browser ingress, support GUI, webhooks, third-party devices and media protocols have separate security boundaries. These changes do not make those systems quantum-safe. Keep the internal API, databases and dashboards on restricted management networks. Use HTTPS at browser ingress. Inventory external TLS termination, key storage, firmware and vendor dependencies before making a site-wide assurance.

## Appliance reporting and control

Use the rebuilt backend images for both roles. They use Node 24 with [native ML-DSA support](https://nodejs.org/api/crypto.html#cryptosignalgorithm-data-key-callback) and [OpenSSL hybrid TLS groups](https://docs.openssl.org/3.5/man3/SSL_CONF_cmd/). A custom runtime needs Node 24.6 or newer and OpenSSL 3.5 or newer with these features enabled.

1. Create a restricted hub directory with a trusted TLS chain in fullchain.pem and its private key in privkey.pem. Use a DNS name covered by that certificate. Ensure the site trusts its issuer. Limit read access to the API. Supply FLEET_TLS_DIRECTORY and a private management address in FLEET_REPORT_IP. The default address is loopback. Use both Compose files with the existing hub project and secret store.

   ```sh
   docker compose -f docker-compose.fleet.yml -f docker-compose.fleet-pq.yml up -d --build fleet-api
   ```

2. Allow TCP 4443 only from authorized reporting networks. Use direct connections or TCP passthrough. Keep 4000 and the ordinary API behind trusted local infrastructure. The dedicated port only accepts the authenticated reporting, next-command and result POST routes. It rejects classical-only key exchange and requests for staff pages. Existing enrollment tokens remain mandatory. The ordinary API still supports legacy reporting. Block alternate access paths when retiring legacy support.
3. On one test appliance, set FLEET_URL to the HTTPS origin with port 4443 and FLEET_TLS_MODE to require. Keep its existing enrollment settings. Recreate the backend and check a new **received** timestamp and an authorized diagnostic result. The default prefer mode permits classical fallback for compatibility. Strict mode rejects plaintext even on loopback. It never retries a failed handshake with a weaker group. In a disconnected site check the issuer, DNS, clock, configured port and trust bundle before enabling changes.
4. Verify from a trusted management client with OpenSSL 3.5 or later. Replace the example hostname. The first handshake must verify the chain and use X25519MLKEM768. The second must fail. Test certificate renewal and alert on expiration. The reporting process reads the key pair at startup, so restart it after replacement. The support GUI renewal timer manages another endpoint.

   ```sh
   openssl s_client -connect reports.example.org:4443 -servername reports.example.org -verify_hostname reports.example.org -verify_return_error -tls1_3 -groups X25519MLKEM768 -brief </dev/null
   openssl s_client -connect reports.example.org:4443 -servername reports.example.org -tls1_3 -groups X25519 -brief </dev/null
   ```

## Signed approval and license rollout

Use a private, encrypted offline workstation. Run the [key generator](../backend/scripts/generate-pq-keys.mjs) once per fleet into a new directory outside the project. It prints public key SHA-256 fingerprints only. The four files contain single-line Base64 DER values. Keep the two private files separate from every appliance, installer and CI log. Protect and back up the fleet keys in a controlled secret store. Verify public fingerprints independently.

```sh
node backend/scripts/generate-pq-keys.mjs /secure/offline/new-fleet-keys
```

| Hub secret, PKCS#8 | Property pin, SPKI | Existing Ed25519 settings to retain |
| --- | --- | --- |
| FLEET_RECOVERY_MLDSA_PRIVATE_KEY | FLEET_RECOVERY_MLDSA_PUBLIC_KEY | FLEET_RECOVERY_PRIVATE_KEY and FLEET_RECOVERY_PUBLIC_KEY |
| FLEET_LICENSE_MLDSA_PRIVATE_KEY | FLEET_LICENSE_MLDSA_PUBLIC_KEY | FLEET_LICENSE_SECRET and FLEET_LICENSE_PIN |

1. Provision the hub secrets first, then verify the corresponding public pins and enable them independently at a test site. The controller public pins enforce verification. Missing ML-DSA pins mean compatibility mode. Protect the commissioning file and monitor it for tampering. Do not remove pins to work around failures.
2. Test the [two-person reset](CONTROLLER_RECOVERY.md) with a dedicated staging administrator. The request and approval begin with `pq1.`. Copy the complete approval privately. It exceeds 4,500 characters. Do not use tickets, shared clipboards or logs for these codes. The ten-minute challenge lifetime, step-up, review and one-time redemption rules still apply.
3. Confirm the signed license arrives on the next heartbeat. Allow at least 8 KiB for individual response headers at intermediaries. Until verification succeeds, a pinned property may block changes. The site accepts re-signing of the identical grant at the same revision. Conflicting content at that revision and earlier revisions are rejected. Test a renewal and the returned acknowledgment.
4. Upgrade both rollback slots before declaring strict compliance. An older release may ignore these settings. Do not fall back to an older slot as a security workaround. Coordinate key rotation with all sites. One public pin per purpose is supported. Stage and verify an independent local recovery path before switching keys.

## Appliance SSH

Set `CASTING_SSH_KEX=hybrid` when building **each** A/B root with build-root.sh. Debian 12 supports `sntrup761x25519-sha512@openssh.com`. Check all maintenance clients and both supervisor probe hosts with `ssh -Q kex` first. The default image keeps the distribution negotiation policy. Verify the effective server configuration with `sshd -T` and test a connection with the host key pinned. Keep a trusted console until both hosts have passed a cold boot. See [OpenSSH post-quantum key agreement](https://www.openssh.org/pq.html).

## Local evidence

The test suite exercises hybrid and legacy controller recovery, tampering, grant migration and rollback, TLS handshake rejection in both directions and certificate trust. The [SSH test](../os-image/tests/ssh-hybrid) runs with --disposable in a network-disabled Debian 12 container with openssh-server and openssh-client. It creates temporary identities, starts a loopback listener with a fixed diagnostic command and checks both hybrid and classical-only connections. Run the separate [encrypted takeover drill](../os-image/tests/state-tpm/check) with --disposable.
