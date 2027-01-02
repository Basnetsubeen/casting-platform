# Set up, update and restore a gateway from its shell

Every gateway has one command, `aurora`. Run it as root on the gateway's own screen, over SSH, or in **System → Shell** in the console.

| Command | What it does |
| --- | --- |
| `aurora status` | Shows the hotel, whether the hub can be reached, the system release, the last backup, and whether the secrets are its own |
| `aurora install SITE-ID` | Connects a new gateway to your company's hub and turns on nightly backups |
| `aurora update` | Shows the release your hub chose, and restarts into it when you agree |
| `aurora backup` | Backs up now and copies it outside the hotel |
| `aurora restore SITE-ID` | Puts a hotel's backup on a new or emptied gateway |
| `aurora hub-shell on` or `off` | Lets administrators of your hub [open this device's root shell](FLEET.md#a-hotels-command-line-from-the-hub). Off by default |

## Turn on copies outside the hotels

You do this once, on the hub. Without it, backups stay on each gateway and are lost with it.

1. Make your company's recovery key on a computer that is not the hub: `age-keygen -o company-recovery.agekey`. Store the file in two safe places. **Nobody can open a backup without it, and it can't be made again.**
2. Make an S3 bucket that is closed to the public. Give the hub its own key, limited to `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject` and `s3:AbortMultipartUpload` in that bucket.
3. Turn on versioning for the bucket, so a stolen hub key can't erase your copies for good. [Object Lock](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html) is stronger still. Add a lifecycle rule that removes unfinished uploads after 7 days and old versions after the time you choose.
4. Set these on the hub and restart it. It doesn't start if only some are set.

| Setting | Example |
| --- | --- |
| `FLEET_BACKUP_BUCKET` | `https://your-bucket.s3.eu-west-1.amazonaws.com`. Other stores that speak S3 can have the bucket in the path |
| `FLEET_BACKUP_REGION` | `eu-west-1` |
| `FLEET_BACKUP_KEY`, `FLEET_BACKUP_SECRET` | The hub's own key |
| `FLEET_BACKUP_RECIPIENT` | The line that starts with `age1` in the key file. Never the secret half |
| `FLEET_BACKUP_DAYS` | `1` for every night, `7` for every week, `30` for every month |

Hotels never get the bucket's key. The hub gives each gateway a link for one file, which stops working after six hours. A hotel can list and fetch only its own copies.

The hub keeps the newest 7 copies, then one a week for 5 weeks and one a month for 12 months.

## A new hotel

1. Add the hotel in the hub, open it and choose **Connect gateway**. Enter the address printed for port 1. The hub shows the command and a code that works for 15 minutes.
2. Run the command on the gateway and enter the code.
3. Compare the recovery key's short name on the gateway with the one under **Backups outside this hotel** in the hub.

4. If you use an SSH authority, agree to it. See [Let engineers in with SSH](#let-engineers-in-with-ssh).
5. Choose a new administrator password, or press Enter to get one. It is shown once.

It is safe to run `aurora install` again. If your company changes its recovery key, run it again and agree to the new key. Older copies still need the old one.

## What each gateway gets for itself

Gateways made from one USB image start with the same secrets. On its first start, before its database is made, a gateway replaces them with its own: the one that signs sign-ins, the one between its services, and the database password. An installed server has its own from the start, because its settings are made for one hotel.

The first administrator password stays as it was until someone changes it, because you need it to sign in. `aurora install` offers that. **Security rating** and **Ready to open** both warn while it is still in use.

A gateway that was already running before this release gets its own signing secrets on the next start, so staff sign in once more. Its database keeps its password, which only its own services can use.

## Let engineers in with SSH

One shared SSH key opens every hotel, and it can't be taken back from one person. Sign each engineer's own key instead, for one hotel and a few hours.

1. Make your company's SSH authority on a computer that is not the hub: `ssh-keygen -t ed25519 -f aurora-ssh`. Give it a strong passphrase. Whoever has this file can sign keys for every hotel.
2. Set the line in `aurora-ssh.pub` as `FLEET_SSH_AUTHORITY` on the hub and restart it. The hub never has the other half.
3. On each gateway run `aurora install SITE-ID` again. Compare the name it shows with the one on the hotel's page in the hub, and agree. It then offers to remove the shared key. Check that a signed key works first, and keep the gateway's screen within reach.
4. To let someone in, sign their public key. The hub shows this command on the hotel's page:

```sh
ssh-keygen -s aurora-ssh -I "engineer name" -n SITE-ID -V +8h id_ed25519.pub
```

They connect as usual with `ssh root@gateway`. The key opens that hotel only and stops by itself. The gateway writes the name into its log at each sign-in: `journalctl -u ssh`.

Only a person at the gateway can agree to an authority, so someone who takes over the hub can't let themselves in. If the company changes its authority, `aurora update` asks again. A spare device copies what its partner trusts. When it takes over, the service monitor shows the new files once for you to approve. To stop using an authority, delete `ssh-authority.pub` and `ssh-hotel` in `/var/lib/casting-backup`.

## A gateway broke, or was reset

1. Connect port 1 of the new gateway to the internet. If the provider needs a fixed address or a sign-in, set it in the console first.
2. Open the hotel in the hub and choose **Replace gateway**. The old gateway keeps reporting until the code is used.
3. Run the command it shows, `aurora restore SITE-ID --hub ADDRESS`, and enter the code. After a factory reset no code is needed, because the gateway still knows its hotel.
4. Choose a backup. The newest is first.
5. Enter the recovery key. It is checked before anything is downloaded, kept in memory only, and erased at the end.
6. Type the site ID to agree. The gateway restores, restarts, and is the hotel's gateway again.

Without the internet, bring the backup on a USB stick: `aurora restore SITE-ID --file /mnt/casting-….tar.age`.

What protects you here:

- A gateway that already holds a hotel refuses. Do a factory reset first.
- The file must match the fingerprint the hub wrote down when the hotel made it. A changed file is refused and deleted.
- A download that stops goes on where it stopped.
- If the restore fails, the services start again and the reason is shown.
- If you close the shell, the restore goes on. Read it with `journalctl -u aurora-restore`.
- An emptied gateway copies nothing until it is restored or installed, so an empty backup never becomes the newest.
- A backup from a newer release is refused. Run `aurora update` first.

The restore brings back everything in [the backup](RUNNING_AND_TESTING.md#restore-onto-a-fresh-appliance). Some providers tie a line to the old gateway's hardware address. Call them if port 1 gets no address. A pair of gateways can't be restored together: restore one, then add the spare.

## When something goes wrong

The hub's first page lists hotels without a recent copy. On the gateway:

- `aurora status` says what is missing.
- `journalctl -u casting-backup` shows the nightly backup.
- `journalctl -u aurora-copy` shows the copy. It is tried again every half hour and uses at most 20 Mbit/s.

## Tested

The copy and restore ran against a real S3 server (Versity) on a laptop, and the signatures match Amazon's published example. The device test backs up, resets and restores an emulated gateway. It was not tried with Amazon S3 itself or on real hardware. Signed SSH keys were tried on a real SSH server: a key for another hotel, one past its time and one from another authority were all refused.
