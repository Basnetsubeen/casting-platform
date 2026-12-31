# Post-quantum rollout

Deploy the new hub first. Keep offline administrator access and a tested rollback slot during commissioning. Use a staging hotel to verify each rollout step. A site on older software can continue reporting under the previous policy. Do not describe those connections as hybrid.

## What is covered

| Surface | New protection | Activation |
| --- | --- | --- |
| Site inventory, telemetry, remote command polling, results and license delivery | TLS 1.3 with X25519MLKEM768 | Require the hybrid listener and strict reporter below |
| Controller administrator recovery | Ed25519 and ML-DSA-65 over the same versioned approval | Install separate recovery keys on the hub and site |
| License verification | Ed25519 and ML-DSA-65 over the same versioned grant | Install separate license keys on the hub and site |
| Appliance SSH including engineer sessions over WireGuard | Hybrid SNTRUP761 and X25519 exchange | Opt in when building A/B roots |
| Optional dashboard listener | TLS 1.3 with X25519MLKEM768 | Choose the property or fleet proxy overlay below |
| A/B update wrapper | Detached ML-DSA-65 signature in addition to the RAUC signer | Provision a dedicated appliance release pin on both slots |
| Newly created backups | Hybrid recipients for primary and verification keys | Use the included age tools and configure both recipients |
| New encrypted state | AES-256-XTS with two 256-bit keys, optional two-host TPM enrollment | Follow the [appliance guide](APPLIANCE_SECURITY.md) |

The goal is to reduce exposure to [recorded traffic and future quantum decryption](https://www.nist.gov/cybersecurity-and-privacy/what-post-quantum-cryptography). ML-KEM is used for key establishment. ML-DSA provides signatures. XTS protects storage confidentiality. It supplies neither authenticated storage nor a trusted boot chain. The application combines two signatures with a purpose tag and both public keys. This application format needs independent review before deployment. It is not a standardized composite certificate or a FIPS validation.

TLS certificate authentication, SSH host and user signatures, WireGuard itself, direct RAUC access, the boot chain, historical backups, unprotected browser origins, support GUI, webhooks, third-party devices and media protocols have separate security boundaries. These changes do not make those systems quantum-safe. Keep the internal API, databases and dashboards on restricted management networks. Use HTTPS at browser ingress. Inventory external TLS termination, key storage, firmware and vendor dependencies before making a site-wide assurance.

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

## Strict console ingress

Use a staging property or fleet first. These overlays run an nginx proxy in the console's network namespace. Only TLS 1.3 with X25519MLKEM768 is offered. The upstream HTTP hop stays on loopback. Browser authentication still uses the provisioned conventional certificate. Old browsers, embedded TVs and captive portal clients may fail. The property overlay removes the host API port, which can affect existing TV clients. Keep them on a separate, validated access path. Do not apply the overlay blindly to a mixed-use appliance.

1. Set CONSOLE_TLS_DIR to a dedicated absolute directory with fullchain.pem and key.pem readable by the proxy user 33. Limit read permission to the proxy. Use a trusted certificate matching the DNS name. The build requires Compose v2.24.4 or later with override support.
2. For a property, append docker-compose.console-tls.yml to docker-compose.yml. For a hub, append docker-compose.fleet-tls.yml to docker-compose.fleet.yml. Keep the existing environment and project name. Recreate the proxy when replacing its console. The defaults bind loopback ports 8443 and 8444 respectively. Set CONSOLE_BIND and CONSOLE_TLS_PORT explicitly for an approved management interface. Restrict internal API, reporter and container networks separately. Use a production CMS build before remote exposure.
3. Run `node deployment/hybrid-console/check.mjs console.example.org 8443 CA.pem` on a trusted Node 24 client, then test an actual administrator login, streaming and uploads. The check expects both classical-only TLS 1.3 and TLS 1.2 to fail. The [nginx TLS module](https://nginx.org/en/docs/http/ngx_http_ssl_module.html) and [OpenSSL group settings](https://docs.openssl.org/3.5/man3/SSL_CONF_cmd/) govern negotiation. Do not leave a second plaintext dashboard accessible to clients.

## Release signing

Use a dedicated offline ML-DSA-65 key with unencrypted PKCS#8 PEM in a protected offline signing environment and a separate SPKI public PEM. Keep these independent of licensing, recovery and the conventional RAUC signer. Node 24 with ML-DSA support is required on the Linux builder and signer. Verify the public key fingerprint through an independent channel. On a secured disposable signer an example generation command is

```sh
umask 077
node --input-type=module <<'JS'
import {generateKeyPairSync} from "node:crypto";
import {writeFileSync} from "node:fs";
const pair = generateKeyPairSync("ml-dsa-65");
writeFileSync("release.key",pair.privateKey.export({type:"pkcs8",format:"pem"}),{flag:"wx"});
writeFileSync("release-pq.pem",pair.publicKey.export({type:"spki",format:"pem"}),{flag:"wx"});
JS
```

Set CASTING_RELEASE_PQ_PIN to the absolute public PEM path when running ab/build-root.sh for both slots. This selects a distinct -pq1 compatibility profile. Commission both slots from trusted installation media. An existing classical-only slot cannot establish this trust by accepting a new key in a remote update. Keep offline recovery media for rotation.

Set CASTING_RELEASE_PQ_KEY to the offline private PEM path when running ab/sign-bundle.sh. Distribute both RELEASE.raucb and RELEASE.raucb.mldsa. The second signature covers a purpose tag, size and SHA-512 digest of the final conventional verity bundle. The signer checks the public key in the target filesystem. The installed casting-install-update wrapper checks a private copy using the running slot's pin before invoking normal RAUC signature and version checks. Allow a full bundle plus 1 GiB of spare space on the state partition. This custom envelope uses [ML-DSA](https://csrc.nist.gov/pubs/fips/204/final) and needs independent review. Limit direct root and [RAUC D-Bus access](https://rauc.readthedocs.io/en/v1.8/reference.html) because direct RAUC calls bypass the wrapper. Firmware, bootloader and rollback-slot integrity require independent verification.

## Encrypted backups

The build stages [age 1.3.2](https://github.com/FiloSottile/age/releases) for amd64. Create independent private identities using `/usr/local/bin/age-keygen -pq -o recovery.agekey` on a secured recovery host and a separate verification host. Use the corresponding public age1pq1 recipients in recipient and verification_recipient. Set require_post_quantum to true in the backup JSON. A release pin also enforces this for new backups. A classical verifier alongside a hybrid recipient is rejected. Legacy backups require their original keys. Test the updated restore environment, including the verification VM, before rotating old keys. Re-encrypt retained data under the new policy after a verified restore. Previously copied archives cannot be retroactively secured.

Run the release unit tests with `node --test os-image/tests/release-signature.test.mjs`. The disposable Linux fixture `os-image/tests/hybrid-bundle --disposable` builds two synthetic 6 GiB sparse roots with real RAUC verity bundles. It does not boot them.

### Appliance certificates on the fleet reporting connection

Enable this option per hub after provisioning every reporter on that hub. It adds mutual TLS to the existing strict hybrid TLS listener and hotel report key. It authenticates appliances to the fleet. Switch and Wi-Fi 802.1X authentication remain separate. Certificate signatures depend on your PKI. A hybrid key exchange alone does not establish post-quantum certificate authentication.

1. Use an isolated test hub first. Issue a separate TLS client certificate and private key for each appliance, including each spare. Keep the issuing key offline. For the reference deployment use a dedicated client CA and a leaf certificate with the clientAuth extended key usage. Never include device keys in a shared OS image, site backup or fleet registry.
2. Put the trusted server CA in `server-ca.pem`, the appliance client chain in `fullchain.pem` and its matching private key in `privkey.pem`. Restrict the directory to the provisioning operator and backend service. For source Compose add [the appliance overlay](../docker-compose.appliance-mtls.yml) and point `FLEET_DEVICE_DIRECTORY` at the absolute directory. For newly built A/B images use the device-local `/srv/casting/fleet-device` directory and set `FLEET_DEVICE_TLS_DIR=/run/fleet-device`. Configure `FLEET_TLS_MODE=require`, the existing hotel ID and key, and the hub's HTTPS reporting origin on port 4443. Check logs for disabled reporting. A missing or invalid identity must never result in a plaintext retry.
3. On the hub create a restricted directory with `client-ca.pem` and `devices.json`. The JSON file is an array. Each entry has a `site` matching FLEET_HOTEL_ID and a `sha256` containing the 64 hex digits of the client leaf's SHA-256 fingerprint. Obtain the fingerprint from the trusted provisioning inventory. Use `openssl x509 -in fullchain.pem -noout -fingerprint -sha256` and remove the prefix and colons. A site may have several certificates. A fingerprint can occur only once.
4. Set `FLEET_DEVICE_TRUST_DIRECTORY` to that directory. Combine [the hub identity overlay](../docker-compose.fleet-mtls.yml) with docker-compose.fleet.yml and docker-compose.fleet-pq.yml. Native deployments use FLEET_REPORT_MTLS_DIR alongside FLEET_REPORT_TLS_DIR. Recreate the API and restart each reporter after changing configuration. Use TLS passthrough to the reporting listener. Header-based certificate forwarding is unsupported. The ordinary API listener refuses hotel submissions in this mode.
5. Verify current reports, command polling and update checks from each enrolled unit. Test a wrong-hotel certificate and direct HTTP submission with synthetic records. For rotation register both fingerprints first, restart the hub, switch the reporter, confirm delivery, then remove the old fingerprint and restart **all** hub replicas. For loss revoke the fingerprint immediately this way and rotate the hotel key if exposed. Registry edits take effect at startup. Certificate enrolment, expiry monitoring and replacement are operator responsibilities.
