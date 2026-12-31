# Fleet and appliance security rollout

See the [post-quantum rollout](POST_QUANTUM.md) for hybrid TLS, SSH and dual signatures.

## Two-person control

Use a staging hotel with a local operator and verified host access first. Install the new fleet API and console together. Leave the elevated IDs unset until the two authenticator apps are provisioned. Ordinary admins can keep managing routine settings. Controller recovery and new SSH grants are blocked without both operators. Existing time-limited grants retain their expiry and revocation rules. HTTPS grants, site enrollment, publishing, restarts and license operations retain their existing permissions.

1. Identify two named fleet Administrator accounts for different people. If the hub has only its initial administrator, provision the second account from the fleet host using the one-time procedure below. Get each **Fleet account ID** from its Users panel. Verify an independent host recovery path before enabling enforcement. Never make a shared helpdesk account an approver.
2. Generate two independent 20-byte random secrets with a secret manager and encode each as uppercase unpadded Base32. A compatible generator is `python3 -c 'import secrets,base64;print(base64.b32encode(secrets.token_bytes(20)).decode())'`. Capture the output directly into a secret store. Enroll each person privately with only their own seed and verify the clocks. Use [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238.html) with SHA-1, six digits and 30-second intervals. TOTP remains susceptible to phishing. Require HTTPS and a trusted management connection.
3. Supply the following values to the fleet API alone through restricted deployment secrets. Keep secrets out of tickets, shell history, source control, logs and site images. Restrict Docker inspection privileges. A seed is equivalent to possession of the authenticator. Protect its backups separately.

| Fleet setting | Purpose |
| --- | --- |
| FLEET_RECOVERY_ADMIN_ID | Account ID of the final approver |
| FLEET_ADMIN_TOTP | Final approver's 32-character seed |
| FLEET_REVIEWER_ID | Different account ID for the independent reviewer |
| FLEET_REVIEWER_TOTP | Reviewer's separate 32-character seed |
| FLEET_RECOVERY_PRIVATE_KEY | Required for [controller recovery](CONTROLLER_RECOVERY.md) only |

4. Recreate the API and verify both sign-ins in separate browser sessions. Missing or duplicate seeds, or a partial configuration, block access for designated accounts. The previous single-operator recovery configuration needs both operators provisioned **before upgrading**. A normal administrator cannot reset, edit or unlock either protected account. For device loss, remove access at the host and provision a new seed through controlled deployment. Changing a seed invalidates that operator's previous sessions. Keep VERIFY audit entries beyond the accepted time window because their unique IDs prevent concurrent code reuse across workers.
5. For controller password recovery, verify the requester through an independent channel. The reviewer enters the site request, username and ticket under **Site access** and chooses **Record review**. The super admin independently submits the same details under **Approve recovery**. Each re-enters their own password. Neither should share passwords or authenticator codes. The signed response must reach the controller within ten minutes of request creation.
6. For SSH, verify site identity and the engineer's WireGuard key through a separate channel. The reviewer enters the site, fleet username, public key, SSH port, duration and reason under **Engineer VPN**, then chooses **Review SSH grant**. The super admin enters matching values and chooses **Grant access**. The site still requires separate SSH authentication. Keep emergency revocation available.

Reviews last five minutes and are bound to the exact operation, hotel registration, both operator credentials and request details. Password resets and key changes invalidate pending reviews. A matching approval consumes the review in the same transaction. Correlate REVIEW and AUTHORIZE entries by reference, then verify the actual grant or site RESET event. Approval and completion are separate. Review any unexpected attempts.

## Fleet administrator approval

Deploy the console and API together, run migration `20270104100000_fleet_security` and regenerate Prisma. Drain older hub processes before allowing privileged operations. The local property account system is separate.

**Commissioning.** With a single active administrator and no other administrator records, an authorised fleet host operator can run `node dist/fleet/bootstrap-reviewer.js reviewer-name` in the fleet API container. Supply the second person's unique password of at least 15 characters over standard input from a secret manager. Use a non-interactive connection such as `docker compose -f docker-compose.fleet.yml exec -T fleet-api node dist/fleet/bootstrap-reviewer.js reviewer-name` with the deployment's environment file and secret input. The command refuses terminal input, checks the administrator count under a database lock, logs commissioning and prints the two account IDs. Use these IDs for the MFA setup above. The command never resets an existing account.

**Review.** In Fleet → Users the designated reviewer submits the proposed account changes. The designated administrator independently enters the same account, role, scope and sign-in options within five minutes. A review returns HTTP 202 and changes no account. Only the applying operator enters an initial or reset password. The consent record stores a digest and the reviewer's ID. Neither operator can manage the protected pair through this screen. Use the host procedure for recovery of protected operators.

This covers administrator creation, promotion, demotion, disabling, reactivation, account edits, unlocks, password resets and authenticator resets. Without both designated accounts and valid factors the hub refuses these changes. An intervening target account update, including sign-in, can invalidate a review. Check `/fleet/consent/privilege` in Audit log and match REVIEW and AUTHORIZE by reference. Successful edits to existing administrators and promotions revoke support grants and invalidate prior sessions and sign-in tickets. Ordinary staff management and personal password changes retain their separate rules.

## Encrypted state for new A/B servers

This opt-in profile encrypts partition 4, including the site commissioning directory, database, media, home directories and other persistent state on that partition. Root slots, rescue, EFI, external backups and logs outside that mount are separate. Build intermediates can contain secrets. Restrict them to a private encrypted build environment and protect the recovery key independently.

**Deployment gate** · Verify the target firmware, trusted bootloader, kernel and initramfs chain, physical console policy and offline recovery before production. Primary TPM enrollment uses PCRs 4 and 7. The standby also includes PCR 0. These alone do not authenticate every OS component. RAUC verifies update bundles. The factory GRUB build does not establish a complete Secure Boot chain. Test firmware updates and cold boots on the real hardware. The default build remains compatible with existing plaintext state.

1. Follow the [A/B build guide](../os-image/ab/README.md) on an isolated Debian 12 amd64 builder with cryptsetup-bin, working loop devices and device mapper. Rebuild the live base to include the new packages. Use `CASTING_STATE_MODE=luks2` when running `build-root.sh` for the first image and every compatible release. Encrypted roots have a distinct RAUC compatibility identifier. There is no in-place conversion. Never overwrite a deployed state disk.
2. Create a **different** random 32-byte key per appliance. Store it as 64 lowercase hexadecimal characters with no newline in an offline vault. Supply a root-owned mode 0600 temporary file on tmpfs. Confirm escrow independently before writing the new factory disk. For example, with the application's normal protected inputs and an empty output directory run these commands from os-image/ab.

```sh
export CASTING_STATE_MODE=luks2
./build-root.sh LIVE.img TRUST.pem 1.1.0 ROOTFS.ext4
TMPDIR=/run CASTING_STATE_KEY_FILE=/run/site.disk-key ./state-image.sh PLATFORM.env AUTHORIZED_KEYS STATE.luks RECOVERY.scrypt
./factory-image.sh ROOTFS.ext4 STATE.luks NEW_FACTORY.img
```

3. Boot the installed image on the intended server. Manually unlock with the disk recovery key on its trusted console. Use the normal installed boot path, verify the loaded software and then run `sudo /usr/local/sbin/casting-enroll-state-tpm --enroll`. Supply the current disk key locally. Enrollment retains the manual slot and checks TPM-only access. Reboot and confirm automatic unlock, application data, backups and signed rollback before handover. The Safe Mode maintenance credential is separate. Recovery needs disk unlock first. See [Debian systemd-cryptenroll](https://manpages.debian.org/bookworm/systemd/systemd-cryptenroll.1.en.html).
4. A different TPM or changed measurements can require manual unlock. For hardware replacement, use the offline key on a verified host and handle old token removal through a separate controlled re-enrollment. For shared state or automatic takeover, validate each authorized host's unlock path and fencing. A single-host TPM binding alone cannot provide unattended takeover on the other host. Do not copy TPM state or remove the only working key.

### Optional second host for an encrypted pair

Only use this workflow on [a single fenced volume](SITE_CONTINUITY.md) commissioned with the supplied scripts. Take a protected header backup and verify recovery key escrow first. Each enrolled host gains independent access to the whole volume. Confirm the second host is trusted. The helper checks layout and boot measurements. It cannot establish that two physical hosts are distinct or that fencing is in force.

1. Install the updated boot helper on **both** A/B slots and the recovery image before commissioning. Check the generated systemd cryptsetup service loads paired.conf on the actual boot. Older builds can fail to try the second token. Stop the supervisor. Use separate persistent TPMs, identical virtual ports and one exclusive disk writer.
2. With B fenced, complete the primary enrollment on A as above. Check `sudo casting-enroll-state-tpm --verify-primary`. Shut down A, confirm disk release and fence it.
3. Start B on its own TPM. Its first automatic attempt must fail. Verify the expected host and disk, unlock manually and run `sudo casting-enroll-state-tpm --enroll-standby` with the offline disk passphrase. Never put this passphrase into a script. The helper requires the original layout, preserves slot 0 for manual recovery and adds a second token bound to PCRs 0, 4 and 7. This distinct policy avoids duplicate enrollment when both VMs have identical boot measurements. Firmware changes can require manual intervention.
4. Cold boot B and run `sudo casting-enroll-state-tpm --verify-standby`. Expect token 1. Confirm data, services and full guest readiness. Shut down and fence B before repeating on A with token 0. Check signed rollback on both hosts, recovery and offline unlock. Resume supervision only after confirming the recorded owner, fencing, storage locks and standby startup. On unexpected enrollment counts or failed verification, leave automation off and investigate. The helper never wipes slots or revokes an old host.

The [offline TPM test](../os-image/tests/state-tpm/check) takes `--disposable`. It builds a minimal Debian guest, reduces the state image to 128 MiB and uses three isolated virtual TPMs. The test enrolls A and B, refuses a duplicate, checks rescue unlock on B and rejects the third TPM before manual recovery. The real pair supervisor detects a forced QEMU exit, starts B with the same encrypted disk and verifies the saved marker. A later manual boot on A reads B's change. This covers the storage helpers and local supervisor. It omits the full systemd boot, application stack, signed factory image, physical Secure Boot and independent hypervisor fencing.

## Automated support HTTPS renewal

This covers the private WireGuard support GUI. Fleet ingress, SSH host keys, VPN keys and OS signing identities have separate lifecycles. Updated slots retain manually installed server.crt and server.key as the initial fallback. Preserve a working management path when commissioning.

1. Under `/srv/casting/commission/support` (root, 0700), install the verified WireGuard configuration and initial TLS credentials. Set up a dedicated [Certbot renewal](https://eff-certbot.readthedocs.io/en/latest/using.html#renewing-certificates) lineage for the management DNS name using that directory's acme, work and logs subdirectories as config, work and logs directories. Provision the organization's ACME endpoint, trust and unattended challenge plugin first. Use a supported internal validation method. Do not expose management ports to guests. Configure fresh keys on renewal and no external deployment hooks.
2. Place the trusted CA bundle in issuer.pem and the exact lowercase DNS name matching the lineage in tls-name. Keep the leaf private key root-only. The presence of tls-name enables this integration. Test the issuer's staging renewal before rollout. Access the GUI through the DNS name pointing to its tunnel address.
3. Start casting-renew.service during a maintenance window and review its journal. The timer checks twice daily with jitter. The service validates the hostname, trust chain, remaining validity and private key, rejects shorter replacements and atomically installs the combined PEM. It restarts only the support HTTPS listener, checks the exact live certificate over the tunnel address and restores the previous file on restart or probe failure. Active HTTPS connections may reconnect. Check the service journal and monitor expiry externally. Never assume a successful timer means successful renewal.
4. To disable issuer contact, remove tls-name and stop the timer. The last deployed certificate remains active. For manual fallback, verify server.crt and server.key, move managed.pem to secure storage and restart the GUI. Test reachability and certificate identity.

[Local TLS tests](../os-image/support/test_rotation.py) use OpenSSL 3 and stunnel on loopback with a temporary CA. They cover promotion, unchanged credentials, older expiry, wrong hostname, key mismatch, live probing and rollback. No real certificate authority was contacted.
