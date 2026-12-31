import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { resolve4 } from "node:dns/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { half } from "./address.js";
import { buildApp } from "./app.js";
import { COUNTRIES_URL, downloadRegistry } from "./countries.js";
import { EVENTS_SOCKET_DEFAULT } from "./engine-config.js";
import { Inspector } from "./inspector.js";
import { downloadList } from "./lists.js";
import { DEFAULT_PORTS, type PortEntry } from "./networks.js";
import { SystemCommandRunner, type CommandRunner } from "./runner.js";
import { RULES_URL } from "./threats.js";

const socketPath = process.env.SECURITY_SERVICE_SOCKET_PATH ?? "/tmp/security-service/security.sock";
const eventsPath = process.env.SECURITY_EVENTS_SOCKET_PATH ?? EVENTS_SOCKET_DEFAULT;
const openedPath = process.env.SECURITY_TLS_SOCKET_PATH ?? path.join(path.dirname(eventsPath), "tls.sock");
const portsPath = process.env.PORTS_CONFIG_PATH ?? "/etc/network-config-service/ports.json";
const stateDir = process.env.SECURITY_STATE_DIR ?? "/var/lib/security-service";
const registryUrl = process.env.SECURITY_COUNTRIES_URL ?? COUNTRIES_URL;
const namesDir = process.env.GUEST_NAMES_DIR;
const rulesUrl = process.env.SECURITY_RULES_URL ?? RULES_URL;
// Development only, like portal-service: runs no commands, and listens on TCP because Docker Desktop can't mount a host socket.
const dryRun = process.env.SECURITY_DRY_RUN === "1";
const tcpPort = Number(process.env.SECURITY_SERVICE_TCP_PORT) || 0;
const MAX_ARCHIVE = 64 * 1024 * 1024;

async function readPlan(): Promise<{ ports?: PortEntry[]; rules?: { off?: boolean; protection?: string }[] }> {
  try {
    return JSON.parse(await fs.readFile(portsPath, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}
const readPorts = async () => (await readPlan()).ports ?? DEFAULT_PORTS;
const between = async () => !!(await readPlan()).rules?.some((r) => !r.off && r.protection === "inspect");

async function download(): Promise<Buffer> {
  const res = await fetch(rulesUrl, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok || !res.body) throw Error(`the rule server answered ${res.status}`);
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
    if ((size += part.length) > MAX_ARCHIVE) throw Error("the download is too large");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

const dry: CommandRunner = { run: async (cmd, args) => {
  console.log(`[dry-run] ${cmd} ${args.join(" ")}`);
  return { code: 0, stdout: Buffer.from(""), stderr: "", timedOut: false, missing: false };
} };

function follow(onLine: (text: string) => void) {
  let child: ReturnType<typeof spawn> | null = null, stopped = false;
  const start = () => {
    if (stopped) return;
    child = spawn("conntrack", ["-E", "-e", "DESTROY", "-o", "extended", "-b", "8388608"], { stdio: ["ignore", "pipe", "ignore"] });
    createInterface({ input: child.stdout! }).on("line", onLine);
    child.on("error", () => undefined).on("close", () => setTimeout(start, 5_000));
  };
  start();
  return () => { stopped = true; child?.kill(); };
}

async function fresh(file: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.rm(file, { force: true });
}

async function main() {
  const runner = dryRun ? dry : new SystemCommandRunner(256 * 1024 * 1024);
  const inspector = new Inspector(runner, readPorts, { between, stateDir, now: Date.now, download, cpus: os.cpus().length, six: () => Object.fromEntries(Object.entries(os.networkInterfaces()).map(([id, list]) => [id, [...new Set(list!.filter((i) => i.family === "IPv6" && !i.internal && !i.address.startsWith("fe80")).map((i) => half(i.address) + "::/64"))]])), own: () => Object.values(os.networkInterfaces()).flatMap((list) => list!.map((i) => i.mac.toLowerCase())), socket: eventsPath, registry: () => downloadRegistry(registryUrl), resolve: (name) => resolve4(name), list: downloadList, ...(namesDir ? { namesDir } : {}), ...(dryRun ? {} : { follow }) });

  // The engine runs as its own user and connects here. It can write reports and nothing else.
  const events = net.createServer((client) => {
    client.on("error", () => undefined);
    // A rule test also connects for a moment. Only the running engine sends counters.
    let engine = false;
    client.on("close", () => { if (engine) inspector.engineGone(); });
    let line = 0;
    client.on("data", (part) => { const end = part.lastIndexOf(10); line = end < 0 ? line + part.length : part.length - end; if (line > 1024 * 1024) client.destroy(); });
    let work = Promise.resolve();
    createInterface({ input: client }).on("line", (text) => { engine ||= text.includes('"event_type":"stats"'); work = work.then(() => inspector.onEvent(text)).catch((e: Error) => console.error(`Could not record an event: ${e.message}`)); });
  });
  // So does the process that opens encrypted connections, with its own socket.
  const opened = net.createServer((client) => {
    const send = (line: string) => client.write(line);
    inspector.opener.connected(send);
    client.on("error", () => undefined).on("close", () => inspector.opener.connected(null));
    let line = 0;
    client.on("data", (part) => { const end = part.lastIndexOf(10); line = end < 0 ? line + part.length : part.length - end; if (line > 64 * 1024) client.destroy(); });
    createInterface({ input: client }).on("line", (text) => inspector.onOpened(text)).on("error", () => undefined);
  });
  for (const [server, at, group] of [[events, eventsPath, "security-engine"], [opened, openedPath, "security-tls"]] as const) {
    await fresh(at);
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(at, resolve));
    if (dryRun) continue;
    if ((await runner.run("chgrp", [group, at])).code !== 0) throw Error(`The ${group} group is missing`);
    await fs.chmod(at, 0o660);
  }

  const app = buildApp(inspector);
  await fresh(socketPath);
  await app.listen({ path: socketPath });
  await fs.chmod(socketPath, 0o600);
  const tcp = tcpPort ? buildApp(inspector) : null;
  if (tcp) await tcp.listen({ port: tcpPort, host: "127.0.0.1" });

  const failed = (error: unknown) => console.error(`security: ${(error as Error).message}`);
  void inspector.start().catch(failed);
  const timers = [setInterval(() => void inspector.tick().catch(failed), 30_000), setInterval(() => void inspector.measure().catch(failed), 30_000), setInterval(() => void inspector.persist().catch(failed), 60_000)];

  const shutdown = async () => {
    timers.forEach(clearInterval);
    await inspector.persist().catch(failed);
    await Promise.all([app.close(), tcp?.close()]);
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
