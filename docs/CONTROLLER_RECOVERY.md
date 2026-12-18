# Site administrator recovery

Use this workflow to reset an existing, active controller Administrator at a single enrolled hotel. It works for a locked account. It cannot create accounts, change roles, reactivate disabled users, recover fleet credentials, or change Linux, SSH, guest or Safe Mode access. The operator must independently verify the hotel, requester and support ticket. An approval is a temporary bearer secret. Never save it in a ticket, chat, analytics tool or log.

For two mandatory signatures on upgraded sites, follow the [hybrid approval guide](POST_QUANTUM.md#signed-approval-and-license-rollout) in addition to the steps below.

## Commission the fleet

1. Install the updated API and console. All previously issued staff sessions require a new sign-in. Choose two different named Administrators. In **Users**, open each account and copy its **Fleet account ID**. Set `FLEET_RECOVERY_ADMIN_ID` for the final approver and `FLEET_REVIEWER_ID` for the reviewer. Provision separate authenticator seeds as described in [Appliance security](APPLIANCE_SECURITY.md) before activating either ID. Both accounts are protected from console edits, resets and unlocks. Keep a separate host recovery procedure and protect the management network with MFA.
2. Generate a separate Ed25519 signing key on a protected commissioning host. The following uses OpenSSL 3 in a new private directory outside the project. Import the contents of the private file into the fleet API secret store as `FLEET_RECOVERY_PRIVATE_KEY`. Only the public file travels to sites. Restrict access to the Docker daemon and deployment environment since the API receives the signing key as an environment variable. Keep private key backups encrypted and restrict their use. Never reuse a JWT, license, VPN or OS signing key.

```sh
umask 077
openssl genpkey -algorithm ED25519 -outform DER -out recovery.der
openssl base64 -A -in recovery.der -out fleet-private.b64
openssl pkey -inform DER -in recovery.der -pubout -outform DER -out recovery-public.der
openssl base64 -A -in recovery-public.der -out site-public.b64
```

3. Recreate the fleet API. Sign in as the chosen operator, open **Site access** and select an enrolled hotel. The recovery form indicates fleet readiness only. An unconfigured fleet cannot approve requests. Neither the login password nor a hotel reporting token grants signing access by itself.

## Prepare each controller

Build the verifier and login page with the application images. Set the following separately for each site. With A/B releases, supply these settings through the persistent commissioning file `/srv/casting/commission/platform.env` on the state partition. Protect it with root-only permissions. Keep the recovery private key and fleet account ID out of all property images, installers and state partitions. The legacy installer stages the supplied environment file in its image, so treat that image as a site secret. Do not reuse a populated state disk across sites.

| Property setting | Value |
| --- | --- |
| FLEET_HOTEL_ID | The exact registered hotel ID |
| FLEET_RECOVERY_PUBLIC_KEY | Base64 DER Ed25519 SPKI from site-public.b64, verified over a trusted channel |
| JWT_SECRET | A different random secret per hotel, at least 32 characters |
| ADMIN_USERNAME | The initial local administrator username |
| ADMIN_SCRYPT | A unique first-boot verifier generated below. Omit ADMIN_PASSWORD when using this option |

For a new site, pipe a unique 15–128 character passphrase directly from the secret manager into `node --import tsx src/commission-admin.ts` in the backend directory with dependencies installed. Put the single resulting ADMIN_SCRYPT line into the protected site file. Do not pass the password on the command line. The value contains a salt and scrypt verifier. Protect it against offline guessing. The bootstrap runs only when the user table is empty. Existing installations can retain the original bootstrap mechanism, but any old plaintext bootstrap secret should be rotated and removed after commissioning. Verify recovery, backups and rollback on a test appliance before rollout.

Recreate the property backend after changing settings. Require HTTPS and a restricted management network or VPN. Synchronize clocks. Test one site before rolling out. Encrypt data volumes and backups independently. For new A/B appliances see the [encrypted state profile](APPLIANCE_SECURITY.md). For the password and reset design see [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) and [forgotten password guidance](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html).

## Recover a controller

1. Open the controller sign-in screen over the management connection. Choose **Recover controller password**, enter the site administrator username and generate a request. Keep the tab open. The controller returns the same format for unknown accounts.
2. Open **Fleet → Site access** in a separate window. Verify the hotel ID against the request, select that hotel, enter the controller username, request code and support ticket ID, then re-enter your own fleet password. The reviewer verifies the request and chooses **Record review**. Within five minutes the super admin independently enters the same details with their own credentials and chooses **Approve recovery**. The hub checks enrollment and operator authority. It cannot verify the site's private challenge binding.
3. Return to the controller. Enter the approval and a different password of 15–128 characters twice. The new password goes directly to the controller. The site verifies the signature, account, credential version and time. On success the password change, unlock and local audit entry commit together. Other pending reset codes and staff sessions for that account become invalid. Sign in again.
4. Verify the fleet APPROVE and controller RESET records share the same reference. The fleet records the operator, ticket, hotel and target username. A successful approval alone does not prove a password changed. Notify the account owner through an independently verified channel.

Requests last ten minutes from creation. Restarting the controller API cancels pending requests. Requests must return to the same API process. Rate limits are per process and allow five approval attempts per operator in 15 minutes and 60 recovery requests or submissions per controller per minute. For a replicated API add shared throttling and routing to the issuing process. Revoking a hotel or removing the signer blocks new approvals. A previously issued approval can remain valid until it expires. During suspected key compromise, remove the affected public key from sites, restart their APIs and rotate both ends through trusted provisioning. Use the local operator recovery procedure if the fleet is unavailable.
