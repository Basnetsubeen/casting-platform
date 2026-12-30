import { promises as fs } from "node:fs";
import path from "node:path";
import { buildApp, buildResponder } from "./app.js";
import { Enforcer } from "./enforcer.js";
import { guestEntries, guestNetFrom } from "./generators.js";
import { Access } from "./radius.js";
import { SystemCommandRunner, type CommandRunner, type RunResult } from "./runner.js";
import { DEFAULT_PORTS, RESPONDER_PORT, STATE_DIR_DEFAULT, type GuestDns, type LineRule, type PortRoleEntry } from "./types.js";

const socketPath = process.env.PORTAL_SERVICE_SOCKET_PATH ?? "/tmp/portal-service/portal.sock";
const portsPath = process.env.PORTS_CONFIG_PATH ?? "/etc/network-config-service/ports.json";
const stateDir = process.env.PORTAL_STATE_DIR ?? STATE_DIR_DEFAULT;
const responderPort = Number(process.env.PORTAL_RESPONDER_PORT) || RESPONDER_PORT;
// Development only: runs nothing, so the console and portal can be tried on a laptop.
const dryRun = process.env.PORTAL_DRY_RUN === "1";
// Development only, like device-manager: Docker Desktop can't bind-mount a host socket.
const tcpPort = Number(process.env.PORTAL_SERVICE_TCP_PORT) || 0;
const tcpHost = process.env.PORTAL_SERVICE_TCP_HOST ?? "127.0.0.1";

async function readPorts(): Promise<PortRoleEntry[]> {
  try {
    const config = JSON.parse(await fs.readFile(portsPath, "utf8")) as {
      ports?: PortRoleEntry[];
      guestDns?: GuestDns;
      steering?: LineRule[];
      ipv6?: { networks: { network: string }[] };
    };
    const { ports = DEFAULT_PORTS, guestDns, steering, ipv6 } = config;
    return guestEntries(ports, guestDns, steering, ipv6?.networks.map((n) => n.network));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return DEFAULT_PORTS;
    throw error;
  }
}

class DryRunRunner implements CommandRunner {
  async run(cmd: string, args: string[]): Promise<RunResult> {
    console.log(`[dry-run] ${cmd} ${args.join(" ")}`);
    return { code: 0, stdout: Buffer.from(""), stderr: "", timedOut: false, missing: false };
  }
}

async function main(): Promise<void> {
  const enforcer = new Enforcer(dryRun ? new DryRunRunner() : new SystemCommandRunner(), readPorts, {
    nftPath: path.join(stateDir, "portal.nft"),
    dnsmasqConfPath: dryRun ? path.join(stateDir, "dnsmasq.conf") : "/etc/dnsmasq.d/hotelgw-guest.conf",
    leasesPath: path.join(stateDir, "dnsmasq.leases"),
    ...(process.env.GUEST_NAMES_DIR ? { namesDir: process.env.GUEST_NAMES_DIR } : {}),
    stateDir,
  });
  if (dryRun) {
    // Any guest IP gets a stable fake MAC: 02:00 + the address's octets.
    enforcer.lookup = async (ip) =>
      /^\d+\.\d+\.\d+\.\d+$/.test(ip)
        ? ["02", "00", ...ip.split(".").map((o) => Number(o).toString(16).padStart(2, "0"))].join(":")
        : null;
  }
  // A missing HOTSPOT/WAN role is logged, not fatal: the first apply() retries the setup.
  await enforcer.start().catch((error) => console.error(`portal setup failed: ${(error as Error).message}`));

  const access = new Access(stateDir, process.env.ACCESS_PORTS?.split(",").map(Number));
  await fs.mkdir(stateDir, { recursive: true });
  await access.start().catch((error) => console.error(`device access failed to start: ${(error as Error).message}`));
  const app = buildApp({ enforcer, access });
  await fs.mkdir(path.dirname(socketPath), { recursive: true });
  await fs.unlink(socketPath).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  });
  await app.listen({ path: socketPath });
  await fs.chmod(socketPath, 0o600);
  const tcpApp = tcpPort ? buildApp({ enforcer, access }) : null;
  if (tcpApp) await tcpApp.listen({ port: tcpPort, host: tcpHost });

  let portalUrl = "http://10.10.20.1:5173/?view=portal";
  const refreshUrl = async () => {
    portalUrl = guestNetFrom(await readPorts()).portalUrl;
  };
  await refreshUrl().catch(() => undefined);
  const responder = buildResponder(ip => enforcer.portalUrl(ip) ?? portalUrl);
  await responder.listen({ port: responderPort, host: dryRun ? "127.0.0.1" : "0.0.0.0" });

  const shutdown = async () => {
    await Promise.all([access.end(), app.close(), tcpApp?.close(), responder.close()]);
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
