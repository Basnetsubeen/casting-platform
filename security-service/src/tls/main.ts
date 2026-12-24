import { readFileSync } from "node:fs";
import net from "node:net";
import { createInterface } from "node:readline";
import { gatewayOf, innerSource, INNER_HOST, INNER_PORT, isPublic, number } from "../address.js";
import { matcher } from "./groups.js";
import { startProxy } from "./proxy.js";
import type { Pair } from "./x509.js";

/**
 * Opens encrypted connections for the engine (security-tls.service). It meets hostile traffic, so it runs as its own
 * user with no privileges. systemd hands it the listening socket. security-service, which is root, hands it the key and
 * settings over a socket only the two can use, and receives its reports there.
 */
export interface TlsSettings { authority: Pair; networks: { subnet: string; index: number }[]; groups: string[]; sites: string[]; badCertificates: "block" | "pass" }
export type ToOpener = { settings: TlsSettings } | { stop: string };

const link = process.env.SECURITY_TLS_SOCKET_PATH ?? "/run/security-engine/tls.sock";
let networks: { first: number; size: number; from: string; index: number }[] = [], bypass = matcher([], []), badCertificates: TlsSettings["badCertificates"] = "block";
const homeOf = (client: string) => networks.find((n) => { const at = number(client) - n.first; return at >= 0 && at < n.size; });

let service: net.Socket | null = null, proxy: Promise<Awaited<ReturnType<typeof startProxy>>> | null = null;
function connect() {
  const s = net.connect(link, () => { service = s; });
  // While security-service restarts, connections go on with the settings it gave last.
  s.on("error", () => undefined).on("close", () => { service = null; setTimeout(connect, 500); });
  createInterface({ input: s }).on("line", (line) => {
    const said = JSON.parse(line) as ToOpener;
    if ("stop" in said) return void proxy?.then((p) => p.stop(said.stop));
    const { settings } = said;
    networks = settings.networks.map(({ subnet, index }) => ({ first: number(subnet.split("/")[0]), size: 2 ** (32 - Number(subnet.split("/")[1])), from: gatewayOf(subnet), index }));
    bypass = matcher(settings.groups, settings.sites);
    badCertificates = settings.badCertificates;
    proxy ??= start(settings.authority);
  }).on("error", () => undefined);
}

async function start(authority: Pair) {
  const server = net.createServer({ allowHalfOpen: true, pauseOnConnect: true });
  server.maxConnections = 10_000;
  const started = await startProxy({
    server, authority, bypass: (host) => bypass(host),
    get badCertificates() { return badCertificates; },
    // The kernel test's own small internet has an authority of its own.
    ...(process.env.TLS_TEST_ROOTS ? { roots: [readFileSync(process.env.TLS_TEST_ROOTS, "utf8")] } : {}),
    target: (client) => {
      const address = client.localAddress, port = client.localPort;
      return address && port && isPublic(address) && homeOf(client.remoteAddress!) ? { address, port } : null;
    },
    dial: (to, client) => net.connect({ host: to.address, port: to.port, localAddress: homeOf(client)?.from, allowHalfOpen: true }),
    inner: { host: INNER_HOST, port: INNER_PORT, source: (client) => innerSource(homeOf(client)?.index ?? 0, client) },
    // A slow or restarting security-service must not fill memory here. Reports are counters and hints, so losing some is fine.
    report: (r) => { if (service && service.writableLength < 1024 * 1024) service.write(JSON.stringify(r) + "\n"); },
  });
  // systemd made this socket: only root can let one accept connections meant for other addresses.
  server.listen({ fd: 3 });
  return started;
}
connect();
