import { buildApp } from "./app.js";
import { DEFAULT_ZONE_CONFIG } from "./types.js";

const port = Number(process.env.NETWORK_CONFIG_PORT ?? 4200);
const host = process.env.NETWORK_CONFIG_HOST ?? "127.0.0.1";

const app = buildApp({
  paths: {
    networkdDir: process.env.NETWORKD_DIR ?? "/etc/systemd/network",
    nftablesConfPath: process.env.NFTABLES_CONF_PATH ?? "/etc/nftables.conf",
    portsConfigPath: process.env.PORTS_CONFIG_PATH ?? "/etc/network-config-service/ports.json",
  },
  zones: DEFAULT_ZONE_CONFIG,
});

app.listen({ port, host }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
