#!/bin/sh
# Built into the test container only.
set -eu
echo 1.3.0 > /etc/casting-release
echo "root=/dev/x rauc.slot=A" > /etc/fake-cmdline
mkdir -p /etc/rauc /boot/efi /srv/casting /updates
echo "compatible=casting-pq1" > /etc/rauc/system.conf
chmod 755 /usr/local/sbin/hotel-update /usr/local/sbin/casting-install-update

# The file's first line stands for the version RAUC would read from it.
cat > /usr/local/bin/rauc <<'SH'
#!/bin/sh
echo "$*" >> /srv/casting/asked
case "$1 $2" in
  "install "*) head -1 "$2" > /srv/casting/installed; grub-editenv /boot/efi/EFI/BOOT/grubenv set "ORDER=B A" ;;
  "status mark-active") grub-editenv /boot/efi/EFI/BOOT/grubenv set "ORDER=A B" ;;
  "--keyring "*) for f; do :; done; echo "RAUC_MF_VERSION='$(head -1 "$f")'" ;;
esac
SH
chmod 755 /usr/local/bin/rauc
printf '1.4.0\nnot a real image\n' > /updates/1.4.0.raucb

# Signed like a real release, with a key made for this container.
node -e '
const { generateKeyPairSync } = require("node:crypto"), { writeFileSync } = require("node:fs"), k = generateKeyPairSync("ml-dsa-65");
writeFileSync("/tmp/release.key", k.privateKey.export({ type: "pkcs8", format: "pem" })); writeFileSync("/etc/rauc/release-pq.pem", k.publicKey.export({ type: "spki", format: "pem" }));'
node /usr/local/sbin/release-signature.mjs sign /tmp/release.key /updates/1.4.0.raucb /updates/1.4.0.raucb.mldsa
chmod 644 /updates/*
openssl req -x509 -newkey rsa:2048 -nodes -keyout /updates.key -out /usr/local/share/ca-certificates/drill.crt -days 30 -subj /CN=updates.example.test -addext subjectAltName=DNS:updates.example.test 2>/dev/null
update-ca-certificates >/dev/null 2>&1
cat > /updates.py <<'PY'
import functools, http.server, ssl
s = http.server.ThreadingHTTPServer(("127.0.0.1", 8443), functools.partial(http.server.SimpleHTTPRequestHandler, directory="/updates"))
c = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
c.load_cert_chain("/usr/local/share/ca-certificates/drill.crt", "/updates.key")
s.socket = c.wrap_socket(s.socket, server_side=True)
s.serve_forever()
PY
cat > /etc/systemd/system/updates.service <<'U'
[Service]
ExecStart=/usr/bin/python3 /updates.py
[Install]
WantedBy=multi-user.target
U
cat > /etc/systemd/system/casting-backup.service <<'U'
[Service]
Type=oneshot
ExecStart=/bin/touch /srv/casting/backed-up
U
# The disk: two mounts, the start-up choice and a slot that passed its checks.
cat > /etc/systemd/system/disk.service <<'U'
[Unit]
Before=hotel-update.service
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c 'mount -t tmpfs x /boot/efi && mount -t tmpfs -o size=4g x /srv/casting && mkdir -p /boot/efi/EFI/BOOT /srv/casting/rauc && grub-editenv /boot/efi/EFI/BOOT/grubenv create && grub-editenv /boot/efi/EFI/BOOT/grubenv set "ORDER=A B" A_OK=1 A_TRY=0 && touch /run/casting-slot-confirmed'
[Install]
WantedBy=multi-user.target
U
systemctl enable updates disk hotel-update >/dev/null 2>&1
