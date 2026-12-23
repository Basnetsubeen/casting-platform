import { promises as fs } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { buildApp } from "./app.js";
import { EVENTS_SOCKET_DEFAULT } from "./engine-config.js";
import { Inspector } from "./inspector.js";
import { DEFAULT_PORTS, type PortEntry } from "./networks.js";
import { SystemCommandRunner, type CommandRunner } from "./runner.js";
import { RULES_URL } from "./threats.js";

const socketPath = process.env.SECURITY_SERVICE_SOCKET_PATH ?? "/tmp/security-service/security.sock";
const eventsPath = process.env.SECURITY_EVENTS_SOCKET_PATH ?? EVENTS_SOCKET_DEFAULT;
const portsPath = process.env.PORTS_CONFIG_PATH ?? "/etc/network-config-service/ports.json";
const stateDir = process.env.SECURITY_STATE_DIR ?? "/var/lib/security-service";
const rulesUrl = process.env.SECURITY_RULES_URL ?? RULES_URL;
// Development only, like portal-service: runs no commands, and listens on TCP because Docker Desktop can't mount a host socket.
const dryRun = process.env.SECURITY_DRY_RUN === "1";
const tcpPort = Number(process.env.SECURITY_SERVICE_TCP_PORT) || 0;
const MAX_ARCHIVE = 64 * 1024 * 1024;

async function readPorts(): Promise<PortEntry[]> {
  try {
    return (JSON.parse(await fs.readFile(portsPath, "utf8")) as { ports?: PortEntry[] }).ports ?? DEFAULT_PORTS;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return DEFAULT_PORTS;
    throw error;
  }
}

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

async function fresh(file: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.rm(file, { force: true });
}

async function main() {
  const runner = dryRun ? dry : new SystemCommandRunner();
  const inspector = new Inspector(runner, readPorts, { stateDir, now: Date.now, download, cpus: os.cpus().length, socket: eventsPath });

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
  await fresh(eventsPath);
  await new Promise<void>((resolve, reject) => events.once("error", reject).listen(eventsPath, resolve));
  if (!dryRun) {
    const owner = await runner.run("chgrp", ["security-engine", eventsPath]);
    if (owner.code !== 0) throw Error("The security-engine group is missing");
    await fs.chmod(eventsPath, 0o660);
  }

  const app = buildApp(inspector);
  await fresh(socketPath);
  await app.listen({ path: socketPath });
  await fs.chmod(socketPath, 0o600);
  const tcp = tcpPort ? buildApp(inspector) : null;
  if (tcp) await tcp.listen({ port: tcpPort, host: "127.0.0.1" });

  const failed = (error: unknown) => console.error(`security: ${(error as Error).message}`);
  void inspector.start().catch(failed);
  const timers = [setInterval(() => void inspector.tick().catch(failed), 30_000), setInterval(() => void inspector.persist().catch(failed), 60_000)];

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
