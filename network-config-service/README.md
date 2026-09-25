# network-config-service

Applies the hotel gateway's 6-port role/VLAN configuration (WAN / Hotspot / VLAN Trunk /
Corporate / Spare) to `systemd-networkd` and `nftables`, via a local-only HTTP API.

## Run locally (dev)

```bash
npm install
npm run dev
```

Listens on a Unix domain socket at `/tmp/network-config-service/network-config.sock` by default
(override with `NETWORK_CONFIG_SOCKET_PATH`). `GET /ports` and `PUT /ports/:portId` will fail on a
non-Linux dev machine once they try to call `nft`/`networkctl` — that's expected; the test
suite (`npm test`) covers the logic without touching the real system.

On non-Linux platforms the startup ruleset apply is skipped (with a warning), so the service still starts
with no configuration; on Linux a failed startup apply exits with status 1.

```bash
curl --unix-socket /tmp/network-config-service/network-config.sock http://localhost/health
```

## API

- `GET /health` → `{ ok: true }`
- `GET /ports` → current `PortsConfig`
- `PUT /ports/:portId` → body `{ role, mode, vlanIds }`, applies and returns the updated
  `PortsConfig`, or `400` with a validation message if the resulting config is invalid (e.g. a
  VLAN ID reused across two ports).

## Deploy

The supported way to deploy this is the appliance OS image (`os-image/`), which does all of the
following for you and is verified by `os-image/qemu-test.sh`. Manually, on a **disposable Linux
machine** (starting the daemon applies a real `input policy drop` firewall and rewrites
`/etc/systemd/network`, at every start):

- `systemd-networkd` must be enabled and running (`systemctl enable --now systemd-networkd`),
  otherwise the startup `networkctl reload` fails and the daemon crash-loops.
- NICs must be named `eth0`..`eth5` (`net.ifnames=0` on the kernel command line); the port model
  and every generated rule are keyed on those names.
- The systemd unit puts the socket in `/run/network-config-service`. If the Dockerized backend is
  used, set `NETWORK_CONFIG_SOCKET_DIR=/run/network-config-service` for `docker compose` so its
  bind mount points there (the repo default is the `/tmp` dev path, which would silently 502).
- Enable `nftables.service` so the last-good ruleset (`/etc/nftables.conf`) is loaded at boot even
  if this daemon fails to start.

Build and install:

```bash
npm run build
sudo mkdir -p /opt/network-config-service
sudo cp -r dist node_modules package.json /opt/network-config-service/
sudo cp deploy/network-config-service.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now network-config-service
```

Packaging this into the OS image (rather than a manual copy) is covered by a later plan.
